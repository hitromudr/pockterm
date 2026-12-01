// Run with: node --test test/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  readPeers, multi, others, qualify, splitName, localName, hostLabel, baseOf, apiURL, socketURL,
  isCross, requestInit, mergeLists, byHost, SEP,
  withDeadline, guardHandshake, handshakeWait, PEER_CALL_WAIT, HANDSHAKE_WAIT, HANDSHAKE_MAX,
} from '../web/js/hosts.js';
import { projectOf, groupSessions } from '../web/js/groups.js';

const two = readPeers({
  self: 'rpi5',
  hosts: [
    { name: 'rpi5', url: 'https://cc.example', direct: 'https://lan.example:8135' },
    { name: 'ser8', url: 'https://cc.example:8446/', direct: 'https://lan8.example:8135' },
  ],
});
const page = { host: 'cc.example', origin: 'https://cc.example', protocol: 'https:' };

test('peers are read as listed, and anything else is one host', () => {
  assert.deepEqual(two, {
    self: 'rpi5',
    hosts: [
      { name: 'rpi5', url: 'https://cc.example', direct: 'https://lan.example:8135' },
      { name: 'ser8', url: 'https://cc.example:8446', direct: 'https://lan8.example:8135' },
    ],
  });
  assert.equal(multi(two), true);
  assert.deepEqual(others(two), ['ser8']);
  const one = { self: '', hosts: [] };
  // An older server answers /api/peers with the page itself; no answer at all.
  for (const a of [null, undefined, 'html', {}, { hosts: 'x' }, { self: 'x', hosts: [] },
    { self: 'gone', hosts: [{ name: 'ser8', url: 'https://x' }] }]) {
    assert.deepEqual(readPeers(a), one, JSON.stringify(a));
  }
  // A server with no peers lists itself alone: still one host.
  const alone = readPeers({ self: 'rpi5', hosts: [{ name: 'rpi5' }] });
  assert.deepEqual(alone, { self: 'rpi5', hosts: [{ name: 'rpi5', url: '', direct: '' }] });
  assert.equal(multi(alone), false);
  assert.deepEqual(others(alone), []);
  // A name with the separator, or twice, is dropped rather than half-read.
  assert.deepEqual(readPeers({ self: 'a', hosts: [{ name: 'a' }, { name: 'b@c' }, { name: 'a', url: 'https://x' }] }).hosts,
    [{ name: 'a', url: '', direct: '' }]);
});

test('names: bare here, name@host there, and only a known host is split off', () => {
  assert.equal(SEP, '@');
  assert.equal(qualify('claude-1', ''), 'claude-1');
  assert.equal(qualify('claude-1', 'ser8'), 'claude-1@ser8');
  assert.deepEqual(splitName('claude-1@ser8', two), { name: 'claude-1', host: 'ser8' });
  assert.deepEqual(splitName('claude-1', two), { name: 'claude-1', host: '' });
  // This host's own name, an unknown one, or one host only: part of the name.
  assert.deepEqual(splitName('x@rpi5', two), { name: 'x@rpi5', host: '' });
  assert.deepEqual(splitName('x@nowhere', two), { name: 'x@nowhere', host: '' });
  assert.deepEqual(splitName('x@ser8', readPeers(null)), { name: 'x@ser8', host: '' });
  assert.deepEqual(splitName('@ser8', two), { name: '@ser8', host: '' });
  assert.deepEqual(splitName('a@b@ser8', two), { name: 'a@b', host: 'ser8' });
  assert.equal(hostLabel('', two), 'rpi5');
  assert.equal(hostLabel('ser8', two), 'ser8');
});

test('addresses: this host relative, another by its URL, an unknown one nowhere', () => {
  assert.equal(baseOf('', two), '');
  assert.equal(baseOf('ser8', two), 'https://cc.example:8446');
  assert.equal(baseOf('nowhere', two), null);
  assert.equal(baseOf('rpi5', readPeers({ self: 'ser8', hosts: [{ name: 'ser8' }, { name: 'rpi5' }] })), null);
  assert.equal(apiURL('', '/api/sessions', ''), '/api/sessions');
  assert.equal(apiURL('', '/api/sessions', 'token=t'), '/api/sessions?token=t');
  assert.equal(apiURL('https://cc.example:8446', '/api/sessions/new', 'token=t'), 'https://cc.example:8446/api/sessions/new?token=t');
  assert.equal(apiURL('https://cc.example/@ser8', '/api/dirs', ''), 'https://cc.example/@ser8/api/dirs');
  assert.equal(socketURL('', page, 'session=a'), 'wss://cc.example/ws?session=a');
  assert.equal(socketURL('', { host: 'localhost:8130', protocol: 'http:' }, 'session=a'), 'ws://localhost:8130/ws?session=a');
  assert.equal(socketURL('https://cc.example:8446', page, 'session=a'), 'wss://cc.example:8446/ws?session=a');
  assert.equal(socketURL('https://cc.example/@ser8', page, 'session=a'), 'wss://cc.example/@ser8/ws?session=a');
  assert.equal(socketURL('http://10.0.0.2:8130', page, 'session=a'), 'ws://10.0.0.2:8130/ws?session=a');
});

test('another origin is credentialed and kept simple; the same origin is left alone', () => {
  assert.equal(isCross('', page), false);
  assert.equal(isCross('https://cc.example/@ser8', page), false);
  assert.equal(isCross('https://cc.example:8446', page), true);
  assert.equal(isCross('https://other.example', page), true);

  const post = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"name":"a"}' };
  assert.equal(requestInit(post, false), post);
  assert.deepEqual(requestInit(undefined, false), {});
  assert.deepEqual(requestInit(post, true), {
    method: 'POST', body: '{"name":"a"}', mode: 'cors', credentials: 'include',
    headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
  });
  // The caller's object is not changed under it.
  assert.deepEqual(post.headers, { 'Content-Type': 'application/json' });
  assert.deepEqual(requestInit(undefined, true), { mode: 'cors', credentials: 'include' });
  assert.deepEqual(requestInit({ headers: { 'X-Thing': '1' } }, true), { mode: 'cors', credentials: 'include' });
});

test('one list out of every host, in the listed order, the silent ones grey', () => {
  const ser8First = readPeers({ self: 'rpi5', hosts: [{ name: 'ser8', url: 'https://s' }, { name: 'rpi5' }] });
  const answers = new Map([
    ['', { sessions: [{ name: 'claude-1', dir: 'work' }] }],
    ['ser8', { sessions: [{ name: 'claude-1', dir: 'Vita' }, { name: 'sh', dir: '' }] }],
  ]);
  assert.deepEqual(mergeLists(ser8First, answers), {
    sessions: [
      { name: 'claude-1@ser8', dir: 'Vita', host: 'ser8' },
      { name: 'sh@ser8', dir: '', host: 'ser8' },
      { name: 'claude-1', dir: 'work' },
    ],
    down: [],
    error: '',
  });
  // ser8 off: this host's sessions alone, and ser8 said to be off.
  assert.deepEqual(mergeLists(two, new Map([['', { sessions: [{ name: 'a' }] }], ['ser8', { error: 'no connection' }]])), {
    sessions: [{ name: 'a' }], down: [{ host: 'ser8', why: 'no connection' }], error: '',
  });
  // This host off and ser8 up: ser8's sessions, and this host grey.
  assert.deepEqual(mergeLists(two, new Map([['', { error: 'server said 502' }], ['ser8', { sessions: [{ name: 'b' }] }]])), {
    sessions: [{ name: 'b@ser8', host: 'ser8' }], down: [{ host: '', why: 'server said 502' }], error: '',
  });
  // Nobody: this host's own message, which is the one-host page's.
  assert.deepEqual(mergeLists(two, new Map([['', { error: 'unauthorized' }], ['ser8', { error: 'x' }]])), {
    sessions: [], down: [{ host: '', why: 'unauthorized' }, { host: 'ser8', why: 'x' }], error: 'unauthorized',
  });
  // One host: exactly what that host answered, untouched.
  const mine = [{ name: 'a', dir: 'x' }];
  const one = mergeLists(readPeers(null), new Map([['', { sessions: mine }]]));
  assert.deepEqual(one, { sessions: mine, down: [], error: '' });
  assert.equal(one.sessions[0], mine[0]);
  // And an answer from a host that is not listed is not shown.
  assert.deepEqual(mergeLists(readPeers(null), new Map([['', { sessions: [] }], ['ser8', { sessions: [{ name: 'z' }] }]])).sessions, []);

  // With a cache Map: a single transient poll timeout keeps the remote host's
  // last good sessions (no tab strip flicker); a second consecutive timeout
  // marks the host down.
  const cache = new Map();
  assert.deepEqual(
    mergeLists(two, new Map([['', { sessions: [{ name: 'a' }] }], ['ser8', { sessions: [{ name: 'qa' }] }]]), cache),
    { sessions: [{ name: 'a' }, { name: 'qa@ser8', host: 'ser8' }], down: [], error: '' },
  );
  assert.deepEqual(
    mergeLists(two, new Map([['', { sessions: [{ name: 'a' }] }], ['ser8', { error: 'no connection' }]]), cache),
    { sessions: [{ name: 'a' }, { name: 'qa@ser8', host: 'ser8' }], down: [], error: '' },
  );
  assert.deepEqual(
    mergeLists(two, new Map([['', { sessions: [{ name: 'a' }] }], ['ser8', { error: 'no connection' }]]), cache),
    { sessions: [{ name: 'a' }], down: [{ host: 'ser8', why: 'no connection' }], error: '' },
  );
});

test('a strip dragged across hosts keeps global positions across hosts', () => {
  assert.deepEqual([...byHost(['a@ser8', 'b', 'c@ser8', 'd'], two)], [
    ['ser8', ['a', '', 'c', '']],
    ['', ['', 'b', '', 'd']],
  ]);
  assert.deepEqual([...byHost(['a', 'b'], readPeers(null))], [['', ['a', 'b']]]);

  // When exante on rpi5 is dragged past ser8's tabs to the end of the strip,
  // rpi5 stamps anabasis=1..2, exante=5..6 and ser8 stamps contellect=3, yarr=4;
  // mergeLists then interleaves both hosts by their global order.
  const answers = new Map([
    ['', { sessions: [
      { name: 'anabasis', dir: 'anabasis', order: 1 },
      { name: 'anabasis-t-1', dir: 'anabasis', order: 2 },
      { name: 'exante', dir: 'exante', order: 5 },
      { name: 'xnt-lr', dir: 'exante', order: 6 },
    ] }],
    ['ser8', { sessions: [
      { name: 'contellect', dir: 'contellect', order: 3 },
      { name: 'yarr', dir: 'yarr', order: 4 },
    ] }],
  ]);
  const { sessions } = mergeLists(two, answers);
  assert.deepEqual(sessions.map((s) => s.name), [
    'anabasis', 'anabasis-t-1', 'contellect@ser8', 'yarr@ser8', 'exante', 'xnt-lr',
  ]);
  assert.deepEqual(groupSessions(sessions).map((it) => it.key || it.sessions[0].name), [
    'anabasis', 'contellect', 'yarr', 'exante',
  ]);
});

test('localName strips this host suffix and keeps another host suffix', () => {
  assert.equal(localName('anabasis@rpi5', two), 'anabasis');
  assert.equal(localName('con-clean@ser8', two), 'con-clean@ser8');
  assert.equal(localName('anabasis', two), 'anabasis');
});

test('sharePush arms only peers that accept the subscription with the same VAPID key', async () => {
  const { sharePush } = await import('../web/js/hosts.js');
  const sub = { endpoint: 'https://push.example/1' };
  const sent = [];
  const res = await sharePush(sub, 'dev1', 'key-1', ['ser8', 'otherKey', 'off'], async (h, body) => {
    sent.push([h, JSON.parse(body)]);
    if (h === 'ser8') return { ok: true, json: async () => ({ key: 'key-1', devices: 2 }) };
    if (h === 'otherKey') return { ok: true, json: async () => ({ key: 'key-2', devices: 1 }) };
    return { ok: false, status: 404 };
  });
  assert.deepEqual(sent[0][1], { subscription: sub, device: 'dev1' });
  assert.deepEqual(res, { armed: ['ser8'], behind: ['otherKey', 'off'] });
});

test('a project on another host joins the same group', () => {
  // Owner, 2026-12-01: «группируем вкладки одного проекта на разных машинах».
  assert.equal(projectOf({ dir: 'pockterm/web', host: 'ser8' }), 'pockterm');
  assert.equal(projectOf({ dir: 'pockterm-wt/multi-host', host: 'ser8' }), 'pockterm');
  assert.equal(projectOf({ dir: 'pockterm/web' }), 'pockterm');
  assert.equal(projectOf({ dir: '', host: 'ser8' }), '');
  const items = groupSessions([
    { name: 'a', dir: 'pockterm' },
    { name: 'b@ser8', dir: 'pockterm', host: 'ser8' },
    { name: 'c', dir: 'pockterm/web' },
  ]);
  assert.deepEqual(items.map((it) => [it.key, it.sessions.map((s) => s.name)]),
    [['pockterm', ['a', 'b@ser8', 'c']]]);
});

// A tab opened on ser8 by ser8's button b1 was drawn with the mark of this host's
// b1 (Codex's ☀️ on a Claude session, 2026-11-04): a custom id means something on
// its own host only, so another host's custom kind carries that host along, and
// that host's buttons are listed under the same qualified ids.
test("another host's custom button is looked up on that host", async () => {
  const { kindMark, kindName } = await import('../web/js/kinds.js');
  const { qualifyKind, hostButtons } = await import('../web/js/hosts.js');
  const answers = new Map([
    ['', { sessions: [{ name: 'a', kind: 'custom:b1' }] }],
    ['ser8', { sessions: [{ name: 'c', kind: 'custom:b1' }, { name: 'd', kind: 'yolo' }, { name: 'e' }] }],
  ]);
  const { sessions } = mergeLists(two, answers);
  assert.deepEqual(sessions.map((s) => s.kind), ['custom:b1', `custom:b1${SEP}ser8`, `yolo${SEP}ser8`, undefined]);
  assert.equal(qualifyKind('custom:b1', ''), 'custom:b1');
  assert.equal(qualifyKind('shell', 'ser8'), `shell${SEP}ser8`);
  assert.equal(qualifyKind('', 'ser8'), '');
  const mine = [{ id: 'b1', label: 'Codex (yolo)' }];
  const theirs = hostButtons('ser8', [
    { id: 'b1', label: 'Claude Cont (yolo)' },
    { id: 'yolo', label: 'Claude W (yolo)', mark: '❄️' },
  ]);
  assert.deepEqual(theirs.map((b) => b.id), [`b1${SEP}ser8`, `yolo${SEP}ser8`]);
  const all = [...mine, ...theirs];
  assert.equal(kindMark(sessions[0].kind, all), '☀️');
  assert.equal(kindMark(sessions[1].kind, all), '❄️');
  assert.equal(kindName(sessions[1].kind, all), 'Claude Cont (yolo)');
  // Even when this host's `yolo` button is absent from `mine` (e.g. initial
  // /api/presets failed on wake), ser8's `yolo` session still draws ser8's `W❄️`.
  assert.equal(kindMark(sessions[2].kind, all), 'W❄️');
  assert.equal(kindName(sessions[2].kind, all), 'Claude W (yolo)');
  // Before ser8's list has come, or when ser8 keeps none: the list is one for
  // every host, so this host's b1 draws it (2026-11-30, a6 drew ⭐ for all);
  // a built-in keeps its stock mark.
  assert.equal(kindMark(sessions[1].kind, mine), '☀️');
  assert.equal(kindMark(sessions[2].kind, mine), '⚡');
});

// One list for every host: what this host saved is sent to each other host up,
// and the ones that refused or did not answer are named.
test('the buttons saved here are sent to every other host', async () => {
  const { shareButtons } = await import('../web/js/hosts.js');
  const list = [{ id: 'b7', label: 'Gemini', mark: '✴️' }];
  const sent = [];
  const failed = await shareButtons(list, ['ser8', 'micro', 'neuro'], async (h, body) => {
    sent.push([h, JSON.parse(body)]);
    if (h === 'micro') return { ok: false, status: 400 };
    if (h === 'neuro') throw new Error('offline');
    return { ok: true };
  });
  assert.deepEqual(sent.map(([h]) => h), ['ser8', 'micro', 'neuro']);
  assert.deepEqual(sent[0][1], { buttons: list });
  assert.deepEqual(failed, ['micro', 'neuro']);
  assert.deepEqual(await shareButtons(list, [], async () => { throw new Error('not called'); }), []);
});

// A clock the test drives by hand.
function clock() {
  let t = 0;
  const timers = [];
  const c = {
    setTimeout(fn, ms) { const h = { at: t + ms, fn }; timers.push(h); return h; },
    clearTimeout(h) { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); },
    advance(ms) {
      t += ms;
      for (const h of timers.filter((x) => x.at <= t)) { c.clearTimeout(h); h.fn(); }
    },
    pending: () => timers.length,
  };
  return c;
}

// 2026-11-25: s8 choked on memory for hours and the page could start nothing on
// rpi5 or a6 either. A request to the stuck host had no end of its own, and the
// hosts share one origin — so one host's silence held everyone's requests.
test('a request to another host ends by itself when that host is silent', () => {
  const c = clock();
  const { init, stop } = withDeadline({ method: 'POST', body: 'x' }, PEER_CALL_WAIT, { timers: c });
  assert.equal(init.method, 'POST');
  assert.equal(init.body, 'x');
  assert.ok(init.signal, 'a signal is attached');
  assert.equal(init.signal.aborted, false);
  c.advance(PEER_CALL_WAIT - 1);
  assert.equal(init.signal.aborted, false, 'not before its time');
  c.advance(1);
  assert.equal(init.signal.aborted, true, 'aborted once the wait is over');
  stop();
});

test('an answered request lets its deadline go', () => {
  const c = clock();
  const { init, stop } = withDeadline(undefined, 1000, { timers: c });
  stop();
  assert.equal(c.pending(), 0);
  c.advance(5000);
  assert.equal(init.signal.aborted, false);
});

test('a caller with a signal of its own keeps it', () => {
  const c = clock();
  const own = new AbortController();
  const { init, stop } = withDeadline({ signal: own.signal }, 1000, { timers: c });
  assert.equal(init.signal, own.signal);
  assert.equal(c.pending(), 0);
  stop();
});

test('the wait for another host is longer than a poll but bounded', () => {
  assert.ok(PEER_CALL_WAIT > PEER_WAIT_FLOOR);
  assert.ok(PEER_CALL_WAIT <= 30000);
  assert.ok(HANDSHAKE_WAIT > 0 && HANDSHAKE_WAIT <= 10000);
});
const PEER_WAIT_FLOOR = 2500;

// A socket stuck in the handshake holds the browser's one pending handshake per
// address, and every host behind cc.* shares that address.
test('a socket that never opens is closed after the handshake wait', () => {
  const c = clock();
  const sock = { readyState: 0, closed: 0, close() { this.closed += 1; } };
  let stuck = 0;
  guardHandshake(sock, HANDSHAKE_WAIT, { timers: c, stuck: () => { stuck += 1; } });
  c.advance(HANDSHAKE_WAIT - 1);
  assert.equal(sock.closed, 0);
  c.advance(1);
  assert.equal(sock.closed, 1);
  assert.equal(stuck, 1);
});

test('an opened or already closed socket is left alone', () => {
  for (const state of [1, 2, 3]) {
    const c = clock();
    const sock = { readyState: state, closed: 0, close() { this.closed += 1; } };
    let stuck = 0;
    guardHandshake(sock, 100, { timers: c, stuck: () => { stuck += 1; } });
    c.advance(100);
    assert.equal(sock.closed, 0, `state ${state}`);
    assert.equal(stuck, 0);
  }
});

test('a guard let go before the wait does nothing', () => {
  const c = clock();
  const sock = { readyState: 0, closed: 0, close() { this.closed += 1; } };
  const release = guardHandshake(sock, 100, { timers: c });
  release();
  c.advance(1000);
  assert.equal(sock.closed, 0);
});

// A slow network away from home is not a silent host: a handshake that needs 10s
// would be cut at 8s on every try and never get through.
test('the handshake wait grows with every stuck try, up to a bound', () => {
  assert.equal(handshakeWait(0), HANDSHAKE_WAIT);
  assert.equal(handshakeWait(1), HANDSHAKE_WAIT * 2);
  assert.ok(handshakeWait(2) > handshakeWait(1));
  assert.equal(handshakeWait(10), HANDSHAKE_MAX);
  assert.equal(handshakeWait(-1), HANDSHAKE_WAIT);
  assert.ok(HANDSHAKE_MAX <= 30000);
});
