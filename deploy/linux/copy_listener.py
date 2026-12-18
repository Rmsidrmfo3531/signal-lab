#!/usr/bin/env python3
"""Signal Lab: 수호랑 채팅 전달 (watched-sender forwarder), restored 2026-12-18.

User 2026-12-18 (Sung): "그거랑 무슨 상관으로 지웠는지는 모르겠는데 다시 진행해 알림 받아야하니끼".
This feature used to live inside the BingX copy-trading listener (#380/#461/#462/#480). When BingX was removed
(#596, 2026-12-16) the whole listener was replaced by an idle stub and its Telegram login file (copy.session) was
deleted, so the forwarding stopped too. This file brings back ONLY the forwarding: no BingX, no copy trading, no
pump alerts, no call to the Signal Lab server, no order of any kind.

What it does: reads the watched Telegram chats with the user's own Telegram account (Telethon) and sends each message
of the watched sender (minus chatter and promo noise) to the user's Telegram through their bot.
Settings come from /opt/signallab/data/.env (values are never printed):
  TELEGRAM_API_ID / TELEGRAM_API_HASH   from https://my.telegram.org
  WATCH_BOT_TOKEN                       bot that sends the forwarded messages (default: TELEGRAM_BOT_TOKEN)
  WATCH_DEST_CHAT_ID                    where they go (default: TELEGRAM_CHAT_ID)
  WATCH_CHATS                           watched chats: comma-separated id, @username or part of the chat title
  WATCH_SENDERS                         watched senders: name part, @username or numeric id (empty = everyone)

It runs as its own systemd service (signal-lab-copy, kept for its name), separate from the main signal-lab server:
setting it up or restarting it never restarts trading or the long backtest. One-time setup on the server, as root:
  python3 /opt/signallab/app/deploy/linux/copy_listener.py --setup
(asks for the Telegram phone number and the code Telegram sends, typed on the server itself, then starts the service
and sends a "연결됨" message to the destination chat). Check: journalctl -u signal-lab-copy -n 20 --no-pager
Send a test message only (no Telegram login needed):  ... copy_listener.py --test
Pick the watched room from the logged-in account's own list (as root):  ... copy_listener.py --room
After an automatic update changes this file, the running service notices within a minute and restarts into it.
"""
import asyncio, getpass, hashlib, html, json, os, re, shutil, subprocess, sys, time, unicodedata, urllib.request, uuid

os.umask(0o077)  # the Telethon session file (and its -journal) stays readable only by the service user

BASE = '/opt/signallab'
DATA = os.environ.get('SIGNAL_LAB_DATA_DIR', os.path.join(BASE, 'data'))
ENV_FILE = os.path.join(DATA, '.env')
VENV = os.path.join(BASE, 'copy-venv')
SERVICE = 'signal-lab-copy'
SESSION = os.path.join(DATA, 'watch')  # Telethon adds .session
STATE_FILE = os.path.join(DATA, 'watch-listener-state.json')
TITLE_FALLBACK = os.environ.get('WATCH_TITLE_FALLBACK', '수호랑')  # room-name part tried when a saved room number is not found
SCRIPT = os.path.abspath(__file__)


def read_env(path):
    out = {}
    try:
        for line in open(path, encoding='utf-8'):
            line = line.strip()
            if line and not line.startswith('#') and '=' in line:
                k, v = line.split('=', 1)
                out[k.strip()] = v.strip().strip('"').strip("'")
    except FileNotFoundError:
        pass
    return out


def split_list(raw):
    return [x.strip() for x in str(raw or '').split(',') if x.strip()]


def load_config(env=None):
    e = env if env is not None else {**read_env(ENV_FILE), **os.environ}
    try:
        api_id = int(e.get('TELEGRAM_API_ID', '0') or 0)
    except ValueError:
        api_id = 0
    return {
        'apiId': api_id,
        'apiHash': e.get('TELEGRAM_API_HASH', ''),
        'botToken': (e.get('WATCH_BOT_TOKEN', '') or e.get('TELEGRAM_BOT_TOKEN', '')).strip(),
        'destChat': (e.get('WATCH_DEST_CHAT_ID', '') or e.get('TELEGRAM_CHAT_ID', '')).strip(),
        'chats': split_list(e.get('WATCH_CHATS', '')),
        'senders': split_list(e.get('WATCH_SENDERS', '')),
    }


def missing_settings(cfg, need_login=True):
    miss = []
    if need_login and not cfg['apiId']:
        miss.append('TELEGRAM_API_ID')
    if need_login and not cfg['apiHash']:
        miss.append('TELEGRAM_API_HASH')
    if not cfg['botToken']:
        miss.append('WATCH_BOT_TOKEN')
    if not cfg['destChat']:
        miss.append('WATCH_DEST_CHAT_ID')
    if need_login and not cfg['chats']:
        miss.append('WATCH_CHATS')
    return miss


def now_ms():
    return int(time.time() * 1000)


def log(msg):
    print(f'[WATCH] {msg}', flush=True)


# ---- 어떤 글을 보낼지 (user 2026-11-29, broadened 2026-12-04; same rules as before #596) ----------------------------
WATCH_NOISE_RE = re.compile(r'(네프콘\s*(?:구독|결제|가격|가입|링크|할인|문의)|구독료|구독시스템|에센셜\s*블프|share_your_love|tradingview\.com/pricing|할인|도움이\s*될수도)', re.I)
WATCH_OFFTOPIC_RE = re.compile(r'(국장|바이오|필수소비재|반도체주|엔비디아랑|정보당국|스캔들|중간선거|민주당|공화당)', re.I)
WATCH_CRYPTO_KEEP_RE = re.compile(
    r'(비트코인|이더리움|솔라나|알트|코인|크립토|차트|매물|지지|저항|돌파|이탈|반등|스윕|유동성|타점|저점|고점|'
    r'롱|숏|포지션|익절|손절|스위칭|현물|선물|평단|추매|진입|청산|본절|본전|관망|매수|매도|시황|증시|나스닥|연준|금리|FOMC|CPI|'
    r'(?<![A-Za-z0-9])\d+(?:\.\d+)?\s*[kK](?![A-Za-z0-9])|'
    r'(?<![A-Za-z0-9])(?:BTC|ETH|SOL|TAO|AERO|NEAR|WLD|XRP|BNB|SUI|ARB|OP|DOGE|AVAX|LINK|USDT)(?![A-Za-z0-9]))',
    re.I,
)
# Pure chatter / one-word reactions / greetings dropped unless they also mention crypto/trading terms.
WATCH_CHATTER_EXACT_RE = re.compile(
    r'^(?:'
    r'[ㅋㅎㅠㅜㄷㅇㄴㄱㅅ!?.~,\s\U00010000-\U0010ffff]+|'
    r'(?:네|넵|넹|예|예스|노|노노|아니요|아뇨|맞아요|맞습니다|맞음|그러게요|그쵸|그렇죠|그죠|인정|공감|오케이|ok|okay|굿|good|nice|나이스|'
    r'좋아요|좋네요|좋습니다|알겠습니다|알겠어요|확인|감사합니다|감사해요|고맙습니다|고마워요|땡큐|ㄳ|ㄱㅅ|'
    r'수고하셨습니다|수고하세요|고생하셨습니다|고생하세요|화이팅|파이팅|둘다하죠|저도요|ㄹㅇ|ㅇㅈ|ㅎㅇ|ㅂㅂ)'
    r'[!?.~ㅋㅎㅠㅜ\s]*)$',
    re.I,
)
WATCH_CHATTER_DAILY_RE = re.compile(
    r'(굿모닝|좋은\s*아침|잘\s*자요|잘자요|굿밤|맛점|맛저|점심\s*뭐|저녁\s*뭐|밥\s*먹|식사\s*하|퇴근|출근|주말\s*잘|커피\s*한\s*잔|날씨\s*좋|감기\s*조심)',
    re.I,
)


def is_watch_topic_match(text, has_photo=False):
    t = str(text or '').strip()
    if has_photo:
        return not WATCH_NOISE_RE.search(t)
    if not t or WATCH_NOISE_RE.search(t):
        return False
    has_crypto = bool(WATCH_CRYPTO_KEEP_RE.search(t))
    if WATCH_OFFTOPIC_RE.search(t) and not has_crypto:
        return False
    if WATCH_CHATTER_EXACT_RE.match(t):
        return False
    if WATCH_CHATTER_DAILY_RE.search(t) and not has_crypto:
        return False
    # Drop ultra-short 1~2 char fillers unless they are trading/crypto cues (e.g. '롱', '숏', '60k').
    core = re.sub(r'[\s!?.~,ㅋㅎㅠㅜ]+', '', t)
    if len(core) <= 2 and not has_crypto:
        return False
    return True


def matches_watch_sender(sender_name, username, sender_id, filters):
    if not filters:
        return True
    name_l = str(sender_name or '').strip().lower()
    user_l = str(username or '').strip().lstrip('@').lower()
    sid_s = str(sender_id or '').strip()
    for raw in filters:
        r = str(raw or '').strip()
        if not r:
            continue
        if r.lstrip('-').isdigit():
            if sid_s and sid_s == r:
                return True
        elif r.startswith('@'):
            if user_l and user_l == r[1:].lower():
                return True
        else:
            rl = r.lower()
            if (name_l and rl in name_l) or (user_l and rl == user_l):
                return True
    return False


def format_watch_message(item):
    """No sender header (user 2026-12-07, #480): only the message itself (with [수정됨] on edits)."""
    body = html.escape(str(item.get('text') or '')) if item.get('text') else ''
    if item.get('edited'):
        body = f'[수정됨]\n{body}' if body else '[수정됨]'
    return '', body


# ---- 텔레그램 봇으로 보내기 -------------------------------------------------------------------------------------------
def _bot_post_json(token, method, payload):
    req = urllib.request.Request(f'https://api.telegram.org/bot{token}/{method}', data=json.dumps(payload).encode('utf-8'),
                                 headers={'Content-Type': 'application/json'}, method='POST')
    with urllib.request.urlopen(req, timeout=15) as resp:
        return resp.status


def _bot_send_photo(token, chat_id, photo_bytes, caption=''):
    boundary = f'----SignalLab{uuid.uuid4().hex}'
    parts = []

    def field(k, v):
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode('utf-8'))
    field('chat_id', str(chat_id))
    if caption:
        field('caption', caption)
        field('parse_mode', 'HTML')
    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="photo"; filename="chart.jpg"\r\n'
                 'Content-Type: image/jpeg\r\n\r\n'.encode('utf-8') + photo_bytes + b'\r\n')
    parts.append(f'--{boundary}--\r\n'.encode('utf-8'))
    req = urllib.request.Request(f'https://api.telegram.org/bot{token}/sendPhoto', data=b''.join(parts),
                                 headers={'Content-Type': f'multipart/form-data; boundary={boundary}'}, method='POST')
    with urllib.request.urlopen(req, timeout=25) as resp:
        return resp.status


def send_text(cfg, text, post=None):
    post = post or _bot_post_json
    return post(cfg['botToken'], 'sendMessage', {'chat_id': cfg['destChat'], 'text': text[:4096], 'parse_mode': 'HTML',
                                                 'disable_web_page_preview': True})


def send_watch_item(cfg, item, post=None, photo=None):
    photo = photo or _bot_send_photo
    _, full = format_watch_message(item)
    photo_bytes = item.get('photoBytes')
    if photo_bytes:
        if len(full) <= 1024:
            photo(cfg['botToken'], cfg['destChat'], photo_bytes, full)
        else:
            photo(cfg['botToken'], cfg['destChat'], photo_bytes, '')
            send_text(cfg, full, post)
        return True
    if full:
        send_text(cfg, full, post)
        return True
    return False


def write_state(**kw):
    try:
        cur = {}
        try:
            with open(STATE_FILE, encoding='utf-8') as f:
                cur = json.load(f)
        except Exception:
            pass
        cur.update(kw)
        tmp = STATE_FILE + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(cur, f, ensure_ascii=False)
        os.replace(tmp, STATE_FILE)
    except Exception:
        pass


def _norm(text):
    return re.sub(r'\s+', '', unicodedata.normalize('NFC', str(text or '')).lower())


def _dialog_ids(d, utils):
    ent = getattr(d, 'entity', None)
    out = set()
    try:
        out.add(int(utils.get_peer_id(ent)))
    except Exception:
        pass
    for v in (getattr(d, 'id', None), getattr(ent, 'id', None)):
        if isinstance(v, int):
            out.update({v, -v, int('-100' + str(abs(v)))})
    return out


def match_dialogs(raw, dialogs, utils):
    """[(peer_id, title)] of the dialogs that WATCH_CHATS entry `raw` names: an id (with or without -100), @username or title part."""
    name = str(raw or '').strip().lstrip('@')
    out = []
    for d in dialogs:
        ent = getattr(d, 'entity', None)
        title = str(getattr(d, 'name', None) or getattr(ent, 'title', None) or '')
        if name.lstrip('-').isdigit():
            hit = int(name) in _dialog_ids(d, utils)
        else:
            user = str(getattr(ent, 'username', None) or '')
            hit = bool(_norm(name)) and (_norm(name) in _norm(title) or _norm(name) == _norm(user))
        if hit:
            try:
                out.append((utils.get_peer_id(ent), title or name))
            except Exception:
                pass
    return out


def room_candidates(missing, dialogs, limit=15):
    """Group/channel titles of the account, closest to the missing names first (shared letters), for the user to pick."""
    want = set(''.join(_norm(m) for m in missing if not m.lstrip('-@').isdigit()))
    rooms = []
    for d in dialogs:
        if not (getattr(d, 'is_group', False) or getattr(d, 'is_channel', False)):
            continue
        title = str(getattr(d, 'name', None) or '').strip()
        if title and title not in rooms:
            rooms.append(title)
    rooms.sort(key=lambda t: -len(want & set(_norm(t))))
    return rooms[:limit]


# ---- 수신 ---------------------------------------------------------------------------------------------------------------
class Watcher:
    """Holds the watched chat ids and the send queue. `client` is a Telethon client (or a test fake)."""

    def __init__(self, cfg, client, utils, post=None, photo=None):
        self.cfg, self.client, self.utils = cfg, client, utils
        self.post, self.photo = post, photo
        self.ids = {}  # peer id -> chat title
        self.queue = asyncio.Queue(maxsize=200)
        self.forwarded = 0
        self.seen_texts = {}  # (chat_id, msg_id) -> last forwarded text (avoids duplicate edit alerts on reactions/previews)

    async def resolve_chats(self, retry_sec=600, notify=True):
        """WATCH_CHATS by id, @username, or part of a dialog title. Never exits on failure; retries every 10 min.

        A fresh login session knows no chats yet, so an id or name is matched against the account's own dialog list
        (all of it, archived included), not only through get_entity. When a room is still missing, one Telegram note
        lists the account's group/channel names that look closest, so the user can say which room is meant."""
        pending = list(self.cfg['chats'])
        noted = None  # None: not yet; 'err': sent while the list could not be read; 'ok': sent with the real list
        while pending:
            left = []
            dialogs, err = await self.load_dialogs()
            for raw in pending:
                name = raw.strip().lstrip('@')
                matched = match_dialogs(raw, dialogs, self.utils) if dialogs else []
                if not matched and dialogs and name.lstrip('-').isdigit():
                    # A saved number can go stale (a group upgraded to a supergroup gets a new -100 id), so fall back
                    # to the room name. The sender filter still forwards only the watched sender's messages.
                    matched = match_dialogs(TITLE_FALLBACK, dialogs, self.utils)
                    if matched:
                        log(f"번호 {raw} 로는 못 찾아 방 이름 '{TITLE_FALLBACK}' 으로 찾음")
                if not matched:
                    try:
                        ent = await self.client.get_entity(int(name) if name.lstrip('-').isdigit() else name)
                        matched = [(self.utils.get_peer_id(ent),
                                    str(getattr(ent, 'title', None) or getattr(ent, 'username', None) or raw))]
                    except Exception:
                        pass
                for pid, title in matched:
                    self.ids[pid] = title
                    log(f'방 감시 시작: {title} (id={pid})')
                if not matched:
                    log(f"'{raw}' 방을 찾지 못함 ({max(1, retry_sec // 60)}분 뒤 다시 찾음)")
                    left.append(raw)
            pending = left
            write_state(rooms=sorted(self.ids.values()), roomsMissing=pending, dialogsRead=len(dialogs),
                        dialogsError=err, at=now_ms())
            if pending and notify and noted != 'ok' and not (noted == 'err' and err):
                noted = 'err' if err else 'ok'
                await self.note_missing(pending, dialogs, err)
            if pending:
                await asyncio.sleep(retry_sec)

    async def load_dialogs(self):
        """([dialogs], error name or ''). Reads the whole list; if that fails, the main and archive folders one by one."""
        try:
            return list(await self.client.get_dialogs(limit=None)), ''
        except Exception as e:
            first = type(e).__name__
            log(f'대화 목록 읽기 실패: {first} — 폴더별로 다시 읽음')
        out, err = [], first
        for folder in (0, 1):
            try:
                out += list(await self.client.get_dialogs(limit=500, folder=folder))
            except Exception as e:
                err = f'{first}/{type(e).__name__}'
                log(f'대화 목록(폴더 {folder}) 읽기 실패: {type(e).__name__}')
        return out, ('' if out else err)

    async def account_label(self):
        try:
            me = await self.client.get_me()
            name = ' '.join(x for x in (getattr(me, 'first_name', None), getattr(me, 'last_name', None)) if x) or '이름 없음'
            user = getattr(me, 'username', None)
            phone = str(getattr(me, 'phone', '') or '')
            return name + (f' @{user}' if user else '') + (f' · 번호 끝 {phone[-4:]}' if len(phone) >= 4 else '')
        except Exception as e:
            return f'확인 실패 ({type(e).__name__})'

    async def note_missing(self, missing, dialogs, err=''):
        lines = room_candidates(missing, dialogs)
        groups = sum(1 for d in dialogs if getattr(d, 'is_group', False) or getattr(d, 'is_channel', False))
        head = ('⚠️ 수호랑 감시 방을 아직 못 찾았습니다 · 찾는 이름: ' + html.escape(', '.join(missing)) + '\n'
                + '로그인 계정: ' + html.escape(await self.account_label()) + '\n')
        if err:
            body = f'대화 목록을 읽지 못했습니다 (오류: {html.escape(err)}). 10분 뒤 다시 읽고, 읽히면 방 목록을 보내 드립니다.'
        elif lines:
            body = (f'대화 {len(dialogs)}개 중 단체방·채널 {groups}개. 비슷한 곳:\n'
                    + '\n'.join('· ' + html.escape(x) for x in lines))
        else:
            body = (f'대화 {len(dialogs)}개를 읽었는데 단체방·채널이 없습니다. '
                    '수호랑 방에 들어가 있는 계정으로 로그인했는지 확인해 주세요.')
        text = head + body + '\n방을 고르려면 서버에서: python3 ' + SCRIPT + ' --room'
        try:
            await asyncio.get_running_loop().run_in_executor(None, send_text, self.cfg, text, self.post)
        except Exception as e:
            log(f'방 후보 알림 전송 실패: {type(e).__name__}')

    async def on_edited(self, event):
        return await self.on_message(event, edited=True)

    async def on_message(self, event, edited=False):
        try:
            if event.chat_id not in self.ids:
                return False
            msg = event.message
            sender = await event.get_sender()
            first = getattr(sender, 'first_name', None) or ''
            last = getattr(sender, 'last_name', None) or ''
            title = getattr(sender, 'title', None) or ''
            name = (' '.join(x for x in (first, last) if x) or title or '알 수 없음').strip()
            username = getattr(sender, 'username', None) or ''
            sender_id = getattr(sender, 'id', None) or getattr(msg, 'sender_id', None)
            if not matches_watch_sender(name, username, sender_id, self.cfg['senders']):
                return False
            text = (getattr(msg, 'message', None) or '')[:3800]
            msg_id = getattr(msg, 'id', None)
            key = (event.chat_id, msg_id)
            if edited and msg_id is not None and key in self.seen_texts and self.seen_texts[key] == text:
                return False
            doc = getattr(msg, 'document', None)
            is_img_doc = bool(doc and str(getattr(doc, 'mime_type', '') or '').startswith('image/'))
            has_photo = bool(getattr(msg, 'photo', None) or is_img_doc)
            if not is_watch_topic_match(text, has_photo=has_photo):
                return False
            photo_bytes = None
            if has_photo:
                try:
                    data = await asyncio.wait_for(self.client.download_media(msg, file=bytes), timeout=20)
                    if isinstance(data, (bytes, bytearray)) and data:
                        photo_bytes = bytes(data)
                except Exception as e:
                    log(f'사진 받기 실패: {type(e).__name__}')
            if not text and not photo_bytes:
                return False
            if msg_id is not None:
                self.seen_texts[key] = text
                if len(self.seen_texts) > 500:
                    self.seen_texts.pop(next(iter(self.seen_texts)))
            self.queue.put_nowait({'id': msg_id, 'chatTitle': self.ids.get(event.chat_id), 'sender': name,
                                   'text': text, 'photoBytes': photo_bytes, 'edited': edited})
            return True
        except asyncio.QueueFull:
            log('대기열 가득 참 — 1건 버림')
        except Exception as e:
            log(f'수신 오류: {type(e).__name__}')
        return False

    async def send_one(self, item, retry_wait=3):
        loop = asyncio.get_running_loop()
        for attempt in range(3):
            try:
                await loop.run_in_executor(None, send_watch_item, self.cfg, item, self.post, self.photo)
                self.forwarded += 1
                write_state(lastForwardAt=now_ms(), forwarded=self.forwarded)
                log(f"전달 완료 ({'사진+' if item.get('photoBytes') else ''}{len(item['text'])}자)")
                return True
            except Exception as e:
                log(f'전송 실패 ({attempt + 1}/3): {type(e).__name__}')
                await asyncio.sleep(retry_wait * (attempt + 1))
        return False

    async def worker(self):
        while True:
            item = await self.queue.get()
            try:
                await self.send_one(item)
            finally:
                self.queue.task_done()


def file_hash(path):
    try:
        with open(path, 'rb') as f:
            return hashlib.sha256(f.read()).hexdigest()
    except OSError:
        return None


def compiles(path):
    try:
        with open(path, 'rb') as f:
            compile(f.read(), path, 'exec')
        return True
    except Exception:
        return False


async def self_update_watch(client, start_hash, every=60):
    """Exit cleanly after an update changed this file, so systemd (Restart=always) runs the new code."""
    while True:
        await asyncio.sleep(every)
        h = file_hash(SCRIPT)
        if h and h != start_hash and compiles(SCRIPT):
            log('새 버전 감지 — 다시 시작합니다')
            await client.disconnect()
            return


async def run(login_mode=False):
    cfg = load_config()
    miss = missing_settings(cfg)
    if miss:
        log('설정이 비어 있어 쉽니다: ' + ', '.join(miss) + ' (설정: python3 ' + SCRIPT + ' --setup)')
        write_state(status='NOT_CONFIGURED', missing=miss, at=now_ms())
        if login_mode:
            sys.exit(1)
        await asyncio.sleep(3600)
        return
    try:
        from telethon import TelegramClient, events, utils
    except ImportError:
        log('Telethon이 없습니다 (설정: python3 ' + SCRIPT + ' --setup)')
        write_state(status='NO_TELETHON', at=now_ms())
        if login_mode:
            sys.exit(1)
        await asyncio.sleep(3600)
        return
    client = TelegramClient(SESSION, cfg['apiId'], cfg['apiHash'])
    if login_mode:
        await client.connect()
        if await client.is_user_authorized() and await session_is_bot(client):
            # An earlier try logged in with the bot token; a bot can't read the user's rooms, so start over.
            print('지금은 봇으로 로그인되어 있어 지우고 휴대폰 번호로 다시 로그인합니다.', flush=True)
            try:
                await client.log_out()
            except Exception:
                pass
            try:
                await client.disconnect()
            except Exception:
                pass
            for suffix in ('.session', '.session-journal'):
                try:
                    os.remove(SESSION + suffix)
                except FileNotFoundError:
                    pass
            client = TelegramClient(SESSION, cfg['apiId'], cfg['apiHash'])
        await interactive_login(client)  # phone, login code, 2-step password if set: typed here on the server only
        w = Watcher(cfg, client, utils)
        try:
            await asyncio.wait_for(w.resolve_chats(retry_sec=1, notify=False), timeout=20)
        except asyncio.TimeoutError:
            pass
        print('로그인 완료 · 감시 방:', ', '.join(w.ids.values()) or '아직 못 찾음 (서비스가 10분마다 다시 찾습니다)', flush=True)
        if not w.ids:
            print('방 고르기: sudo python3 ' + SCRIPT + ' --room', flush=True)
        await client.disconnect()
        return
    await client.connect()
    if not await client.is_user_authorized():
        log('텔레그램 로그인이 필요합니다 (python3 ' + SCRIPT + ' --setup) — 1시간 뒤 다시 확인')
        write_state(status='LOGIN_NEEDED', at=now_ms())
        await client.disconnect()
        await asyncio.sleep(3600)
        return
    if await session_is_bot(client):
        log('봇으로 로그인되어 있어 방을 읽을 수 없습니다 (python3 ' + SCRIPT + ' --setup) — 1시간 뒤 다시 확인')
        write_state(status='BOT_SESSION', at=now_ms())
        try:
            await asyncio.get_running_loop().run_in_executor(None, send_text, cfg, html.escape(BOT_SESSION_TEXT))
        except Exception:
            pass
        await client.disconnect()
        await asyncio.sleep(3600)
        return
    w = Watcher(cfg, client, utils)
    client.add_event_handler(w.on_message, events.NewMessage())
    client.add_event_handler(w.on_edited, events.MessageEdited())
    start_hash = file_hash(SCRIPT) or ''
    tasks = [asyncio.create_task(w.worker()), asyncio.create_task(self_update_watch(client, start_hash)),
             asyncio.create_task(w.resolve_chats())]
    write_state(status='RUNNING', startedAt=now_ms(), version=start_hash[:12])
    log(f"수신 시작 — 방 {len(cfg['chats'])}개 · 대상 {cfg['senders'] or ['전체']}")

    async def announce():
        # One "connected" message per start once the rooms are found, so the user sees that forwarding works.
        for _ in range(30):
            if w.ids:
                break
            await asyncio.sleep(2)
        rooms = ', '.join(w.ids.values()) or '아직 못 찾음 (10분마다 다시 찾습니다)'
        try:
            await asyncio.get_running_loop().run_in_executor(None, send_text, cfg,
                                                             f'✅ 수호랑 채팅 전달 연결됨 · 감시 방: {html.escape(rooms)}')
            write_state(announcedAt=now_ms())
        except Exception as e:
            log(f'연결 알림 전송 실패: {type(e).__name__}')
    tasks.append(asyncio.create_task(announce()))
    try:
        await client.run_until_disconnected()
    finally:
        for t in tasks:
            t.cancel()


# ---- 텔레그램 로그인 (user 2026-12-18 "텔레그램 앱으로 메시지가 안와") ---------------------------------------------------
def normalize_phone(raw):
    """'010-1234-5678' -> '+821012345678' (a Korean number typed without the country code); '+82 10 ...' kept."""
    s = str(raw or '').strip()
    digits = re.sub(r'\D', '', s)
    if not digits:
        return ''
    if s.startswith('+') or s.startswith('00'):
        return '+' + digits.lstrip('0') if s.startswith('00') else '+' + digits
    if digits.startswith('82'):
        return '+' + digits
    if digits.startswith('0'):
        return '+82' + digits[1:]
    return '+' + digits


SENT_CODE_PLACES = {
    'SentCodeTypeApp': '텔레그램 앱 안의 "Telegram" 대화방(파란 체크 표시)입니다. 문자나 알림이 아니라 그 대화방을 열어 보세요',
    'SentCodeTypeSms': '휴대폰 문자(SMS)',
    'SentCodeTypeSmsWord': '휴대폰 문자(SMS)',
    'SentCodeTypeSmsPhrase': '휴대폰 문자(SMS)',
    'SentCodeTypeFirebaseSms': '휴대폰 문자(SMS)',
    'SentCodeTypeFragmentSms': 'Fragment 번호의 문자',
    'SentCodeTypeEmailCode': '텔레그램에 등록해 둔 로그인 이메일',
    'SentCodeTypeCall': '전화(음성으로 코드를 불러 줌)',
    'SentCodeTypeFlashCall': '걸려 왔다 끊기는 전화(그 번호 끝자리가 코드)',
    'SentCodeTypeMissedCall': '걸려 왔다 끊기는 전화(그 번호 끝자리가 코드)',
}


def code_place(sent):
    kind = type(getattr(sent, 'type', None)).__name__
    if kind == 'SentCodeTypeSetUpEmailRequired':
        return None
    return SENT_CODE_PLACES.get(kind, kind or '알 수 없음')


async def session_is_bot(client):
    try:
        return bool(getattr(await client.get_me(), 'bot', False))
    except Exception:
        return False


BOT_SESSION_TEXT = ('⚠️ 수호랑 전달이 사람 계정이 아니라 봇으로 로그인되어 있어 방을 읽을 수 없습니다. '
                    '서버에서 다시 설정해 주세요: python3 ' + SCRIPT + ' --setup (휴대폰 번호로 로그인, 봇 토큰 아님)')


def _drop_typeahead():
    """Discards keys already waiting on the terminal (e.g. the extra newline a web console sends), so the code prompt
    only takes what is typed after it. No-op when stdin isn't a terminal."""
    try:
        import termios
        if sys.stdin.isatty():
            termios.tcflush(sys.stdin, termios.TCIFLUSH)
    except Exception:
        pass


def render_qr(url):
    """Renders a compact half-block ASCII QR code suitable for dark SSH/web consoles."""
    import io
    import qrcode
    qr = qrcode.QRCode(border=1)
    qr.add_data(url)
    qr.make(fit=True)
    buf = io.StringIO()
    qr.print_ascii(out=buf, invert=True)
    return buf.getvalue()


async def _sign_in_2fa(client, errors, ask_secret):
    while True:
        try:
            await client.sign_in(password=ask_secret('2단계 비밀번호 (화면에 보이지 않습니다): '))
            return
        except errors.PasswordHashInvalidError:
            print('비밀번호가 맞지 않습니다. 다시 넣어 주세요.', flush=True)


async def qr_login_flow(client, ask_secret=getpass.getpass, render=render_qr, timeout=30, max_tries=5):
    """Logs in via Telegram QR code (no SMS or 5-digit login code needed)."""
    from telethon import errors
    qr = await client.qr_login()
    for attempt in range(1, max_tries + 1):
        print('\n휴대폰 텔레그램 앱 → 설정 → 기기 → 데스크톱 기기 연결 → 아래 QR 코드를 스캔하세요:', flush=True)
        print(render(qr.url), flush=True)
        print(f'(QR 유효시간 {timeout}초 · 시도 {attempt}/{max_tries})', flush=True)
        try:
            await qr.wait(timeout=timeout)
            print('텔레그램 로그인 완료', flush=True)
            return True
        except errors.SessionPasswordNeededError:
            await _sign_in_2fa(client, errors, ask_secret)
            print('텔레그램 로그인 완료', flush=True)
            return True
        except asyncio.TimeoutError:
            if attempt >= max_tries:
                print('QR 코드 스캔 시간이 지났습니다.', flush=True)
                return False
            print('QR 코드가 만료되어 새로 만듭니다...', flush=True)
            await qr.recreate()
    return False


async def interactive_login(client, ask=input, ask_secret=getpass.getpass, render=None):
    """Logs in via QR code (recommended, avoids SendCodeUnavailableError) or phone + code."""
    from telethon import errors
    await client.connect()
    if await client.is_user_authorized():
        print('이미 로그인되어 있습니다.', flush=True)
        return
    if hasattr(client, 'qr_login'):
        qr_ready = render is not None
        if not qr_ready:
            try:
                import qrcode  # noqa: F401
                qr_ready = True
            except ImportError:
                qr_ready = False
        if qr_ready:
            print('로그인 방법을 고르세요:', flush=True)
            print('  1. QR 코드 스캔 (추천 · 인증코드 없이 휴대폰 텔레그램 앱으로 스캔)', flush=True)
            print('  2. 휴대폰 번호 + 인증코드', flush=True)
            _drop_typeahead()
            choice = (ask('선택 [1/2, 기본 1]: ') or '').strip()
            if choice != '2':
                ok = await qr_login_flow(client, ask_secret=ask_secret, render=render or render_qr)
                if ok:
                    return
                sys.exit('QR 로그인이 끝나지 않았습니다. 다시 실행해 주세요.')
    while True:
        raw = ask('텔레그램 휴대폰 번호 (예: 010-1234-5678): ')
        if re.search(r'[A-Za-z:]', raw or ''):
            print('휴대폰 번호를 넣어 주세요. 봇 토큰으로는 방을 읽을 수 없습니다.', flush=True)
            continue
        phone = normalize_phone(raw)
        if not phone:
            continue
        try:
            sent = await client.send_code_request(phone)
            break
        except errors.PhoneNumberInvalidError:
            print(f'번호 형식이 맞지 않습니다 ({phone}). 다시 넣어 주세요.', flush=True)
        except errors.FloodWaitError as e:
            sys.exit(f'텔레그램이 잠시 막았습니다. {int(getattr(e, "seconds", 0)) // 60 + 1}분 뒤 다시 실행해 주세요.')
        except Exception as e:
            if type(e).__name__ == 'SendCodeUnavailableError':
                sys.exit('텔레그램이 지금은 코드를 더 보내지 않습니다 (여러 번 요청됨). QR 코드 로그인(1번)을 사용하거나 30분쯤 뒤 다시 실행해 주세요.')
            raise
    while True:
        place = code_place(sent)
        if place is None:
            sys.exit('텔레그램이 이 계정의 로그인 이메일을 먼저 등록하라고 합니다. 휴대폰 텔레그램 앱 → 설정 → 개인정보 및 보안 →'
                     ' 로그인 이메일을 등록한 뒤 다시 실행해 주세요.')
        print(f'코드를 보냈습니다 → {place}', flush=True)
        _drop_typeahead()
        code = ask('받은 코드 5자리 (안 왔으면 r 입력 후 Enter = 다시 보내기): ').strip().replace(' ', '').replace('-', '')
        if not code:
            # A browser console can send an extra empty line with Enter; never resend on that alone.
            continue
        if code.lower() in ('r', 'resend', '다시'):
            try:
                sent = await client.send_code_request(phone)
            except errors.FloodWaitError as e:
                sys.exit(f'텔레그램이 잠시 막았습니다. {int(getattr(e, "seconds", 0)) // 60 + 1}분 뒤 다시 실행해 주세요.')
            except Exception as e:
                # e.g. SendCodeUnavailableError: no other way left to resend. The code already sent still works.
                print(f'텔레그램이 코드를 더 보내지 않습니다 ({type(e).__name__}). 이미 받은 가장 최근 코드를 넣어 주세요.', flush=True)
            continue
        try:
            await client.sign_in(phone, code=code)
            break
        except errors.SessionPasswordNeededError:
            await _sign_in_2fa(client, errors, ask_secret)
            break
        except (errors.PhoneCodeInvalidError, errors.PhoneCodeEmptyError):
            print('코드가 맞지 않습니다. 다시 넣어 주세요.', flush=True)
        except errors.PhoneCodeExpiredError:
            print('코드가 만료되어 새로 보냅니다.', flush=True)
            try:
                sent = await client.send_code_request(phone)
            except Exception as e:
                sys.exit(f'새 코드를 받지 못했습니다 ({type(e).__name__}). 30분쯤 뒤 다시 실행해 주세요.')
    print('텔레그램 로그인 완료', flush=True)


# ---- 한 번만 하는 설정 (root) -------------------------------------------------------------------------------------------
def set_env_line(path, key, value):
    """Replaces or adds one KEY=value line; keeps every other line as it is."""
    lines = []
    try:
        with open(path, encoding='utf-8') as f:
            lines = f.read().splitlines()
    except FileNotFoundError:
        pass
    out, found = [], False
    for line in lines:
        if line.split('=', 1)[0].strip() == key and not line.lstrip().startswith('#'):
            out.append(f'{key}={value}')
            found = True
        else:
            out.append(line)
    if not found:
        out.append(f'{key}={value}')
    tmp = path + '.watch.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write('\n'.join(out) + '\n')
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def _ask(label, default='', secret=False):
    shown = f' [{default}]' if default and not secret else ''
    val = (getpass.getpass(f'{label}: ') if secret else input(f'{label}{shown}: ')).strip()
    return val or default


def unit_text():
    return f"""[Unit]
Description=Signal Lab 수호랑 chat forwarder (no trading)
After=network-online.target
Wants=network-online.target
[Service]
User=signallab
UMask=0077
WorkingDirectory={BASE}/app
Environment=SIGNAL_LAB_DATA_DIR={DATA}
ExecStart={VENV}/bin/python {SCRIPT}
Restart=always
RestartSec=10
NoNewPrivileges=true
ProtectSystem=full
ReadWritePaths={BASE}
[Install]
WantedBy=multi-user.target
"""


def setup():
    if os.geteuid() != 0:
        sys.exit('root로 실행해 주세요: sudo python3 ' + SCRIPT + ' --setup')

    def step(n, text):
        print(f'\n== {n}/5 {text}', flush=True)

    def set_env(key, value):
        set_env_line(ENV_FILE, key, value)
        shutil.chown(ENV_FILE, 'signallab', 'signallab')

    step(1, 'Python · Telethon 준비')
    if not os.path.exists(os.path.join(VENV, 'bin', 'python')):
        subprocess.run(['apt-get', 'install', '-y', '-qq', 'python3-venv'], check=False)
        subprocess.run([sys.executable, '-m', 'venv', VENV], check=True)
    subprocess.run([os.path.join(VENV, 'bin', 'pip'), 'install', '-q', '--upgrade', 'telethon', 'qrcode'], check=True)
    subprocess.run(['chown', '-R', 'signallab:signallab', VENV], check=True)

    step(2, '설정 확인 (이미 있는 값은 그대로 둡니다)')
    env = read_env(ENV_FILE)
    if not env.get('TELEGRAM_API_ID') or not env.get('TELEGRAM_API_HASH'):
        print('https://my.telegram.org → API development tools 에서 만든 값을 넣어 주세요.')
        set_env('TELEGRAM_API_ID', _ask('api_id (숫자)'))
        set_env('TELEGRAM_API_HASH', _ask('api_hash (화면에 보이지 않습니다)', secret=True))
    if not env.get('WATCH_BOT_TOKEN') and not env.get('TELEGRAM_BOT_TOKEN'):
        set_env('WATCH_BOT_TOKEN', _ask('알림 봇 토큰 (화면에 보이지 않습니다)', secret=True))
    if not env.get('WATCH_DEST_CHAT_ID') and not env.get('TELEGRAM_CHAT_ID'):
        set_env('WATCH_DEST_CHAT_ID', _ask('알림 받을 채팅 ID'))
    if not env.get('WATCH_CHATS'):
        set_env('WATCH_CHATS', _ask('감시할 방 (제목 일부, 여러 개는 쉼표)', '수호랑'))
    if 'WATCH_SENDERS' not in env:
        set_env('WATCH_SENDERS', _ask('전달할 보낸 사람 (이름 일부, 비우면 전체)', '수호랑'))
    env = read_env(ENV_FILE)
    print('감시 방:', env.get('WATCH_CHATS', ''), '· 보낸 사람:', env.get('WATCH_SENDERS', '') or '전체')

    step(3, '텔레그램 로그인 (QR 코드 스캔 추천 · 또는 휴대폰 번호 + 인증코드. 이 서버에서만 입력됩니다)')
    subprocess.run(['systemctl', 'stop', SERVICE], check=False)
    r = subprocess.run(['sudo', '-u', 'signallab', 'env', f'SIGNAL_LAB_DATA_DIR={DATA}', os.path.join(VENV, 'bin', 'python'),
                        SCRIPT, '--login'])
    if r.returncode != 0:
        sys.exit('로그인이 끝나지 않았습니다. 다시 실행해 주세요.')

    step(4, '전달 서비스 등록 (메인 signal-lab 서버는 재시작하지 않습니다)')
    with open(f'/etc/systemd/system/{SERVICE}.service', 'w', encoding='utf-8') as f:
        f.write(unit_text())
    subprocess.run(['systemctl', 'daemon-reload'], check=True)
    subprocess.run(['systemctl', 'enable', SERVICE], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    subprocess.run(['systemctl', 'restart', SERVICE], check=True)

    step(5, '확인')
    time.sleep(20)
    subprocess.run(['journalctl', '-u', SERVICE, '-n', '8', '--no-pager'], check=False)
    print('\n설정 완료. 텔레그램에 "✅ 수호랑 채팅 전달 연결됨" 메시지가 오면 정상입니다.', flush=True)


PICK_FILE = os.path.join(DATA, 'watch-room-pick.json')


async def pick_room(ask=input):
    """Runs as signallab: lists the account's groups/channels and writes the chosen peer id to PICK_FILE."""
    from telethon import TelegramClient, utils
    cfg = load_config()
    client = TelegramClient(SESSION, cfg['apiId'], cfg['apiHash'])
    await client.connect()
    if not await client.is_user_authorized():
        await client.disconnect()
        sys.exit('텔레그램 로그인이 먼저 필요합니다: sudo python3 ' + SCRIPT + ' --setup')
    if await session_is_bot(client):
        await client.disconnect()
        sys.exit('지금은 봇으로 로그인되어 있습니다. 먼저 다시 설정해 주세요: sudo python3 ' + SCRIPT + ' --setup (휴대폰 번호로 로그인)')
    dialogs = [d for d in await client.get_dialogs(limit=None) if getattr(d, 'is_group', False) or getattr(d, 'is_channel', False)]
    await client.disconnect()
    order = room_candidates(cfg['chats'] or ['수호랑'], dialogs, limit=len(dialogs) or 1)
    rooms = []
    for title in order:
        for d in dialogs:
            if str(getattr(d, 'name', '') or '').strip() == title:
                rooms.append((utils.get_peer_id(d.entity), title))
                break
    if not rooms:
        sys.exit('이 계정이 들어가 있는 단체방·채널이 없습니다.')
    for i, (_, title) in enumerate(rooms[:40], 1):
        print(f'{i:>2}. {title}')
    while True:
        raw = ask('수호랑 채팅이 올라오는 방 번호: ').strip()
        if raw.isdigit() and 1 <= int(raw) <= min(len(rooms), 40):
            break
        print('목록의 번호를 넣어 주세요.')
    pid, title = rooms[int(raw) - 1]
    with open(PICK_FILE, 'w', encoding='utf-8') as f:
        json.dump({'id': pid, 'title': title}, f, ensure_ascii=False)


def choose_room():
    """Root: pick the watched room from the logged-in account's list, save WATCH_CHATS as its id, restart the forwarder only."""
    if os.geteuid() != 0:
        sys.exit('root로 실행해 주세요: sudo python3 ' + SCRIPT + ' --room')
    subprocess.run(['systemctl', 'stop', SERVICE], check=False)
    try:
        os.remove(PICK_FILE)
    except FileNotFoundError:
        pass
    subprocess.run(['sudo', '-u', 'signallab', 'env', f'SIGNAL_LAB_DATA_DIR={DATA}', os.path.join(VENV, 'bin', 'python'),
                    SCRIPT, '--pick-room'])
    try:
        with open(PICK_FILE, encoding='utf-8') as f:
            pick = json.load(f)
        os.remove(PICK_FILE)
    except (FileNotFoundError, ValueError):
        subprocess.run(['systemctl', 'start', SERVICE], check=False)
        sys.exit('방을 고르지 않았습니다. 감시 방은 그대로입니다.')
    set_env_line(ENV_FILE, 'WATCH_CHATS', str(pick['id']))
    shutil.chown(ENV_FILE, 'signallab', 'signallab')
    subprocess.run(['systemctl', 'restart', SERVICE], check=False)
    print(f"감시 방을 '{pick['title']}' 으로 바꿨습니다. 텔레그램에 \"✅ 수호랑 채팅 전달 연결됨\" 이 다시 오면 정상입니다.", flush=True)


def test_send():
    cfg = load_config()
    miss = missing_settings(cfg, need_login=False)
    if miss:
        sys.exit('설정이 비어 있습니다: ' + ', '.join(miss))
    send_text(cfg, '🧪 수호랑 채팅 전달 시험 메시지입니다.')
    print('시험 메시지를 보냈습니다.')


if __name__ == '__main__':
    arg = sys.argv[1] if len(sys.argv) > 1 else ''
    if arg == '--setup':
        setup()
    elif arg == '--test':
        test_send()
    elif arg == '--room':
        choose_room()
    elif arg == '--pick-room':
        asyncio.run(pick_room())
    else:
        asyncio.run(run(login_mode=(arg == '--login')))
