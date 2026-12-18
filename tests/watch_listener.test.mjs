// 수호랑 채팅 전달 (deploy/linux/copy_listener.py), restored 2026-12-18 on Sung's "다시 진행해 알림 받아야하니끼".
// Forwarding only: no BingX, no copy trading, no call to the Signal Lab server.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const LISTENER=path.join(ROOT,'deploy/linux/copy_listener.py');
const PY=process.platform==='win32'?null:(()=>{const r=spawnSync('python3',['--version'],{encoding:'utf8'});return r.status===0?'python3':null})();
const py=(code,env={})=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'watch-'));
 const head=`
import importlib.util, sys, asyncio
spec = importlib.util.spec_from_file_location('copy_listener', ${JSON.stringify(LISTENER)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
`;
 const r=spawnSync(PY,['-c',head+code],{encoding:'utf8',env:{PATH:process.env.PATH,PYTHONDONTWRITEBYTECODE:'1',SIGNAL_LAB_DATA_DIR:dir,...env}});
 fs.rmSync(dir,{recursive:true,force:true});
 return r;
};

test('copy_listener.py is forwarding only: no BingX, copy trading or server calls',()=>{
 const src=fs.readFileSync(LISTENER,'utf8');
 // Code only: the docstring (which explains the history) and comments are left out.
 const code=src.slice(src.indexOf('"""',src.indexOf('"""')+3)+3).split('\n').map(l=>l.replace(/#.*$/,'')).join('\n');
 assert.doesNotMatch(code,/bingx|\/api\/copy|\/api\/pump|COPY_CHANNEL_ID|127\.0\.0\.1/i);
 assert.match(src,/https:\/\/api\.telegram\.org\/bot/);
 assert.match(src,/Restart=always/);
 assert.match(src,/watch'\)\s*#\s*Telethon adds \.session/,'session file is watch.session (copy.session* was removed with BingX)');
});

if(PY){
test('copy_listener.py compiles and imports without Telethon',()=>{
 const r=py('assert callable(mod.setup) and callable(mod.run)\n');
 assert.equal(r.status,0,r.stderr);
});

test('watch filters keep coin/position calls and chart photos, drop chatter and promo',()=>{
 const r=py(`
assert mod.matches_watch_sender('수호랑', 'suhorang', 123, ['수호랑']) is True
assert mod.matches_watch_sender('다른사람', 'other', 456, ['수호랑']) is False
assert mod.matches_watch_sender('이름없음', 'suho_kr', 789, ['@suho_kr']) is True
assert mod.matches_watch_sender('누구든', '', 1, []) is True
assert mod.is_watch_topic_match('', has_photo=True) is True
assert mod.is_watch_topic_match('비트코인 차트입니다. 58k 스윕 후 반등 기대', has_photo=True) is True
assert mod.is_watch_topic_match('롱 모두 정리') is True
assert mod.is_watch_topic_match('62.1k 돌파 못하면 다시 하방') is True
assert mod.is_watch_topic_match('일단 좀 더 지켜보겠습니다') is True
assert mod.is_watch_topic_match('네프콘 적정 구독료 의견 주세요') is False
assert mod.is_watch_topic_match('네프콘 구독 링크 공유합니다') is False
assert mod.is_watch_topic_match('네프콘 브리핑 보신 분들은 아시겠지만, 내일이 중요합니다. 단기 반등 랠리는 사실상 내일 결정납니다.') is True
assert mod.is_watch_topic_match('앤트로픽의 나스닥 100 편입 선물 옵션 동시만기 내일 밤 미국증시 변동성이 꽤나 클겁니다. 그 와중에 비트코인이 어떻게 움직이는지 봐야 합니다.') is True
assert mod.is_watch_topic_match('국장은 경쟁력이 없어서 줄였어요') is False
assert mod.is_watch_topic_match('ㅋㅋㅋㅋㅋ') is False
assert mod.is_watch_topic_match('감사합니다!') is False
assert mod.is_watch_topic_match('맛점하세요~') is False
assert mod.is_watch_topic_match('굿모닝 비트코인 90k 체크해보세요') is True
hdr, full = mod.format_watch_message({'sender': '수호랑', 'text': '주인이 있는 코인들은 <양자내성>'})
assert hdr == '' and full == '주인이 있는 코인들은 &lt;양자내성&gt;'
`);
 assert.equal(r.status,0,r.stderr||r.stdout);
});

test('settings: bot and chat fall back to the main Telegram settings; missing ones are named',()=>{
 const r=py(`
cfg = mod.load_config({'TELEGRAM_API_ID': '12', 'TELEGRAM_API_HASH': 'h', 'TELEGRAM_BOT_TOKEN': 'b', 'TELEGRAM_CHAT_ID': '9',
                       'WATCH_CHATS': '수호랑이 소통방, -100777', 'WATCH_SENDERS': '수호랑'})
assert cfg['botToken'] == 'b' and cfg['destChat'] == '9' and cfg['chats'] == ['수호랑이 소통방', '-100777'] and cfg['senders'] == ['수호랑']
assert mod.missing_settings(cfg) == []
cfg2 = mod.load_config({'WATCH_BOT_TOKEN': 'w', 'TELEGRAM_BOT_TOKEN': 'b'})
assert cfg2['botToken'] == 'w'
assert mod.missing_settings(cfg2) == ['TELEGRAM_API_ID', 'TELEGRAM_API_HASH', 'WATCH_DEST_CHAT_ID', 'WATCH_CHATS']
assert mod.missing_settings(cfg2, need_login=False) == ['WATCH_DEST_CHAT_ID']
`);
 assert.equal(r.status,0,r.stderr||r.stdout);
});

test('watcher: finds the room by title, forwards only the watched sender, and sends through the bot',()=>{
 const r=py(`
class Ent:
    def __init__(self, i, name): self.id, self.title = i, name
class Dlg:
    def __init__(self, i, name): self.entity, self.name = Ent(i, name), name
class Utils:
    @staticmethod
    def get_peer_id(e): return e.id
class Client:
    async def get_entity(self, x): raise ValueError('no such username')
    async def get_dialogs(self, limit=None): return [Dlg(-100555, '수호랑이 소통방'), Dlg(-100666, '다른 방')]
    async def download_media(self, msg, file=None): return b'JPEG'
class Sender:
    def __init__(self, first, uid): self.first_name, self.id = first, uid
class Msg:
    def __init__(self, text, photo=None): self.message, self.photo, self.id = text, photo, 1
class Ev:
    def __init__(self, chat, sender, msg): self.chat_id, self._s, self.message = chat, sender, msg
    async def get_sender(self): return self._s
sent, photos = [], []
def post(token, method, payload): sent.append((token, method, payload)); return 200
def photo(token, chat, data, caption): photos.append((token, chat, data, caption)); return 200
cfg = mod.load_config({'TELEGRAM_API_ID': '1', 'TELEGRAM_API_HASH': 'h', 'WATCH_BOT_TOKEN': 'T', 'WATCH_DEST_CHAT_ID': '42',
                       'WATCH_CHATS': '수호랑', 'WATCH_SENDERS': '수호랑'})
async def main():
    w = mod.Watcher(cfg, Client(), Utils, post=post, photo=photo)
    await w.resolve_chats(retry_sec=0)
    assert w.ids == {-100555: '수호랑이 소통방'}, w.ids
    assert await w.on_message(Ev(-100555, Sender('수호랑', 7), Msg('BTC 62k 지지 확인 후 롱'))) is True
    assert await w.on_message(Ev(-100555, Sender('다른사람', 8), Msg('BTC 롱'))) is False
    assert await w.on_message(Ev(-100666, Sender('수호랑', 7), Msg('BTC 롱'))) is False
    assert await w.on_message(Ev(-100555, Sender('수호랑', 7), Msg('맛점하세요~'))) is False
    assert await w.on_message(Ev(-100555, Sender('수호랑', 7), Msg('', photo=object()))) is True
    while not w.queue.empty():
        assert await w.send_one(w.queue.get_nowait(), retry_wait=0) is True
    assert w.forwarded == 2
asyncio.run(main())
assert sent == [('T', 'sendMessage', {'chat_id': '42', 'text': 'BTC 62k 지지 확인 후 롱', 'parse_mode': 'HTML', 'disable_web_page_preview': True})], sent
assert photos == [('T', '42', b'JPEG', '')], photos
`);
 assert.equal(r.status,0,r.stderr||r.stdout);
});

test('room lookup: a saved id works on a fresh login, titles ignore spaces, and a missing room sends one list to pick from',()=>{
 const r=py(`
class Ent:
    def __init__(self, i, title, username=None): self.id, self.title, self.username = i, title, username
class Dlg:
    def __init__(self, i, name, group=True, username=None):
        self.entity, self.name, self.is_group, self.is_channel = Ent(i, name, username), name, group, False
        self.id = -1000000000000 - i if group else i
class Utils:
    @staticmethod
    def get_peer_id(e): return -1000000000000 - e.id
dialogs = [Dlg(555, '수호랑이 소통방'), Dlg(666, '코인 잡담방'), Dlg(777, '친구', group=False), Dlg(888, '수 호 랑 공지', username='suho_notice')]
# 1) ids as the old setup may have saved them: marked -100..., bare, and @username, without any get_entity cache
assert mod.match_dialogs(str(-1000000000555), dialogs, Utils) == [(-1000000000555, '수호랑이 소통방')]
assert mod.match_dialogs('555', dialogs, Utils) == [(-1000000000555, '수호랑이 소통방')]
assert mod.match_dialogs('@suho_notice', dialogs, Utils) == [(-1000000000888, '수 호 랑 공지')]
# 2) title part, case/space-insensitive
assert [t for _, t in mod.match_dialogs('수호랑이소통방', dialogs, Utils)] == ['수호랑이 소통방']
assert [t for _, t in mod.match_dialogs('수호랑', dialogs, Utils)] == ['수호랑이 소통방', '수 호 랑 공지']
assert mod.match_dialogs('없는방', dialogs, Utils) == []
# 3) candidates: groups/channels only, closest first
c = mod.room_candidates(['수호랑방'], dialogs)
assert '친구' not in c and c[0] in ('수호랑이 소통방', '수 호 랑 공지'), c
class Client:
    def __init__(self): self.calls = 0
    async def get_entity(self, x): raise ValueError('Could not find the input entity')
    async def get_dialogs(self, limit=None):
        assert limit is None
        self.calls += 1
        return dialogs
sent = []
def post(token, method, payload): sent.append(payload['text']); return 200
async def main():
    cfg = mod.load_config({'WATCH_BOT_TOKEN': 'T', 'WATCH_DEST_CHAT_ID': '42', 'WATCH_CHATS': '-1000000000555'})
    w = mod.Watcher(cfg, Client(), Utils, post=post)
    await w.resolve_chats(retry_sec=0)
    assert w.ids == {-1000000000555: '수호랑이 소통방'}, w.ids
    assert sent == []
    cfg2 = mod.load_config({'WATCH_BOT_TOKEN': 'T', 'WATCH_DEST_CHAT_ID': '42', 'WATCH_CHATS': '없는방'})
    cl = Client()
    w2 = mod.Watcher(cfg2, cl, Utils, post=post)
    task = asyncio.create_task(w2.resolve_chats(retry_sec=0.01))
    await asyncio.sleep(0.2)
    task.cancel()
    assert cl.calls >= 2 and w2.ids == {}
    assert len(sent) == 1, sent
    assert '찾는 이름: 없는방' in sent[0] and '수호랑이 소통방' in sent[0] and '친구' not in sent[0] and '--room' in sent[0], sent[0]
    sent.clear()
    w3 = mod.Watcher(cfg2, Client(), Utils, post=post)
    t3 = asyncio.create_task(w3.resolve_chats(retry_sec=0.01, notify=False))
    await asyncio.sleep(0.05)
    t3.cancel()
    assert sent == []
asyncio.run(main())
`);
 assert.equal(r.status,0,r.stderr||r.stdout);
});

test('room lookup: a stale group number falls back to the room name, and an unreadable list is said plainly with the account',()=>{
 const r=py(`
class Ent:
    def __init__(self, i, title): self.id, self.title, self.username = i, title, None
class Dlg:
    def __init__(self, i, name): self.entity, self.name, self.is_group, self.is_channel, self.id = Ent(i, name), name, True, False, -1000000000000 - i
class Utils:
    @staticmethod
    def get_peer_id(e): return -1000000000000 - e.id
class Me:
    first_name, last_name, username, phone = '성', None, 'sung', '821012345678'
class Client:
    def __init__(self, fail=False): self.fail = fail
    async def get_entity(self, x): raise ValueError('Could not find the input entity')
    async def get_me(self): return Me()
    async def get_dialogs(self, limit=None, folder=None):
        if self.fail: raise ConnectionError('boom')
        return [Dlg(555, '수호랑이 소통방'), Dlg(666, '코인 잡담방')]
sent = []
def post(token, method, payload): sent.append(payload['text']); return 200
async def main():
    cfg = mod.load_config({'WATCH_BOT_TOKEN': 'T', 'WATCH_DEST_CHAT_ID': '42', 'WATCH_CHATS': '-5141470885'})
    w = mod.Watcher(cfg, Client(), Utils, post=post)
    await w.resolve_chats(retry_sec=0)
    assert w.ids == {-1000000000555: '수호랑이 소통방'}, w.ids
    assert sent == []
    w2 = mod.Watcher(cfg, Client(fail=True), Utils, post=post)
    t = asyncio.create_task(w2.resolve_chats(retry_sec=0.01))
    await asyncio.sleep(0.2)
    t.cancel()
    assert len(sent) == 1, sent
    assert '대화 목록을 읽지 못했습니다' in sent[0] and 'ConnectionError' in sent[0], sent[0]
    assert '로그인 계정: 성 @sung · 번호 끝 5678' in sent[0] and '821012345678' not in sent[0], sent[0]
    assert '단체방·채널이 없습니다' not in sent[0]
asyncio.run(main())
`);
 assert.equal(r.status,0,r.stderr||r.stdout);
});

test('a bot session is recognised (a bot cannot read the user\'s rooms) and the warning names the setup command',()=>{
 const r=py(`
class Me:
    def __init__(self, bot): self.bot = bot
class C:
    def __init__(self, bot): self.b = bot
    async def get_me(self): return Me(self.b)
class Broken:
    async def get_me(self): raise ConnectionError()
assert asyncio.run(mod.session_is_bot(C(True))) is True
assert asyncio.run(mod.session_is_bot(C(False))) is False
assert asyncio.run(mod.session_is_bot(Broken())) is False
assert '봇으로 로그인' in mod.BOT_SESSION_TEXT and '--setup' in mod.BOT_SESSION_TEXT
`);
 assert.equal(r.status,0,r.stderr||r.stdout);
});

test('login: Enter with no code when Telegram has no resend left keeps the first code instead of crashing',()=>{
 const r=py(`
import types as T
errs = T.SimpleNamespace(**{n: type(n, (Exception,), {}) for n in ['PhoneNumberInvalidError', 'FloodWaitError', 'SessionPasswordNeededError',
    'PasswordHashInvalidError', 'PhoneCodeInvalidError', 'PhoneCodeEmptyError', 'PhoneCodeExpiredError']})
SendCodeUnavailableError = type('SendCodeUnavailableError', (Exception,), {})
sys.modules['telethon'] = T.SimpleNamespace(errors=errs)
class SentCodeTypeApp: pass
class Sent:
    type = SentCodeTypeApp()
log = []
class Client:
    async def connect(self): pass
    async def is_user_authorized(self): return False
    async def send_code_request(self, phone):
        log.append('send')
        if len(log) > 1: raise SendCodeUnavailableError()
        return Sent()
    async def sign_in(self, phone=None, code=None, password=None):
        log.append(('sign', code))
answers = iter(['010-0000-0000', '', 'r', '', '12345'])
asyncio.run(mod.interactive_login(Client(), ask=lambda p: next(answers), ask_secret=lambda p: ''))
assert log == ['send', 'send', ('sign', '12345')], log
`);
 assert.equal(r.status,0,r.stderr||r.stdout);
 assert.match(r.stdout,/이미 받은 가장 최근 코드를 넣어 주세요/);
 assert.match(r.stdout,/텔레그램 로그인 완료/);
});

test('a failed send is retried, and a dead bot never crashes the worker',()=>{
 const r=py(`
calls = []
def post(token, method, payload):
    calls.append(1)
    if len(calls) < 2: raise OSError('network')
    return 200
cfg = mod.load_config({'WATCH_BOT_TOKEN': 'T', 'WATCH_DEST_CHAT_ID': '42'})
async def main():
    w = mod.Watcher(cfg, None, None, post=post)
    assert await w.send_one({'text': '롱 진입', 'photoBytes': None}, retry_wait=0) is True
    def dead(*a): raise OSError('down')
    w2 = mod.Watcher(cfg, None, None, post=dead)
    assert await w2.send_one({'text': '롱 진입', 'photoBytes': None}, retry_wait=0) is False
asyncio.run(main())
assert len(calls) == 2
`);
 assert.equal(r.status,0,r.stderr||r.stdout);
});

test('without settings the service idles instead of crash-looping',()=>{
 const r=py(`
slept = []
async def fake_sleep(s): slept.append(s)
asyncio.sleep = fake_sleep
mod.ENV_FILE = '/nonexistent/.env'
asyncio.run(mod.run())
assert slept == [3600], slept
`);
 assert.equal(r.status,0,r.stderr||r.stdout);
 assert.match(r.stdout,/설정이 비어 있어 쉽니다/);
 assert.doesNotMatch(r.stdout,/TOKEN=|hash=/i);
});

test('setup keeps every other .env line and changes only the asked one',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'watch-env-'));
 const envPath=path.join(dir,'.env');
 fs.writeFileSync(envPath,'SCALP_GATE_MODE=LIVE\n# WATCH_CHATS=old\nWATCH_CHATS=a\nTELEGRAM_CHAT_ID=1\n');
 const r=py(`
mod.set_env_line(${JSON.stringify(envPath)}, 'WATCH_CHATS', '수호랑')
mod.set_env_line(${JSON.stringify(envPath)}, 'WATCH_SENDERS', '수호랑')
`);
 assert.equal(r.status,0,r.stderr);
 assert.equal(fs.readFileSync(envPath,'utf8'),'SCALP_GATE_MODE=LIVE\n# WATCH_CHATS=old\nWATCH_CHATS=수호랑\nTELEGRAM_CHAT_ID=1\nWATCH_SENDERS=수호랑\n');
 assert.equal(fs.statSync(envPath).mode&0o777,0o600);
 fs.rmSync(dir,{recursive:true,force:true});
});
}

if(PY){
test('login: Korean numbers typed without +82 work, and the code\'s place is named',()=>{
 const r=py(`
assert mod.normalize_phone('010-1234-5678') == '+821012345678'
assert mod.normalize_phone('01012345678') == '+821012345678'
assert mod.normalize_phone('+82 10 1234 5678') == '+821012345678'
assert mod.normalize_phone('821012345678') == '+821012345678'
assert mod.normalize_phone('0082 10 1234 5678') == '+821012345678'
assert mod.normalize_phone('') == ''
class SentCodeTypeApp: pass
class SentCodeTypeSetUpEmailRequired: pass
class Sent:
    def __init__(self, t): self.type = t
assert '"Telegram" 대화방' in mod.code_place(Sent(SentCodeTypeApp()))
assert mod.code_place(Sent(SentCodeTypeSetUpEmailRequired())) is None
`);
 assert.equal(r.status,0,r.stderr||r.stdout);
});

test('login: wrong number asks again, Enter resends, 2-step password, never echoes secrets',()=>{
 const r=py(`
import types as T
errs = T.SimpleNamespace(**{n: type(n, (Exception,), {}) for n in ['PhoneNumberInvalidError', 'FloodWaitError', 'SessionPasswordNeededError',
    'PasswordHashInvalidError', 'PhoneCodeInvalidError', 'PhoneCodeEmptyError', 'PhoneCodeExpiredError']})
sys.modules['telethon'] = T.SimpleNamespace(errors=errs)
class SentCodeTypeApp: pass
class Sent:
    type = SentCodeTypeApp()
log = []
class Client:
    async def connect(self): pass
    async def is_user_authorized(self): return False
    async def send_code_request(self, phone):
        log.append(('send', phone))
        if phone == '+8299': raise errs.PhoneNumberInvalidError()
        return Sent()
    async def sign_in(self, phone=None, code=None, password=None):
        log.append(('sign', 'code' if code else 'pw'))
        if code == '11111': raise errs.PhoneCodeInvalidError()
        if code: raise errs.SessionPasswordNeededError()
answers = iter(['123456789:AAHbotTokenXYZ', '099', '010-1234-5678', '', 'r', '11111', '22 222'])
asyncio.run(mod.interactive_login(Client(), ask=lambda p: next(answers), ask_secret=lambda p: 'pw-secret'))
assert log == [('send', '+8299'), ('send', '+821012345678'), ('send', '+821012345678'), ('sign', 'code'), ('sign', 'code'), ('sign', 'pw')], log
`);
 assert.equal(r.status,0,r.stderr||r.stdout);
 assert.match(r.stdout,/번호 형식이 맞지 않습니다/);
 assert.match(r.stdout,/"Telegram" 대화방/);
 assert.match(r.stdout,/코드가 맞지 않습니다/);
 assert.match(r.stdout,/텔레그램 로그인 완료/);
 assert.match(r.stdout,/봇 토큰으로는 방을 읽을 수 없습니다/);
 assert.doesNotMatch(r.stdout,/AAHbotTokenXYZ/);
 assert.doesNotMatch(r.stdout,/pw-secret|22222/);
});

test('login: QR code login is offered by default, recreates on timeout, handles 2FA, and option 2 falls back to phone',()=>{
 const r=py(`
import types as T
errs = T.SimpleNamespace(**{n: type(n, (Exception,), {}) for n in ['PhoneNumberInvalidError', 'FloodWaitError', 'SessionPasswordNeededError',
    'PasswordHashInvalidError', 'PhoneCodeInvalidError', 'PhoneCodeEmptyError', 'PhoneCodeExpiredError']})
sys.modules['telethon'] = T.SimpleNamespace(errors=errs)
log = []
class QR:
    def __init__(self):
        self.url = 'tg://login?token=first'
        self.n = 0
    async def wait(self, timeout=None):
        self.n += 1
        log.append(('wait', self.url))
        if self.n == 1:
            raise asyncio.TimeoutError()
        raise errs.SessionPasswordNeededError()
    async def recreate(self):
        self.url = 'tg://login?token=second'
        log.append('recreate')
class Client:
    async def connect(self): pass
    async def is_user_authorized(self): return False
    async def qr_login(self):
        log.append('qr_login')
        return QR()
    async def sign_in(self, phone=None, code=None, password=None):
        log.append(('sign', 'pw' if password else 'code'))
        if password == 'bad':
            raise errs.PasswordHashInvalidError()
answers = iter([''])
secrets = iter(['bad', 'good-secret'])
asyncio.run(mod.interactive_login(Client(), ask=lambda p: next(answers), ask_secret=lambda p: next(secrets), render=lambda u: '[QR:' + u + ']'))
assert log == ['qr_login', ('wait', 'tg://login?token=first'), 'recreate', ('wait', 'tg://login?token=second'), ('sign', 'pw'), ('sign', 'pw')], log
`);
 assert.equal(r.status,0,r.stderr||r.stdout);
 assert.match(r.stdout,/QR 코드 스캔/);
 assert.match(r.stdout,/\[QR:tg:\/\/login\?token=first\]/);
 assert.match(r.stdout,/\[QR:tg:\/\/login\?token=second\]/);
 assert.match(r.stdout,/QR 코드가 만료되어 새로 만듭니다/);
 assert.match(r.stdout,/비밀번호가 맞지 않습니다/);
 assert.match(r.stdout,/텔레그램 로그인 완료/);
 assert.doesNotMatch(r.stdout,/good-secret/);
});

test('watcher: edited messages are resent with [수정됨] only when the text actually changed',()=>{
 const r=py(`
class Ent:
    def __init__(self, i, name): self.id, self.title = i, name
class Dlg:
    def __init__(self, i, name): self.entity, self.name = Ent(i, name), name
class Utils:
    @staticmethod
    def get_peer_id(e): return e.id
class Client:
    async def get_entity(self, x): raise ValueError('no')
    async def get_dialogs(self, limit=None): return [Dlg(-100555, '수호랑이 소통방')]
class Sender:
    def __init__(self, first, uid): self.first_name, self.id = first, uid
class Msg:
    def __init__(self, text, mid=1): self.message, self.photo, self.id = text, None, mid
class Ev:
    def __init__(self, chat, sender, msg): self.chat_id, self._s, self.message = chat, sender, msg
    async def get_sender(self): return self._s
sent = []
def post(token, method, payload): sent.append(payload['text']); return 200
cfg = mod.load_config({'WATCH_BOT_TOKEN': 'T', 'WATCH_DEST_CHAT_ID': '42', 'WATCH_CHATS': '수호랑', 'WATCH_SENDERS': '수호랑'})
async def main():
    w = mod.Watcher(cfg, Client(), Utils, post=post)
    await w.resolve_chats(retry_sec=0)
    assert await w.on_message(Ev(-100555, Sender('수호랑', 7), Msg('BTC 46k 지지', mid=10))) is True
    # Reaction/preview edit with identical text -> ignored
    assert await w.on_edited(Ev(-100555, Sender('수호랑', 7), Msg('BTC 46k 지지', mid=10))) is False
    # Actual text edit -> resent with [수정됨]
    assert await w.on_edited(Ev(-100555, Sender('수호랑', 7), Msg('BTC 46.3k 지지', mid=10))) is True
    # Edit of an earlier message not yet in seen_texts -> resent with [수정됨]
    assert await w.on_edited(Ev(-100555, Sender('수호랑', 7), Msg('ETH 1475 돌파', mid=9))) is True
    while not w.queue.empty():
        await w.send_one(w.queue.get_nowait(), retry_wait=0)
asyncio.run(main())
assert sent == ['BTC 46k 지지', '[수정됨]\\nBTC 46.3k 지지', '[수정됨]\\nETH 1475 돌파'], sent
`);
 assert.equal(r.status,0,r.stderr||r.stdout);
});
}
