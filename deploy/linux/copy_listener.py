#!/usr/bin/env python3
"""Signal Lab copy-trading listener (user 2026-11-13).

Reads the followed private Telegram channel with the user's own Telegram account (Telethon) and
passes each new message to the local Signal Lab server, which copies it on the BingX TESTNET
(copy_executor.mjs). Nothing is sent anywhere else. Settings come from /opt/signallab/data/.env:
  TELEGRAM_API_ID / TELEGRAM_API_HASH   from https://my.telegram.org (the user creates them)
  COPY_CHANNEL_ID                        e.g. -1001234567890 (t.me/c/1234567890)
  COPY_LISTENER_TOKEN                    shared with the server (copy.sh creates it)
  SIGNAL_LAB_PORT                        default 3000 (the server's PORT)
  PUMP_ALERT_CHATS                       급변 알림 chats (user 2026-11-24): comma-separated usernames or ids, default
                                         ggangalt2_bot; empty = off. Each message goes to /api/pump-alert (same token).
                                         Separate handler, queue and connection: the copy channel is handled as before,
                                         and a chat that cannot be resolved is logged and skipped (never exits).
The login session file (copy.session) stays in the data folder, readable only by signallab.

Liveness and self-restart (user decision 2026-11-24 17:34 "2번은 그대로 진행"):
  - Every 60 s a heartbeat goes to /api/copy/heartbeat (same token): version (hash of this file), Telethon connected,
    last copy message id/time, last pump alert time, queue sizes. Its own task, thread and connection: it never waits on
    or breaks the copy handler. The server alerts "카피 수신 끊김" / "카피 수신 복구" from it.
  - Every 60 s this file's hash is compared with the one it started with. When an update changed it (and the new file
    compiles), the listener waits until no copy POST is in flight and both queues are empty (at most 30 s; if still busy
    it tries again at the next check), then exits with code 0; systemd (Restart=always) starts the new code ~10 s later.
  - On start, messages of the copy channel that arrived while it was not running (newer than the last forwarded id in
    copy-listener-state.json, at most 20, and only those at most COPY_CATCHUP_MAX_AGE_SEC = 120 s old) are forwarded
    in order before live ones. The server handles each message id once (copy_executor seen list), so a message sent
    twice is never traded twice. COPY_CATCHUP_MAX_AGE_SEC=0 turns this off.
    Only a complete gap is sent (review 2026-11-24): when one missed text message is older than the age limit, there
    are more than 20, or reading the channel failed, NONE of the missed ones are sent (as before this catch-up), since
    the rest would reach the copy executor without what came before them (a MONITOR_START cut off makes its
    re-announced positions new entries / adds; a close cut off before a re-entry makes it an add). The saved id is
    kept per channel (another channel's id is ignored).
"""
import asyncio, concurrent.futures, datetime, hashlib, html, http.client, json, os, re, sys, threading, time, urllib.error, urllib.request, uuid
from telethon import TelegramClient, events, utils

# Ensure SQLite session files (-wal/-shm/-journal) are created 0600 only.
os.umask(0o077)

def env(path):
    out = {}
    try:
        for line in open(path, encoding='utf-8'):
            line = line.strip()
            if line and not line.startswith('#') and '=' in line:
                k, v = line.split('=', 1); out[k.strip()] = v.strip().strip('"').strip("'")
    except FileNotFoundError:
        pass
    return out

DATA = os.environ.get('SIGNAL_LAB_DATA_DIR', '/opt/signallab/data')
E = {**env(os.path.join(DATA, '.env')), **os.environ}
API_ID, API_HASH = int(E.get('TELEGRAM_API_ID', '0') or 0), E.get('TELEGRAM_API_HASH', '')
CHANNEL = int(E.get('COPY_CHANNEL_ID', '0') or 0)
TOKEN = E.get('COPY_LISTENER_TOKEN', '')
PORT = int(E.get('SIGNAL_LAB_PORT', E.get('PORT', '3000')) or 3000)
URL = f"http://127.0.0.1:{PORT}/api/copy/message"
PUMP_PATH = '/api/pump-alert'
# Unset = the bot the user subscribed to; an explicit empty value turns the pump alerts off.
PUMP_CHATS = [x.strip().lstrip('@') for x in (E['PUMP_ALERT_CHATS'] if 'PUMP_ALERT_CHATS' in E else 'ggangalt2_bot').split(',') if x.strip()]
# Topic/sender watcher (user 2026-11-29): forwards matching sender's chart photos & coin/level analysis to a dedicated bot.
WATCH_BOT_TOKEN = E.get('WATCH_BOT_TOKEN', '').strip()
WATCH_DEST_CHAT_ID = (E.get('WATCH_DEST_CHAT_ID', '') or E.get('TELEGRAM_CHAT_ID', '')).strip()
WATCH_CHATS = [x.strip() for x in E.get('WATCH_CHATS', '').split(',') if x.strip()]
WATCH_SENDERS = [x.strip() for x in E.get('WATCH_SENDERS', '').split(',') if x.strip()]
if not (API_ID and API_HASH and CHANNEL and len(TOKEN) >= 24):
    sys.exit('설정 누락: TELEGRAM_API_ID, TELEGRAM_API_HASH, COPY_CHANNEL_ID, COPY_LISTENER_TOKEN (copy.sh로 설정)')

def _int_env(name, default, lo, hi):
    try:
        return max(lo, min(hi, int(float(E.get(name, default)))))
    except (TypeError, ValueError):
        return default

SCRIPT = os.path.abspath(__file__)
STATE_FILE = os.path.join(DATA, 'copy-listener-state.json')
HEARTBEAT_PATH = '/api/copy/heartbeat'
HEARTBEAT_SEC = _int_env('COPY_HEARTBEAT_SEC', 60, 1, 600)
SELF_CHECK_SEC = _int_env('COPY_SELF_CHECK_SEC', 60, 1, 3600)
DRAIN_WAIT_SEC = _int_env('COPY_RESTART_DRAIN_SEC', 30, 1, 120)
CATCHUP_MAX_AGE_SEC = _int_env('COPY_CATCHUP_MAX_AGE_SEC', 120, 0, 600)
CATCHUP_LIMIT = 20
CATCHUP_FETCH = CATCHUP_LIMIT * 3  # posts without text (photos, service messages) count toward one history read too

def file_hash(path):
    try:
        with open(path, 'rb') as f:
            return hashlib.sha256(f.read()).hexdigest()
    except OSError:
        return None

START_HASH = file_hash(SCRIPT) or ''
VERSION = START_HASH[:12] or 'unknown'
now_ms = lambda: int(time.time() * 1000)
STATS = {'startedAt': now_ms(), 'lastCopyId': None, 'lastCopyAt': None, 'lastCopyDeliveredAt': None, 'lastPumpAt': None,
         'catchup': None}
copy_in_flight = 0   # copy payloads being delivered right now (deliver() running)
pump_in_flight = 0
catchup_buffer = None  # a list while the start catch-up runs: live copy messages wait in it (kept in id order)
catchup_running = False

_conn_lock = threading.Lock()
_conn = None

def post(payload):
    global _conn
    body = json.dumps(payload).encode()
    headers = {'Content-Type': 'application/json', 'X-Copy-Token': TOKEN, 'Connection': 'keep-alive'}
    with _conn_lock:
        for attempt in range(2):
            try:
                if _conn is None:
                    _conn = http.client.HTTPConnection('127.0.0.1', PORT, timeout=20)
                _conn.request('POST', '/api/copy/message', body=body, headers=headers)
                resp = _conn.getresponse()
                raw = resp.read().decode('utf-8', errors='replace')
                if resp.status >= 400:
                    raise urllib.error.HTTPError(URL, resp.status, resp.reason, resp.headers, None) if not raw else _http_err(resp.status, resp.reason, raw)
                return raw[:300]
            except urllib.error.HTTPError:
                raise
            except Exception:
                try:
                    if _conn is not None:
                        _conn.close()
                except Exception:
                    pass
                _conn = None
                if attempt == 1:
                    raise

def _http_err(code, reason, body_text):
    err = urllib.error.HTTPError(URL, code, reason, {}, None)
    err.read = lambda: body_text.encode('utf-8', errors='replace')
    return err

client = TelegramClient(os.path.join(DATA, 'copy'), API_ID, API_HASH)
delivery_queue = None
pump_queue = None
pump_ids = set()   # resolved peer ids of PUMP_CHATS (filled in main; the handler ignores everything else)

def load_state():
    try:
        with open(STATE_FILE, encoding='utf-8') as f:
            st = json.load(f)
        return st if isinstance(st, dict) else {}
    except (OSError, ValueError):
        return {}

def last_forwarded_id():
    """The saved last id for THIS channel, or None: no file, a corrupt one, another channel's id (COPY_CHANNEL_ID was
    changed; its id would hide this channel's messages and never be overwritten) or a value that is no message id."""
    st = load_state()
    last = st.get('lastId')
    if st.get('channel', CHANNEL) != CHANNEL or type(last) is not int or not 0 < last < 2 ** 31:
        return None
    return last

def save_forwarded(payload):
    """The last copy message id the server has answered for (copy-listener-state.json, 0600). Never raises."""
    try:
        last = last_forwarded_id()
        if last is not None and last >= payload['id']:
            return
        tmp = STATE_FILE + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump({'channel': CHANNEL, 'lastId': payload['id'], 'lastDate': payload.get('date'), 'savedAt': now_ms()}, f)
        os.replace(tmp, STATE_FILE)
    except Exception as e:
        print(f"[COPY] 상태 저장 실패: {type(e).__name__}", flush=True)

async def deliver(payload):
    global copy_in_flight
    copy_in_flight += 1
    try:
        if await _deliver(payload):
            STATS['lastCopyDeliveredAt'] = now_ms()
            save_forwarded(payload)
    finally:
        copy_in_flight -= 1

async def _deliver(payload):
    msg_id = payload['id']
    # The server may be restarting (an update takes up to about a minute): retry for about 3 minutes.
    # The server ignores a message id it has already handled, so a retry never trades twice.
    for wait in (0, 1, 2, 5, 10, 15, 20, 30, 30, 30):
        if wait:
            await asyncio.sleep(wait)
        try:
            res = await asyncio.get_running_loop().run_in_executor(None, post, payload)
            print(f"[COPY] {msg_id} -> {res}" + (f" (재시도, {wait}초 대기 후)" if wait else ''), flush=True)
            return True
        except urllib.error.HTTPError as e:
            detail = ''
            try:
                detail = e.read().decode('utf-8', errors='replace')[:200]
            except Exception:
                pass
            if 400 <= e.code < 500 and e.code != 429:
                print(f"[COPY] {msg_id} 영구 오류 HTTP {e.code} (재시도 중단): {detail}", flush=True)
                return True
            print(f"[COPY] {msg_id} 전달 실패 HTTP {e.code}: {detail}", flush=True)
        except Exception as e:
            print(f"[COPY] {msg_id} 전달 실패: {e}", flush=True)
    print(f"[COPY] {msg_id} 최종 전달 실패 (약 3분 재시도)", flush=True)
    return False

delivery_seq = 0

def is_close_card(text):
    t = str(text or '')
    return ('포지션 청산' in t) or ('전량 청산' in t) or ('청산 완료' in t) or ('POSITION CLOSED' in t.upper())

def enqueue_copy(payload, *, preserve_order=False):
    global delivery_seq
    delivery_seq += 1
    prio = 1 if preserve_order else (0 if is_close_card(payload.get('text')) else 1)
    delivery_queue.put_nowait((prio, delivery_seq, payload))

async def delivery_worker():
    while True:
        _, _, payload = await delivery_queue.get()
        try:
            await deliver(payload)
        finally:
            delivery_queue.task_done()

def copy_payload(msg):
    text = (getattr(msg, 'message', None) or '')[:4000]
    if not text or getattr(msg, 'date', None) is None:
        return None
    return {'id': msg.id, 'date': int(msg.date.timestamp() * 1000), 'text': text}

@client.on(events.NewMessage(chats=CHANNEL))
async def on_message(event):
    payload = copy_payload(event.message)
    if not payload:
        return
    STATS['lastCopyId'], STATS['lastCopyAt'] = payload['id'], now_ms()
    if catchup_buffer is not None:
        catchup_buffer.append(payload)  # sent right after the missed ones, in id order
        return
    if delivery_queue is not None:
        enqueue_copy(payload, preserve_order=False)
    else:
        await deliver(payload)

async def catch_up():
    """Copy messages that arrived while the listener was not running (restart gap): newer than the last forwarded id,
    at most CATCHUP_LIMIT, and only up to CATCHUP_MAX_AGE_SEC old (an older card is stale: no late entry from it).
    Live messages received meanwhile wait in catchup_buffer; both go out in id order, each id once. Never raises.
    Only a complete gap goes out: a missed text message older than the age limit, more than CATCHUP_LIMIT of them, or a
    failed read means none of the missed ones are sent (the rest would arrive without what came before them)."""
    global catchup_buffer, catchup_running
    found, error, gap = [], None, None
    try:
        if CATCHUP_MAX_AGE_SEC > 0:
            last = last_forwarded_id()
            cutoff = time.time() - CATCHUP_MAX_AGE_SEC
            kwargs = {'limit': CATCHUP_FETCH}
            if last is not None:
                kwargs['min_id'] = last
            async def fetch():
                nonlocal gap
                read = 0
                async for m in client.iter_messages(CHANNEL, **kwargs):  # newest first (only ids after `last`)
                    read += 1
                    p = copy_payload(m)
                    date = getattr(m, 'date', None)
                    if date is not None and date.timestamp() < cutoff:
                        if last is None:
                            return  # no saved id: only the recent window is looked at
                        if p:
                            gap = 'OLD'  # missed, but too old to send: everything after it would lack it
                            return
                        continue  # an old post without text was never forwarded anyway; older text ones still count
                    if p:
                        found.append(p)
                        if len(found) > CATCHUP_LIMIT:
                            gap = 'LIMIT'
                            return
                if read >= CATCHUP_FETCH:
                    gap = 'LIMIT'  # one read was full: older missed messages may lie beyond it
            await asyncio.wait_for(fetch(), timeout=20)
    except Exception as e:
        error = type(e).__name__
        print(f"[COPY] 놓친 메시지 확인 실패 ({error}) — 새 메시지만 받습니다", flush=True)
    finally:
        buffered = catchup_buffer or []
        catchup_buffer = None
        skipped = 0
        if error or gap:
            # Never a part: the oldest missed ones are not in it (or unknown), so none of them go out.
            skipped = len([p for p in found if p['id'] not in {b['id'] for b in buffered}])
            found = []
            if gap:
                why = f"{CATCHUP_MAX_AGE_SEC}초보다 오래된 메시지가 있음" if gap == 'OLD' else f"{CATCHUP_LIMIT}건 넘음"
                print(f"[COPY] 재시작 동안 놓친 메시지를 다시 보내지 않습니다 ({why}, 최근 {skipped}건 포함) — 앞부분이 빠진 채"
                      " 보내면 모니터 재시작 카드가 새 진입·추매로 처리될 수 있습니다. 채널을 직접 확인하세요", flush=True)
        merged, seen = [], set()
        for p in sorted(found + buffered, key=lambda x: x['id']):
            if p['id'] not in seen:
                seen.add(p['id'])
                merged.append(p)
        for p in merged:
            enqueue_copy(p, preserve_order=True)
        catchup_running = False
        missed = len([p for p in found if p['id'] not in {b['id'] for b in buffered}])
        STATS['catchup'] = {'forwarded': missed, 'skipped': skipped, 'at': now_ms(),
                            'error': error or (f'GAP_{gap}' if gap else None)}
        if missed:
            print(f"[COPY] 재시작 동안 놓친 메시지 {missed}건 전달 (최근 {CATCHUP_MAX_AGE_SEC}초 안, 서버가 같은 id는 한 번만 처리)", flush=True)

# ---- 급변 알림 (pump alerts) -------------------------------------------------------------------
# Kept apart from the copy path: its own queue and worker, a fresh short-lived connection per POST (never the copy
# connection or its lock), a shorter retry, and every error caught here.
def post_pump(payload):
    body = json.dumps(payload).encode()
    conn = http.client.HTTPConnection('127.0.0.1', PORT, timeout=10)
    try:
        conn.request('POST', PUMP_PATH, body=body, headers={'Content-Type': 'application/json', 'X-Copy-Token': TOKEN})
        resp = conn.getresponse()
        raw = resp.read().decode('utf-8', errors='replace')
        return resp.status, raw[:200]
    finally:
        conn.close()

async def deliver_pump(payload):
    for wait in (0, 2, 5, 10, 20, 30):
        if wait:
            await asyncio.sleep(wait)
        try:
            status, raw = await asyncio.get_running_loop().run_in_executor(None, post_pump, payload)
            if status < 400:
                print(f"[PUMP] {payload['id']} -> {raw}", flush=True)
                return
            print(f"[PUMP] {payload['id']} HTTP {status}: {raw}", flush=True)
            if 400 <= status < 500 and status != 429:
                return
        except Exception as e:
            print(f"[PUMP] {payload['id']} 전달 실패: {e}", flush=True)
    print(f"[PUMP] {payload['id']} 최종 전달 실패", flush=True)

async def pump_worker():
    global pump_in_flight
    while True:
        payload = await pump_queue.get()
        pump_in_flight += 1
        try:
            await deliver_pump(payload)
        except Exception as e:
            print(f"[PUMP] 처리 오류: {e}", flush=True)
        finally:
            pump_in_flight -= 1
            pump_queue.task_done()

async def resolve_pump_chats():
    """Resolve PUMP_CHATS to peer ids. A chat that cannot be resolved is logged and skipped, then tried again
    every 10 minutes; the copy listener keeps running either way."""
    pending = list(PUMP_CHATS)
    while pending:
        left = []
        for name in pending:
            try:
                ent = await client.get_entity(int(name) if name.lstrip('-').isdigit() else name)
                pump_ids.add(utils.get_peer_id(ent))
                print(f"[PUMP] 알림 수신: {getattr(ent, 'username', None) or getattr(ent, 'title', None) or name}", flush=True)
            except Exception as e:
                print(f"[PUMP] {name} 확인 실패 (10분 뒤 다시 시도): {type(e).__name__}", flush=True)
                left.append(name)
        pending = left
        if pending:
            await asyncio.sleep(600)

@client.on(events.NewMessage(incoming=True))
async def on_pump_message(event):
    # No chats= filter here on purpose: an unresolvable chat in an event filter would raise inside Telethon's
    # dispatch, next to the copy handler. Ids are compared here instead.
    try:
        if not pump_ids or event.chat_id not in pump_ids or pump_queue is None:
            return
        msg = event.message
        text = (msg.message or '')[:4000]
        if not text:
            return
        STATS['lastPumpAt'] = now_ms()
        # Never waits: a full queue drops this alert instead of holding up Telethon's update dispatch.
        pump_queue.put_nowait({'id': msg.id, 'chat': str(event.chat_id), 'date': int(msg.date.timestamp() * 1000), 'text': text})
    except asyncio.QueueFull:
        print('[PUMP] 대기열 가득 참 — 알림 1건 버림', flush=True)
    except Exception as e:
        print(f"[PUMP] 수신 오류: {e}", flush=True)

# ---- 특정 발신자 · 잡담/홍보 제외 전체 전달 (user 2026-11-29, broadened 2026-12-04) ------------------
# Completely isolated from copy & pump paths: own queue, worker, and Telegram Bot API calls.
WATCH_NOISE_RE = re.compile(r'(네프콘|구독료|구독시스템|에센셜\s*블프|share_your_love|tradingview\.com/pricing|할인|도움이\s*될수도)', re.I)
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

def matches_watch_sender(sender_name, username, sender_id, filters=None):
    rules = WATCH_SENDERS if filters is None else filters
    if not rules:
        return True
    name_l = str(sender_name or '').strip().lower()
    user_l = str(username or '').strip().lstrip('@').lower()
    sid_s = str(sender_id or '').strip()
    for raw in rules:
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

def _tg_bot_post_json(bot_token, method, payload):
    url = f"https://api.telegram.org/bot{bot_token}/{method}"
    req = urllib.request.Request(url, data=json.dumps(payload).encode('utf-8'),
                                 headers={'Content-Type': 'application/json'}, method='POST')
    with urllib.request.urlopen(req, timeout=15) as resp:
        return resp.status, resp.read(200).decode('utf-8', errors='replace')

def _tg_bot_send_photo(bot_token, chat_id, photo_bytes, caption=''):
    boundary = f"----SignalLab{uuid.uuid4().hex}"
    parts = []
    def add_field(k, v):
        parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode('utf-8'))
    add_field('chat_id', str(chat_id))
    if caption:
        add_field('caption', caption)
        add_field('parse_mode', 'HTML')
    parts.append(
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"photo\"; filename=\"chart.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n".encode('utf-8')
        + photo_bytes + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode('utf-8'))
    body = b''.join(parts)
    url = f"https://api.telegram.org/bot{bot_token}/sendPhoto"
    req = urllib.request.Request(url, data=body, headers={'Content-Type': f'multipart/form-data; boundary={boundary}'}, method='POST')
    with urllib.request.urlopen(req, timeout=25) as resp:
        return resp.status, resp.read(200).decode('utf-8', errors='replace')

watch_queue = None
watch_ids = {}  # peer_id -> chat_title

def _send_watch_item(item):
    if not (WATCH_BOT_TOKEN and WATCH_DEST_CHAT_ID):
        return
    kst = datetime.datetime.fromtimestamp(item['date'] / 1000.0, tz=datetime.timezone(datetime.timedelta(hours=9)))
    header = f"📌 <b>[{html.escape(item['sender'])}]</b> {html.escape(item['chatTitle'])} · {kst.strftime('%H:%M')} KST"
    body = html.escape(item['text']) if item['text'] else ''
    full = f"{header}\n\n{body}" if body else header
    photo_bytes = item.get('photoBytes')
    if photo_bytes:
        if len(full) <= 1024:
            _tg_bot_send_photo(WATCH_BOT_TOKEN, WATCH_DEST_CHAT_ID, photo_bytes, full)
        else:
            _tg_bot_send_photo(WATCH_BOT_TOKEN, WATCH_DEST_CHAT_ID, photo_bytes, header)
            _tg_bot_post_json(WATCH_BOT_TOKEN, 'sendMessage', {
                'chat_id': WATCH_DEST_CHAT_ID, 'text': full[:4096], 'parse_mode': 'HTML', 'disable_web_page_preview': True,
            })
    else:
        _tg_bot_post_json(WATCH_BOT_TOKEN, 'sendMessage', {
            'chat_id': WATCH_DEST_CHAT_ID, 'text': full[:4096], 'parse_mode': 'HTML', 'disable_web_page_preview': True,
        })

async def watch_worker():
    while True:
        item = await watch_queue.get()
        try:
            await asyncio.get_running_loop().run_in_executor(None, _send_watch_item, item)
            print(f"[WATCH] 전달 완료: {item['sender']} ({'사진+' if item.get('photoBytes') else ''}{len(item['text'])}자)", flush=True)
        except Exception as e:
            print(f"[WATCH] 전송 실패: {e}", flush=True)
        finally:
            watch_queue.task_done()

async def resolve_watch_chats():
    """Resolve WATCH_CHATS by id, @username, or partial dialog title. Never exits on failure."""
    pending = list(WATCH_CHATS)
    while pending:
        left = []
        dialogs = None
        for raw in pending:
            name = raw.lstrip('@')
            try:
                ent = await client.get_entity(int(name) if name.lstrip('-').isdigit() else name)
                pid = utils.get_peer_id(ent)
                title = getattr(ent, 'title', None) or getattr(ent, 'username', None) or raw
                watch_ids[pid] = str(title)
                print(f"[WATCH] 방 감시 시작: {title} (id={pid})", flush=True)
                continue
            except Exception:
                pass
            try:
                if dialogs is None:
                    dialogs = await client.get_dialogs(limit=200)
                needle = raw.lower()
                matched = [d for d in dialogs if needle in str(getattr(d, 'name', '') or '').lower()]
                if matched:
                    for d in matched:
                        pid = utils.get_peer_id(d.entity)
                        watch_ids[pid] = str(d.name or raw)
                        print(f"[WATCH] 방 감시 시작(제목 일치): {d.name} (id={pid})", flush=True)
                else:
                    print(f"[WATCH] '{raw}' 방을 찾지 못함 (10분 뒤 재시도)", flush=True)
                    left.append(raw)
            except Exception as e:
                print(f"[WATCH] '{raw}' 확인 실패 (10분 뒤 재시도): {type(e).__name__}", flush=True)
                left.append(raw)
        pending = left
        if pending:
            await asyncio.sleep(600)

@client.on(events.NewMessage())
async def on_watch_message(event):
    try:
        if not watch_ids or event.chat_id not in watch_ids or watch_queue is None:
            return
        msg = event.message
        sender = await event.get_sender()
        first = getattr(sender, 'first_name', None) or ''
        last = getattr(sender, 'last_name', None) or ''
        title = getattr(sender, 'title', None) or ''
        sender_name = (' '.join(x for x in (first, last) if x) or title or '알 수 없음').strip()
        username = getattr(sender, 'username', None) or ''
        sender_id = getattr(sender, 'id', None) or getattr(msg, 'sender_id', None)
        if not matches_watch_sender(sender_name, username, sender_id):
            return
        text = (getattr(msg, 'message', None) or '')[:3800]
        doc = getattr(msg, 'document', None)
        is_img_doc = bool(doc and str(getattr(doc, 'mime_type', '') or '').startswith('image/'))
        has_photo = bool(getattr(msg, 'photo', None) or is_img_doc)
        if not is_watch_topic_match(text, has_photo=has_photo):
            return
        photo_bytes = None
        if has_photo:
            try:
                data = await asyncio.wait_for(client.download_media(msg, file=bytes), timeout=20)
                if isinstance(data, (bytes, bytearray)) and data:
                    photo_bytes = bytes(data)
            except Exception as e:
                print(f"[WATCH] 사진 다운로드 실패: {type(e).__name__}", flush=True)
        watch_queue.put_nowait({
            'id': msg.id,
            'date': int(msg.date.timestamp() * 1000) if getattr(msg, 'date', None) else now_ms(),
            'chatTitle': watch_ids.get(event.chat_id, str(event.chat_id)),
            'sender': sender_name,
            'text': text,
            'photoBytes': photo_bytes,
        })
    except asyncio.QueueFull:
        print('[WATCH] 대기열 가득 참 — 1건 버림', flush=True)
    except Exception as e:
        print(f"[WATCH] 수신 오류: {e}", flush=True)

# ---- 하트비트 · 자동 재시작 (user decision 2026-11-24 17:34) ---------------------------------------------------------
# Own thread pool (one thread) and a fresh short connection per beat: a slow or dead server never holds up the copy POSTs.
_hb_pool = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix='heartbeat')

def heartbeat_payload():
    try:
        connected = bool(client.is_connected())
    except Exception:
        connected = False
    return {'version': VERSION, 'connected': connected, 'pid': os.getpid(), **{k: v for k, v in STATS.items()},
            'queues': {'copy': delivery_queue.qsize() if delivery_queue is not None else 0,
                       'pump': pump_queue.qsize() if pump_queue is not None else 0},
            'inFlight': copy_in_flight}

def post_heartbeat(payload):
    conn = http.client.HTTPConnection('127.0.0.1', PORT, timeout=5)
    try:
        conn.request('POST', HEARTBEAT_PATH, body=json.dumps(payload).encode(),
                     headers={'Content-Type': 'application/json', 'X-Copy-Token': TOKEN})
        resp = conn.getresponse()
        return resp.status, resp.read(200).decode('utf-8', errors='replace')
    finally:
        conn.close()

async def heartbeat_loop():
    failing = False
    while True:
        try:
            status, raw = await asyncio.wait_for(
                asyncio.get_running_loop().run_in_executor(_hb_pool, post_heartbeat, heartbeat_payload()), timeout=15)
            if status >= 400 and not failing:
                print(f"[HEARTBEAT] 서버 응답 HTTP {status}: {raw[:120]}", flush=True)
            failing = status >= 400
        except asyncio.CancelledError:
            raise
        except Exception as e:
            if not failing:  # logged once per outage, not every minute
                print(f"[HEARTBEAT] 전송 실패: {type(e).__name__}", flush=True)
            failing = True
        await asyncio.sleep(HEARTBEAT_SEC)

def busy():
    return bool(catchup_running or copy_in_flight or pump_in_flight
                or (delivery_queue is not None and delivery_queue.qsize())
                or (pump_queue is not None and pump_queue.qsize()))

def compiles(path):
    try:
        with open(path, 'rb') as f:
            compile(f.read(), path, 'exec')
        return True
    except Exception:
        return False

restart_requested = False

async def self_update_watch():
    """Exit cleanly after an update changed this file, so systemd (Restart=always) runs the new code."""
    global restart_requested
    bad_hash = None
    while True:
        await asyncio.sleep(SELF_CHECK_SEC)
        try:
            h = file_hash(SCRIPT)
            if not h or h == START_HASH:
                continue
            if not compiles(SCRIPT):
                if h != bad_hash:
                    print(f"[COPY] 새 버전({h[:12]})이 문법 검사를 통과하지 못해 지금 버전({VERSION})으로 계속 받습니다", flush=True)
                    bad_hash = h
                continue
            loop = asyncio.get_running_loop()
            deadline = loop.time() + DRAIN_WAIT_SEC
            while busy() and loop.time() < deadline:
                await asyncio.sleep(0.5)
            if busy():
                print(f"[COPY] 새 버전 감지 — 전달 중인 메시지가 있어 {SELF_CHECK_SEC}초 뒤 다시 확인", flush=True)
                continue
            print(f"[COPY] 새 버전 감지 ({VERSION} → {h[:12]}) — 대기열 비움 확인, 종료 후 systemd가 새 코드로 다시 시작", flush=True)
            restart_requested = True
            await client.disconnect()
            return
        except asyncio.CancelledError:
            raise
        except Exception as e:
            print(f"[COPY] 업데이트 확인 오류: {type(e).__name__}", flush=True)

async def main():
    global delivery_queue, pump_queue, watch_queue, catchup_buffer, catchup_running
    login_mode = len(sys.argv) > 1 and sys.argv[1] == '--login'
    if not login_mode:
        # Before connecting: live copy messages that arrive during the start catch-up wait in this buffer.
        delivery_queue = asyncio.PriorityQueue()
        catchup_buffer, catchup_running = [], True
    if login_mode or sys.stdin.isatty():
        await client.start()  # first run (copy.sh): asks for the phone number and the login code
    else:
        await client.connect()
        if not await client.is_user_authorized():
            sys.exit('[COPY] 텔레그램 세션이 만료되었거나 로그인되지 않았습니다. copy.sh로 다시 로그인하세요.')
    if login_mode:
        ent = await client.get_entity(CHANNEL)
        print('로그인 완료 · 채널 확인:', getattr(ent, 'title', CHANNEL)); return
    worker = asyncio.create_task(delivery_worker())
    pump_tasks = []
    if PUMP_CHATS:
        pump_queue = asyncio.Queue(maxsize=500)
        pump_tasks = [asyncio.create_task(pump_worker()), asyncio.create_task(resolve_pump_chats())]
    else:
        print('[PUMP] PUMP_ALERT_CHATS 비어 있음 — 급변 알림 꺼짐', flush=True)
    watch_tasks = []
    if WATCH_BOT_TOKEN and WATCH_DEST_CHAT_ID and WATCH_CHATS:
        watch_queue = asyncio.Queue(maxsize=200)
        watch_tasks = [asyncio.create_task(watch_worker()), asyncio.create_task(resolve_watch_chats())]
        print(f"[WATCH] 활성화 — 방 {len(WATCH_CHATS)}개 · 대상 {WATCH_SENDERS or ['전체']}", flush=True)
    ops_tasks = [asyncio.create_task(heartbeat_loop()), asyncio.create_task(self_update_watch())]
    await catch_up()
    print(f'[COPY] 채널 수신 대기 중 (버전 {VERSION})', flush=True)
    try:
        await client.run_until_disconnected()
    finally:
        if restart_requested:
            # A message that came in between the last check and the disconnect still goes out (at most 20 s).
            try:
                await asyncio.wait_for(delivery_queue.join(), timeout=20)
            except Exception:
                pass
        worker.cancel()
        for t in pump_tasks + watch_tasks + ops_tasks:
            t.cancel()
        _hb_pool.shutdown(wait=False, cancel_futures=True)

if __name__ == '__main__':
    asyncio.run(main())
