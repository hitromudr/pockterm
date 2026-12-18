// Browser tests against a real pockterm. Run with: make test-ui
//
// Every case here is a bug that was found on the phone instead of in CI.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, existsSync } from 'node:fs';
import { startStand, FAKE_IME } from './stand.mjs';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A one-pixel PNG, base64 — the smallest thing the server will accept.
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('sessions screen', () => {
  let stand;
  before(async () => { stand = await startStand({ sessions: Array.from({ length: 12 }, (_, i) => `s${i + 1}`) }); });
  after(async () => { await stand.stop(); });

  test('the last session is reachable on a phone screen', async () => {
    await stand.open();
    const { page } = stand;
    const count = await page.locator('#session-list li').count();
    assert.equal(count, 12);

    const last = page.locator('#session-list li').last();
    await last.scrollIntoViewIfNeeded();
    const box = await last.boundingBox();
    const viewport = page.viewportSize();
    // The bug: the list ran under the gesture bar, so the last row could not
    // be scrolled into view at all.
    assert.ok(box, 'the last session has no box at all');
    assert.ok(
      box.y + box.height <= viewport.height + 1,
      `last session ends at ${box.y + box.height}, viewport is ${viewport.height}`,
    );
    // The row holds two buttons now — the session and its rename handle.
    await last.locator('button.session').click({ trial: true });
    await last.locator('button.rename').click({ trial: true });
  });

  test('the browser draws its own scrollbars for a dark page', async () => {
    // Reported from the laptop as a white scrollbar down a black drawer, with
    // another under the tab strip: the page has one theme, but nothing had told
    // the browser, so what it draws by itself it drew for a light page. The fix
    // is one declaration on the root that inherits — so this walks every scroll
    // container there is rather than naming the two that were reported.
    await stand.open();
    const { page } = stand;
    const seen = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement).colorScheme;
      const containers = [];
      for (const el of document.querySelectorAll('*')) {
        const s = getComputedStyle(el);
        if (!/auto|scroll/.test(`${s.overflowX} ${s.overflowY}`)) continue;
        containers.push({
          who: el.id ? `#${el.id}` : `${el.tagName.toLowerCase()}.${el.getAttribute('class')}`,
          color: s.scrollbarColor,
          width: s.scrollbarWidth,
        });
      }
      return { root, containers };
    });
    assert.equal(seen.root, 'dark', 'the browser was not told the page is dark');
    // The drawer's list, the tab strip and the settings at the least.
    assert.ok(seen.containers.length >= 3, `only ${seen.containers.length} scroll containers found`);
    for (const c of seen.containers) {
      assert.notEqual(c.color, 'auto', `${c.who} is drawn with the browser's own scrollbar`);
      assert.notEqual(c.width, 'auto', `${c.who} is drawn with the browser's own scrollbar`);
    }
  });

  test('the strip scrolls to the tab that was switched to', async () => {
    // Which tab is current is said by a frame around it, and a frame off screen
    // says nothing: the strip is wider than a phone and nothing scrolled it.
    // Reported after following a notification, which is the switch nobody's finger
    // was on the strip for — a tap on the notice attaches to its session and the
    // row stayed where it had been left.
    await stand.open();
    // tmux orders by name, so `s9` is the last tab of the twelve and `s1` the
    // first — the two ends of a row about three screens wide.
    await stand.attach('s9');
    const { page } = stand;
    await page.waitForFunction(
      () => document.querySelectorAll('#tabs button[data-session]').length === 12, null, { timeout: 8000 });
    assert.ok(await page.evaluate(() => {
      const s = document.getElementById('tabs');
      return s.scrollWidth > s.clientWidth + 20;
    }), 'the strip fits on the screen, so it cannot say anything about scrolling');

    // Where the frame is, and whether all of it is on the strip. The scroll is
    // animated, so this is waited on rather than read once — a measurement taken
    // mid-glide is a tab still on its way in.
    const where = () => page.evaluate(() => {
      const strip = document.getElementById('tabs');
      const btn = strip.querySelector('button.active');
      if (!btn) return null;
      const box = strip.getBoundingClientRect();
      const r = btn.getBoundingClientRect();
      return { name: btn.dataset.session, in: r.left >= box.left - 1 && r.right <= box.right + 1, scroll: strip.scrollLeft };
    });
    const waitInView = async (name) => {
      await page.waitForFunction((want) => {
        const strip = document.getElementById('tabs');
        const btn = strip.querySelector('button.active');
        if (!btn || btn.dataset.session !== want) return false;
        const box = strip.getBoundingClientRect();
        const r = btn.getBoundingClientRect();
        return r.left >= box.left - 1 && r.right <= box.right + 1;
      }, name, { timeout: 5000 });
      return where();
    };

    // A tab at the far end of the row is what the old code left off screen.
    const far = await waitInView('s9');
    assert.ok(far.scroll > 20, `the strip never moved (scrollLeft ${far.scroll})`);

    // And back to the other end, from the drawer — which covers the strip, so this
    // is the same blind switch a notification makes.
    await stand.attach('s1');
    const back = await waitInView('s1');
    assert.ok(back.scroll < 20, `the strip stayed at the far end (scrollLeft ${back.scroll})`);
  });
});

describe('the size a client attaches at', () => {
  let stand;
  before(async () => { stand = await startStand({ sessions: ['demo'] }); });
  after(async () => { await stand.stop(); });

  test('the window is never resized to a default nobody asked for', async () => {
    // Sessions here are grouped — one window, several clients — and tmux gives the
    // shared window the newest client's size. A client attached at 80x24 while it
    // waits to be told better therefore redraws the pane at 80 columns under every
    // other client on that session: the laptop, and this phone's other tabs. What
    // it looked like was halves of two lines in one row and a cursor in the wrong
    // place, and it cleared itself as soon as the page's resize arrived — which is
    // exactly why measuring after an ordinary attach proves nothing. So the resize
    // message is dropped on the way out, leaving only what the attach itself asked
    // for: the size in the socket's own address.
    await stand.open();
    const { page } = stand;
    await page.evaluate(() => {
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        if (typeof data === 'string' && data.includes('"resize"')) return;
        return send.call(this, data);
      };
    });

    await stand.attach('demo');
    // The page publishes its own size on #term (see fitNow), which is also what
    // makes a screenshot of a broken redraw answerable.
    await page.waitForFunction(() => document.getElementById('term').dataset.size);
    const cols = Number((await page.getAttribute('#term', 'data-size')).split('x')[0]);
    const width = () => Number(stand.tmux(['display-message', '-p', '-t', 'demo', '#{window_width}']).trim());
    assert.equal(width(), cols,
      `tmux drew ${width()} columns for a page showing ${cols} — the attach used a size of its own`);

    // And it holds across a switch, which is what made this recur: every tab is a
    // new client, so every switch was another chance to resize the window under
    // whoever else was looking.
    await stand.attach('demo');
    assert.equal(width(), cols, 'a second attach moved the window');
  });
});

describe('a socket that has stopped delivering', () => {
  let stand;
  before(async () => { stand = await startStand({ sessions: ['demo'] }); });
  after(async () => { await stand.stop(); });

  test('the page notices and reconnects instead of sitting frozen', async () => {
    // Reported from the phone as the screen freezing: a message typed on it had
    // plainly been sent — the laptop showed the agent answering it — while the
    // phone stayed on the same frame and caught up about a minute later. That
    // minute is TCP giving up on a connection the phone handed between Wi-Fi and
    // cellular; `readyState` stays OPEN and sends look like they succeed.
    //
    // A black hole has to be both ways, and getting that wrong is how an earlier
    // version of this test proved nothing: it swallowed only the page's own sends,
    // the stand's far end kept talking, and the watchdog was right to stay quiet.
    // So the socket is born mute and deaf — sends go nowhere and the page's
    // onmessage is never wired to anything.
    const { page } = stand;
    await stand.open();
    await page.evaluate(() => {
      const proto = WebSocket.prototype;
      const send = proto.send;
      const onmessage = Object.getOwnPropertyDescriptor(proto, 'onmessage');
      proto.send = function () { window.__muted = (window.__muted || 0) + 1; };
      Object.defineProperty(proto, 'onmessage', {
        configurable: true,
        get: onmessage.get,
        set(fn) { onmessage.set.call(this, () => {}); },
      });
      window.__restore = () => {
        proto.send = send;
        Object.defineProperty(proto, 'onmessage', onmessage);
      };
    });
    await stand.attach('demo');

    // The journal is the signal, not the status bar: a socket born deaf still fires
    // onopen, so the bar hides again on a reconnect that cannot hear either. What
    // says the watchdog fired is the page's own line — and it is what turns "иногда
    // зависает" into a fact with a count.
    //
    // PING_AFTER + PONG_WAIT is 15s and the watchdog ticks every 2.5s on top; the
    // wait is far longer because `node --test test/ui/` runs the files in parallel
    // and a browser timer on a loaded four-core box is late by seconds.
    for (let i = 0; i < 120 && !/socket-stalled/.test(stand.serverLog()); i++) {
      await page.waitForTimeout(500);
    }
    assert.match(stand.serverLog(), /socket-stalled/, 'the page never said the socket had stalled');
    assert.ok(await page.evaluate(() => window.__muted > 0), 'the page never asked anything of the socket');

    // With the hole closed the next reconnect can hear, and tmux behind it was
    // untouched — the proof being that typing arrives and comes back.
    await page.evaluate(() => window.__restore());
    await page.click('#term');
    for (let i = 0; i < 60; i++) {
      await page.keyboard.type('.');
      if (await page.evaluate(() => (document.querySelector('.xterm-rows')?.textContent || '').includes('.'))) break;
      await page.waitForTimeout(500);
    }
    await page.keyboard.type('alive again');
    await page.waitForFunction(
      () => document.querySelector('.xterm-rows')?.textContent?.includes('alive again'),
      null, { timeout: 20000 });

    // One socket, not two. Discarding the stalled one fires its own onclose, which
    // schedules a reconnect of its own — so the first version of this left the page
    // with two sockets on the session and then four, each writing every frame into
    // the same terminal. Reported from the phone as the terminal tripling.
    const clients = await page.evaluate(async () => {
      const res = await fetch('/api/presence');
      return res.ok ? (await res.json()).clients : -1;
    });
    assert.equal(clients, 1, 'the page left more than one socket attached');
  });

  test('a reconnect armed by a close does not open a socket beside the one in hand', async () => {
    // Reported from the phone after two deploys in an evening as everything on
    // screen being drawn twice — output lines, the agent's own prompt, tmux's
    // status bar — which reads as the message having been sent again.
    //
    // Nothing was sent twice. A restart drops every socket at once, onclose arms
    // a reconnect, and anything that opens a socket before that timer fires — a
    // tab tapped, the watchdog — leaves it to open a second one on top. The page
    // then writes keystrokes to the newest and reads frames from **both**, so
    // what doubles is the picture.
    //
    // The race is made rather than waited for: the page's own socket is closed
    // from here (which is what a restart looks like from in there), and the tab is
    // tapped inside the second the backoff is armed for.
    const { page } = stand;
    await page.addInitScript(() => {
      // Every socket the page opens, kept so the test can close one the way the
      // network does and count what is left open afterwards.
      window.__sockets = [];
      const Real = window.WebSocket;
      const Spy = function (...args) {
        const s = new Real(...args);
        window.__sockets.push(s);
        return s;
      };
      Spy.prototype = Real.prototype;
      for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) Spy[k] = Real[k];
      window.WebSocket = Spy;
    });
    await stand.open();
    await stand.attach('demo');
    await page.waitForFunction(() => window.__sockets?.some((s) => s.readyState === WebSocket.OPEN));

    // The drop. `retry` is 1000ms at this point (a socket that opened resets it),
    // so what follows has to happen inside that second.
    await page.evaluate(() => {
      for (const s of window.__sockets) if (s.readyState === WebSocket.OPEN) s.close();
    });
    await stand.attach('demo');

    // Long enough for the armed reconnect to have fired, and for a socket it
    // opened to have reached the server.
    await page.waitForTimeout(2500);

    const open = await page.evaluate(() => window.__sockets.filter((s) => s.readyState === WebSocket.OPEN).length);
    assert.equal(open, 1, `the page holds ${open} open sockets`);
    // And the server's own count, because a socket the page has forgotten is
    // still a client tmux is drawing for.
    const clients = await page.evaluate(async () => {
      const res = await fetch('/api/presence');
      return res.ok ? (await res.json()).clients : -1;
    });
    assert.equal(clients, 1, `the server sees ${clients} clients for one page`);

    // And it still works: one socket that carries typing is the point of having
    // exactly one.
    await page.click('#term');
    await page.keyboard.type('one socket');
    await page.waitForFunction(
      () => document.querySelector('.xterm-rows')?.textContent?.includes('one socket'),
      null, { timeout: 20000 });
  });
});

describe('the order of the tabs', () => {
  let stand;
  before(async () => { stand = await startStand({ sessions: ['alpha', 'beta', 'gamma'] }); });
  after(async () => { await stand.stop(); });

  const strip = () => stand.page.evaluate(
    () => [...document.querySelectorAll('#tabs button[data-session]')].map((b) => b.dataset.session));

  test('a held tab can be carried to another place, and stays there', async () => {
    // tmux sorts its sessions by name, which is the one order nobody chose: the
    // strip is read left to right dozens of times a day and the session you keep
    // coming back to is not the one whose name sorts first.
    //
    // The gesture is the press that already existed for asking what a tab's mark
    // means: a hold picks it up, travel then carries it, and a hold that does not
    // travel is still just the question. Driven through the browser's own touch
    // input, because a hold is a duration and synthetic events have no clock.
    await stand.open();
    await stand.attach('alpha');
    const { page } = stand;
    await page.waitForFunction(
      () => document.querySelectorAll('#tabs button[data-session]').length === 3, null, { timeout: 8000 });
    assert.deepEqual(await strip(), ['alpha', 'beta', 'gamma'], 'tmux orders by name to begin with');

    const cdp = await page.context().newCDPSession(page);
    const box = async (name) => page.locator(`#tabs button[data-session="${name}"]`).boundingBox();
    const from = await box('gamma');
    const to = await box('alpha');
    let x = Math.round(from.x + from.width / 2);
    const y = Math.round(from.y + from.height / 2);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    // The hold is 400ms (HELP_HOLD_MS); the wait is longer because a loaded box
    // fires a timer late, and a tap that was not held is a different gesture.
    await page.waitForTimeout(700);
    const target = Math.round(to.x + 4);
    // The finger leaves the strip on the way, which is what a thumb does: the row
    // is 34px tall at the very edge of the screen and a sideways travel arcs out
    // of it within a centimetre — upwards, now that the strip is at the bottom.
    // The carry reads the x and nothing else, so this must rearrange the row
    // exactly as a travel along the strip does — it did not, and that is what was
    // reported as the carrying stopping.
    let off = y;
    while (x > target) {
      x = Math.max(target, x - 20);
      off = Math.max(off - 25, y - 200);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: off }] });
      await page.waitForTimeout(30);
    }
    // And the finger covers the tab it is holding, so what is in hand is said on a
    // plate above it — the row rearranging under a thumb is otherwise unreadable.
    const plate = await page.evaluate(() => {
      const el = document.getElementById('kind-help');
      if (!el || el.hidden) return null;
      return { text: el.textContent, carrying: el.classList.contains('carrying'), bottom: el.getBoundingClientRect().bottom };
    });
    assert.ok(plate, 'nothing says which tab is being carried');
    assert.ok(plate.carrying && plate.text.includes('gamma'), `the plate says ${plate?.text}`);
    assert.ok(plate.bottom < from.y - 20, 'the plate sits under the thumb holding the tab');

    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    assert.equal(await page.evaluate(() => document.getElementById('kind-help').hidden), true,
      'the plate outlived the finger that was carrying the tab');

    await page.waitForFunction(
      () => document.querySelector('#tabs button[data-session]').dataset.session === 'gamma',
      null, { timeout: 5000 });
    assert.deepEqual(await strip(), ['gamma', 'alpha', 'beta']);

    // The carrying must not have switched session — that is what the click the
    // press ends in would do.
    assert.equal(await page.evaluate(
      () => document.querySelector('#tabs button.active')?.dataset.session), 'alpha');

    // The order is kept in tmux, on the sessions themselves, so it survives this
    // binary's restarts (CI installs one several times a working day) and a second
    // phone sees the same row.
    assert.equal(stand.tmux(['show-options', '-v', '-t', 'gamma', '@pockterm-order']).trim(), '1');
    await page.goto(stand.base);
    await page.waitForFunction(
      () => document.querySelectorAll('#tabs button[data-session]').length === 3, null, { timeout: 10000 });
    assert.deepEqual(await strip(), ['gamma', 'alpha', 'beta'], 'the order did not survive a reload');
  });

  test('a session started later lands at the end, not in the middle', async () => {
    // A placed row is somebody's arrangement; a new session has no place in it yet
    // and must not be inserted into one by its name.
    const { page } = stand;
    await stand.openDrawer();
    await page.click('#new');
    await page.click('#new-menu button[data-preset="shell"]');
    await page.waitForFunction(
      () => document.querySelectorAll('#tabs button[data-session]').length === 4, null, { timeout: 8000 });
    const names = await strip();
    assert.deepEqual(names.slice(0, 3), ['gamma', 'alpha', 'beta'], 'the new session moved the placed ones');
  });

  test('a mouse carries a tab by a plain drag, with no hold', async () => {
    // The page is opened on a laptop as well, and there the row could not be
    // rearranged at all: every listener was for touches. No hold with a mouse —
    // the hold on a phone buys the gesture back from the strip's own sideways
    // scroll, and a mouse scrolls it with a wheel instead of by pushing it.
    const { page } = stand;
    await stand.shutDrawer();
    const before = await strip();
    const last = before[before.length - 1];
    const from = await page.locator(`#tabs button[data-session="${last}"]`).boundingBox();
    const head = await page.locator(`#tabs button[data-session="${before[0]}"]`).boundingBox();
    // By the part of it that is on screen: the strip is wider than a phone, and
    // the middle of the last tab can be under ⊞ beside it (2026-10-16) — pressing
    // there put the grid up instead of carrying anything.
    const row = await page.locator('#tabs').boundingBox();
    const y = Math.round(from.y + from.height / 2);
    let x = Math.round(Math.min(from.x + from.width / 2, row.x + row.width - 12));
    await page.mouse.move(x, y);
    await page.mouse.down();
    const target = Math.round(head.x + 4);
    while (x > target) {
      x = Math.max(target, x - 20);
      await page.mouse.move(x, y);
      await page.waitForTimeout(20);
    }
    await page.mouse.up();

    await page.waitForFunction(
      (name) => document.querySelector('#tabs button[data-session]').dataset.session === name,
      last, { timeout: 5000 });
    assert.deepEqual(await strip(), [last, ...before.slice(0, -1)]);
    // The release ends in a click, and that click must not switch session.
    assert.equal(await page.evaluate(
      () => document.querySelector('#tabs button.active')?.dataset.session), 'alpha');
    assert.equal(stand.tmux(['show-options', '-v', '-t', last, '@pockterm-order']).trim(), '1',
      'the mouse-carried order did not reach tmux');
  });

  test('a session named by another tool keeps the place it is dragged to', async () => {
    // The names in this row are pockterm's own; a session started by another tool
    // is not bound by what the rename field accepts. `ana-gate-window-authority`
    // is 25 characters — one over that limit — and the host used the same limit as
    // its gate for stamping the order: the drag was answered "saved", nothing was
    // written, and the next poll put the tab back at the end of the row. Reported
    // on 2026-09-09 as the tab jumping back however often it was dragged, with the
    // journal saying it outright — the page sent 13 names, the host placed 12.
    //
    // Where it lands is not the claim here: by this point the row is five tabs wide
    // on a phone and scrolls sideways, so the tab is carried a couple of places to
    // the left and what is asserted is that it stays there.
    const { page } = stand;
    const name = 'ana-gate-window-authority';
    const stamp = () => {
      try {
        return stand.tmux(['show-options', '-v', '-t', name, '@pockterm-order']).trim();
      } catch (_) {
        return ''; // never stamped: tmux has no such option on that session
      }
    };
    stand.tmux(['new-session', '-d', '-s', name, 'cat']);
    await page.waitForFunction(
      (n) => [...document.querySelectorAll('#tabs button[data-session]')]
        .some((b) => b.dataset.session === n), name, { timeout: 8000 });
    const before = await strip();
    assert.equal(before[before.length - 1], name, 'a session started later lands at the end');

    // The row is wider than the screen by now, and the tab at the end of it is off
    // to the right: a pointer cannot be put on what is not on screen, so the strip
    // is flicked to it first — which is what a thumb does before dragging it.
    await page.evaluate((n) => {
      [...document.querySelectorAll('#tabs button[data-session]')]
        .find((b) => b.dataset.session === n)
        .scrollIntoView({ inline: 'center', block: 'nearest' });
    }, name);
    await page.waitForTimeout(200);
    const from = await page.locator(`#tabs button[data-session="${name}"]`).boundingBox();
    const y = Math.round(from.y + from.height / 2);
    let x = Math.round(from.x + from.width / 2);
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let step = 0; step < 10; step++) {
      x = Math.max(8, x - 20);
      await page.mouse.move(x, y);
      await page.waitForTimeout(20);
    }
    await page.mouse.up();

    await page.waitForFunction((n) => {
      const row = [...document.querySelectorAll('#tabs button[data-session]')].map((b) => b.dataset.session);
      return row.indexOf(n) >= 0 && row.indexOf(n) < row.length - 1;
    }, name, { timeout: 5000 });
    const moved = await strip();
    // The save is asked of tmux and not of the row: the row is what the finger
    // left behind, and the whole defect was that it did not reach tmux. Waited on
    // rather than read once — the drop returns before its own POST has landed.
    let stamped = '';
    for (let i = 0; i < 24 && !stamped; i++) {
      await page.waitForTimeout(250);
      stamped = stamp();
    }
    assert.notEqual(stamped, '', 'the order was not stamped on a session pockterm did not name');
    // And it stays there. The row is redrawn from tmux on every poll, so a stamp
    // that was never written shows up as the tab travelling back on its own — one
    // poll is 3s.
    await page.waitForTimeout(4000);
    assert.deepEqual(await strip(), moved, 'the row travelled back on its own');
  });
});

describe('the drawer says which way the host goes out', () => {
  // Asked for 2026-10-23: the RPi5 falls back from the router to a 4G dongle on
  // its own, and nothing on screen said which one the terminal is riding.
  // Every device is named here, since which one carries the stand's default
  // route depends on the machine running it.
  const devs = readFileSync('/proc/net/route', 'utf8').split('\n').slice(1)
    .map((l) => l.split(/\s+/)[0]).filter(Boolean);
  const names = [...new Set(devs)].map((d) => `${d}=выход-${d}`).join(',');
  const hasDefault = /^\S+\s+00000000\s+\S+\s+\S*[13579bdf]\s/m.test(readFileSync('/proc/net/route', 'utf8'));

  test('the way out in the title, and the header no taller for it', async () => {
    const plain = await startStand({ sessions: ['demo'] });
    const named = await startStand({ sessions: ['demo'], uplinks: names || 'eth0=выход-eth0' });
    try {
      const look = async (stand, wait) => {
        await stand.open();
        await stand.attach('demo');
        await stand.tapMenu();
        await stand.page.waitForFunction(
          () => getComputedStyle(document.getElementById('screen-sessions')).transform === 'none',
          null, { timeout: 3000 });
        if (wait) {
          await stand.page.waitForFunction(() => !document.getElementById('uplink').hidden, null, { timeout: 5000 });
        }
        return stand.page.evaluate(() => {
          const el = document.getElementById('uplink');
          return {
            shown: !el.hidden,
            text: el.querySelector('.way').textContent,
            name: !document.querySelector('#screen-sessions .bar .title .name').hidden,
            header: Math.round(document.querySelector('#screen-sessions header.bar').getBoundingClientRect().height),
          };
        });
      };
      const off = await look(plain);
      assert.equal(off.shown, false, `a host that names nothing shows a line: ${JSON.stringify(off)}`);
      assert.equal(off.name, true, 'the name went missing on a host that names nothing');

      const on = await look(named, true);
      if (hasDefault) assert.match(on.text, /^выход-\S+$/, `not the named way out: ${JSON.stringify(on)}`);
      else assert.equal(on.text, 'нет сети');
      assert.equal(on.name, false, 'the name and the way out both in a box ninety pixels wide');
      assert.equal(on.header, off.header, `the line made the header taller: ${on.header} vs ${off.header}`);
    } finally {
      await plain.stop();
      await named.stop();
    }
  });
});

describe('the session list is a drawer', () => {
  let stand;
  before(async () => { stand = await startStand({ sessions: ['demo', 'other'] }); });
  after(async () => { await stand.stop(); });

  const drawer = () => stand.page.evaluate(() => {
    const el = document.getElementById('screen-sessions');
    return {
      open: el.classList.contains('open'),
      x: Math.round(el.getBoundingClientRect().x),
      scrim: !document.getElementById('drawer-scrim').hidden,
      termHidden: document.getElementById('screen-term').hidden,
    };
  });

  test('the terminal stays where it is while the list is open', async () => {
    // It used to be a screen of its own: opening the list tore the terminal down
    // and coming back reset it. The list is what you open to see what else is
    // running, so what is running has to survive it.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    await page.click('#term');
    await page.keyboard.type('still here');
    await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent?.includes('still here'));

    await stand.tapMenu();
    // On the geometry, not the class: the drawer slides, so it is on screen a
    // fifth of a second after it is told to be.
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('screen-sessions')).transform === 'none',
      null, { timeout: 3000 },
    );
    let d = await drawer();
    assert.equal(d.open, true, `the drawer did not open: ${JSON.stringify(d)}`);
    assert.equal(d.termHidden, false, 'the terminal was taken away to show the list');
    assert.equal(d.scrim, true, 'nothing to tap outside the drawer');

    // The same button closes it, and ✕ sits where ☰ is.
    await page.click('#drawer-close');
    await page.waitForFunction(() => !document.getElementById('screen-sessions').classList.contains('open'));
    d = await drawer();
    assert.equal(d.scrim, false);
    assert.ok(await page.locator('.xterm-rows').textContent().then((t) => t.includes('still here')),
      'the terminal was reset by a trip to the list');
  });

  test('the way back is the way in, at the top of the drawer', async () => {
    // ☰ opens it and ❮ closes it, and they were the same spot until the strip went
    // to the bottom of the screen (2026-10-15); the owner kept the drawer as it
    // was. On either side: the default right drawer has ☰ at the right end of the
    // strip and ❯ at the right of its header. Same column and same box, so they still read as one button — asserted
    // rather than left to the padding: ornament glyphs carry uneven side
    // bearings, so ❮ under the bar's usual padding sat visibly off to one side.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    const box = (id) => page.evaluate((i) => {
      const r = document.getElementById(i).getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    }, id);

    const hamburger = await box('back');
    await stand.tapMenu();
    // Settled, not "within a pixel". This assertion compares rounded boxes, and
    // the drawer slides in on a transform: caught mid-animation at x = -0.6 the
    // chevron measures 9.4 and rounds to 9 against the hamburger's 10 — the test
    // failing about one run in three, with a one-pixel diff and nothing wrong.
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('screen-sessions')).transform === 'none',
      null, { timeout: 3000 });
    const chevron = await box('drawer-close');
    assert.deepEqual({ ...chevron, y: 0 }, { ...hamburger, y: 0 }, 'the way out is not the way in');
    assert.ok(chevron.y < 60, `the way out is not at the top of the drawer: ${chevron.y}`);
  });

  test('the tab strip is the bottom edge of the screen', async () => {
    // Asked for as "опустить в самый низ экрана, под пейст, копи": ☰ and the tabs
    // under the row with ✂ and 📥, where the thumb already is.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    const edges = () => page.evaluate(() => {
      const r = (sel) => document.querySelector(sel).getBoundingClientRect();
      return {
        header: r('#screen-term header.bar'),
        modebar: r('#modebar'),
        term: r('#term'),
        screen: r('#screen-term'),
      };
    });
    const e = await edges();
    assert.ok(e.header.top >= e.modebar.bottom - 0.5,
      `the strip is not under the row with Paste: ${JSON.stringify(e)}`);
    assert.ok(Math.abs(e.header.bottom - e.screen.bottom) < 0.5, 'something is under the strip');
    assert.ok(e.term.top < e.modebar.top, 'the pane is not at the top');
    // And 8px over the row and under it, twice the 4px between the keys above:
    // asked for in those words, the row having stood 14px under Paste.
    const g = await page.evaluate(() => {
      const r = (sel) => document.querySelector(sel).getBoundingClientRect();
      const keys = r('#keybar button[data-key="tab"]').bottom;
      const paste = r('#paste');
      const row = r('#back');
      return { keys: paste.top - keys, over: row.top - paste.bottom, under: r('#screen-term').bottom - row.bottom };
    });
    assert.deepEqual(g, { keys: 4, over: 8, under: 8 }, 'the strip is not spaced twice the keys');
    // Nothing runs past the screen: in 1.2.1 the strip did, and the page grew a
    // scrollbar of its own. The scrollbar itself is the desktop's — see 'the tab
    // strip on a desktop'.
    const scroll = await page.evaluate(() => document.scrollingElement.scrollHeight - innerHeight);
    assert.equal(scroll, 0, 'the page scrolls');

    // ☰ alone beside the tabs, which have the rest of the row: "только меню
    // оставь, плюс убери, сетку перенеси в меню" (2026-10-17). With ⊞ and + beside
    // them a phone showed two and a half tabs, the last one cut by ⊞. Both are
    // the drawer's now; a mouse keeps them in the strip ('the + in the strip').
    const row = await page.evaluate(() => {
      const r = (id) => document.getElementById(id).getBoundingClientRect();
      return { grid: r('grid-toggle').width, plus: r('new-term').width,
        tabs: Math.round(r('tabs').left), gap: Math.round(r('back').left - r('tabs').right) };
    });
    assert.deepEqual(row, { grid: 0, plus: 0, tabs: 10, gap: 8 }, 'the strip carries more than ☰ and the tabs');

    // With the bars hidden the strip stays, and ▴ stands over it rather than on it.
    await page.click('#hide');
    await page.waitForSelector('#show-bars:not([hidden])');
    const up = await page.evaluate(() => document.getElementById('show-bars').getBoundingClientRect().toJSON());
    const top = (await edges()).header.top;
    assert.ok(up.bottom <= top, `▴ is on the strip: ${JSON.stringify({ up, top })}`);
    await page.click('#show-bars');
    await page.waitForSelector('#keybar:not([hidden])');
  });

  test('the notification probe stands under the switch it checks', async () => {
    // "проверить должна быть под кнопкой уведомлений, потому что проверяется
    // уведомление. вкладки сверху/снизу - слева": one row, the strip setting
    // over the first two columns and the probe under #bell, edge for edge.
    await stand.open();
    await stand.attach('demo');
    await stand.openSettings();
    const r = await stand.page.evaluate(() => Object.fromEntries(['font-dec', 'bell', 'strip-pos', 'tab-groups', 'notify-test']
      .map((id) => [id, document.getElementById(id).getBoundingClientRect().toJSON()])));
    const near = (a, b) => Math.abs(a - b) < 1;
    assert.ok(near(r['notify-test'].left, r.bell.left) && near(r['notify-test'].right, r.bell.right),
      `the probe is not under the bell: ${JSON.stringify(r)}`);
    assert.ok(r['notify-test'].top > r.bell.bottom, 'the probe is not below the bell');
    assert.ok(near(r['strip-pos'].left, r['font-dec'].left) && near(r['strip-pos'].top, r['notify-test'].top),
      `the strip setting is not on the left of that row: ${JSON.stringify(r)}`);
    // "поставь ее снизу от «снизу»" (2026-10-29): the groups switch is the next
    // row's first, edge for edge under the strip's side, and as tall as it — its
    // first glyph came from a maths font and made it 5px taller than its row.
    assert.ok(near(r['tab-groups'].left, r['strip-pos'].left) && near(r['tab-groups'].right, r['strip-pos'].right)
      && r['tab-groups'].top > r['strip-pos'].bottom && r['tab-groups'].top - r['strip-pos'].bottom < 20,
    `the groups switch is not under the strip setting: ${JSON.stringify(r)}`);
    assert.ok(near(r['tab-groups'].height, r['strip-pos'].height), `the groups switch is taller: ${JSON.stringify(r)}`);
    // When "закончил" is sent (2026-10-29) is a notification lever too, so it
    // stands in their column, under the probe.
    await stand.page.waitForSelector('#notify-wait:not([hidden])');
    const nw = await stand.page.evaluate(() => document.getElementById('notify-wait').getBoundingClientRect().toJSON());
    assert.ok(near(nw.left, r['notify-test'].left) && near(nw.right, r['notify-test'].right)
      && near(nw.top, r['tab-groups'].top) && near(nw.height, r['tab-groups'].height),
    `the wait switch is not under the probe: ${JSON.stringify({ nw, r })}`);
    const clipped = await stand.page.evaluate(() => ['strip-pos', 'tab-groups', 'notify-test', 'notify-wait']
      .filter((id) => { const b = document.getElementById(id); return b.scrollWidth > b.clientWidth; }));
    assert.deepEqual(clipped, [], 'a label does not fit its button');
  });

  test('when "закончил" is sent is the host\'s switch, and the button shows its answer', async () => {
    // "частоту уведомлений надо в настройках выбирать, как было или как стало":
    // the end of every turn by default, as it always was; lit, it waits until the
    // shells and monitors a turn left have gone too. The host holds it — Telegram
    // obeys it — so the tap is taken as landed only when the host says so.
    await stand.open();
    await stand.attach('demo');
    await stand.openSettings();
    const { page } = stand;
    await page.waitForSelector('#notify-wait:not([hidden])');
    try {
      assert.equal(await page.evaluate(() => document.getElementById('notify-wait').classList.contains('on')), false,
        'the end of every turn is not the default');
      await page.click('#notify-wait');
      await page.waitForSelector('#notify-wait.on');
      for (let i = 0; i < 50 && !/notifications wait: all/.test(stand.serverLog()); i++) await page.waitForTimeout(100);
      assert.match(stand.serverLog(), /notifications wait: all/, 'the host did not take it');
      // And a page loaded afresh is told by the host, not by its own memory.
      await stand.open();
      await stand.attach('demo');
      await stand.openSettings();
      await page.waitForSelector('#notify-wait.on');
    } finally {
      if (await page.evaluate(() => document.getElementById('notify-wait').classList.contains('on'))) {
        await page.click('#notify-wait');
        await page.waitForSelector('#notify-wait:not(.on)');
      }
    }
  });

  test('the strip can stand at the top, as it did, and stays there', async () => {
    // "добавить в настройки переключатель панель снизу как сейчас или сверху как
    // была", the bottom being the default. Per device: in localStorage, which the
    // stand keeps across page loads — so it is put back whatever happens here.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    try {
      assert.match(await page.textContent('#strip-pos'), /снизу/i, 'the bottom is not the default');
      await page.evaluate(() => document.getElementById('strip-pos').click());
      assert.match(await page.textContent('#strip-pos'), /сверху/i);
      const geo = () => page.evaluate(() => {
        const r = (sel) => document.querySelector(sel).getBoundingClientRect().toJSON();
        return { header: r('#screen-term header.bar'), term: r('#term'), modebar: r('#modebar'),
          screen: r('#screen-term'), top: document.getElementById('screen-term').classList.contains('strip-top') };
      });
      let g = await geo();
      assert.ok(g.top, 'the setting did not move the strip');
      assert.ok(Math.abs(g.header.top - g.screen.top) < 0.5 && g.header.bottom <= g.term.top + 0.5,
        `the strip is not over the pane: ${JSON.stringify(g)}`);
      assert.ok(Math.abs(g.modebar.bottom - g.screen.bottom) < 0.5, 'the keys are not the bottom edge');

      // The banners start under it rather than over the tabs.
      await page.evaluate(() => { document.getElementById('toast').hidden = false; });
      const toast = await page.evaluate(() => document.getElementById('toast').getBoundingClientRect().toJSON());
      assert.ok(toast.top >= g.header.bottom - 0.5, `the toast covers the strip: ${JSON.stringify(toast)}`);
      await page.evaluate(() => { document.getElementById('toast').hidden = true; });

      // And a reload keeps it.
      await stand.open();
      await stand.attach('demo');
      g = await geo();
      assert.ok(g.top && g.header.bottom <= g.term.top + 0.5, 'a reload put the strip back at the bottom');
    } finally {
      await page.evaluate(() => { try { localStorage.removeItem('pt-strip'); } catch (_) {} });
    }
  });

  test('a tap outside closes it, and a session in it switches', async () => {
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;

    await stand.tapMenu();
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('screen-sessions')).transform === 'none',
      null, { timeout: 3000 },
    );
    // Outside the drawer, which is 86% of a 390px screen at most 360 and comes
    // out of the right edge by default.
    await page.mouse.click(10, 400);
    await page.waitForFunction(() => !document.getElementById('screen-sessions').classList.contains('open'));

    await stand.tapMenu();
    await page.click('button.session:has-text("other")');
    await page.waitForFunction(() => !document.getElementById('screen-sessions').classList.contains('open'));
    // The strip follows the switch.
    await page.waitForFunction(() => {
      const active = document.querySelector('#tabs button.active');
      return active && active.textContent === 'other';
    }, null, { timeout: 5000 });
  });

  test('a swipe towards its edge puts it away, a drag down does not', async () => {
    // The panel closes by sliding off its edge — the right one by default — so the
    // gesture that sends it there is the one the hand already expects. The list scrolls up and down
    // under the same finger, which is why a mostly-vertical drag has to be left
    // alone — a drawer that closed on a scroll would be unusable.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    const cdp = await page.context().newCDPSession(page);
    const open = () => page.waitForFunction(
      () => getComputedStyle(document.getElementById('screen-sessions')).transform === 'none',
      null, { timeout: 3000 });
    const drag = async (dx, dy) => {
      let [x, y] = [200, 420];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let i = 0; i < 8; i++) {
        x += dx / 8;
        y += dy / 8;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };

    await stand.tapMenu();
    await open();
    await drag(0, 160);
    await page.waitForTimeout(400);
    assert.equal(
      await page.evaluate(() => document.getElementById('screen-sessions').classList.contains('open')),
      true, 'scrolling the list closed the drawer');

    await drag(160, 0);
    await page.waitForFunction(
      () => !document.getElementById('screen-sessions').classList.contains('open'),
      null, { timeout: 3000 });
  });

  test('a swipe away from its edge over the terminal brings it back', async () => {
    // The mirror of the swipe that puts it away, and it has to share a finger
    // with the terminal's own gesture: ☰ is at the top edge of a phone and the
    // thumb is at the bottom, which is the whole reason for the gesture. The
    // scroll is vertical, so the drawer may only take a swipe that is
    // unmistakably sideways — a downward drag is the terminal's and stays that
    // way.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    const cdp = await page.context().newCDPSession(page);
    const drag = async (dx, dy) => {
      let [x, y] = [300, 300];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let i = 0; i < 8; i++) {
        x += dx / 8;
        y += dy / 8;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };

    await drag(0, 160);
    await page.waitForTimeout(400);
    assert.equal(
      await page.evaluate(() => document.getElementById('screen-sessions').classList.contains('open')),
      false, 'scrolling the terminal opened the drawer');
    // That drag scrolled the pane back into its history; the pane is shared, so
    // leaving it there would be the next test's problem.
    try { stand.tmux(['send-keys', '-t', 'demo', '-X', 'cancel']); } catch (_) { /* no mode */ }

    await drag(-160, 0);
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('screen-sessions')).transform === 'none',
      null, { timeout: 3000 });
    await page.click('#drawer-close');
  });

  test('the drawer comes out of the right, or of the left by setting', async () => {
    // "меняем на панели местами кнопки настроек и плюса. настройки должны будут
    // выезжать справа. по опции как панели": ☰ at the right end of the strip and
    // + at the left, the drawer out of the right edge — and the left, as it was,
    // by a per-device setting that outlives a reload.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    const cdp = await page.context().newCDPSession(page);
    const drag = async (x, dx) => {
      const y = 300;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let i = 1; i <= 8; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * i / 8, y }] });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const settled = () => page.waitForFunction(
      () => getComputedStyle(document.getElementById('screen-sessions')).transform === 'none',
      null, { timeout: 3000 });
    const closed = () => page.waitForFunction(
      () => !document.getElementById('screen-sessions').classList.contains('open'),
      null, { timeout: 3000 });
    const look = () => page.evaluate(() => {
      const r = (id) => document.getElementById(id).getBoundingClientRect();
      return { back: r('back').left, tabs: r('tabs').left, drawer: r('screen-sessions').toJSON(),
        chevron: document.getElementById('drawer-close').textContent,
        label: document.getElementById('drawer-side').textContent, vw: innerWidth };
    });
    try {
      // The default: the right.
      await drag(300, -160);
      await settled();
      let l = await look();
      assert.ok(l.back > l.tabs, `☰ is not right of the tabs: ${JSON.stringify(l)}`);
      assert.ok(Math.abs(l.drawer.right - l.vw) < 0.5 && l.drawer.left > 0,
        `the drawer is not at the right edge: ${JSON.stringify(l)}`);
      assert.equal(l.chevron, '❯');
      assert.match(l.label, /Справа/);
      // A swipe to the left over the list is not "away" for it.
      await drag(300, -160);
      await page.waitForTimeout(400);
      assert.ok(await page.evaluate(() => document.getElementById('screen-sessions').classList.contains('open')),
        'a swipe away from its edge closed the right drawer');
      await drag(200, 160);
      await closed();

      // The left, by the setting, and still the left after a reload.
      await stand.openSettings();
      await page.click('#drawer-side');
      await stand.open();
      await stand.attach('demo');
      await drag(100, 160);
      await settled();
      l = await look();
      assert.ok(l.back < l.tabs, `☰ is not left of the tabs: ${JSON.stringify(l)}`);
      assert.ok(Math.abs(l.drawer.left) < 0.5, `the drawer is not at the left edge: ${JSON.stringify(l)}`);
      assert.equal(l.chevron, '❮');
      assert.match(l.label, /Слева/);
      await drag(250, -160);
      await closed();
    } finally {
      await page.evaluate(() => { try { localStorage.removeItem('pt-drawer'); } catch (_) {} });
    }
  });

  test('closing the tab you are in steps back to the one you came from', async () => {
    // Reported as the interface sticking: closing the session you were in landed
    // on the drawer with other sessions running, and the spot where its tab had
    // been was no longer anything to tap. The page remembers the order tabs were
    // visited in and goes back one.
    await stand.open();
    const { page } = stand;
    await stand.attach('demo');
    await stand.attach('other');

    await stand.tapMenu();
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('screen-sessions')).transform === 'none',
      null, { timeout: 3000 });
    const row = page.locator('#session-list li:has-text("other")');
    await row.locator('button.close').click();
    await row.locator('button.close').click();

    await page.waitForFunction(() => {
      const active = document.querySelector('#tabs button.active');
      return active && active.textContent === 'demo';
    }, null, { timeout: 8000 });
    assert.equal(await page.evaluate(() => document.getElementById('screen-term').hidden), false,
      'the terminal was put away though a session was left to show');
  });

  test('with nothing attached the drawer is where the page starts', async () => {
    const { page } = stand;
    await page.evaluate(() => sessionStorage.removeItem('pt-session'));
    await page.goto(stand.base);
    await page.waitForFunction(() => document.getElementById('screen-sessions').classList.contains('open'));
    const d = await drawer();
    assert.equal(d.termHidden, true, 'an empty terminal is sitting under the drawer');
  });

  test('a pull down inside the settings closes them', async () => {
    // The panel opens upward from the row at the bottom of the drawer, so pulling
    // it back down is the same statement as tapping that row — and on a phone it is
    // the gesture the hand tries first. It must not take the panel's own scrolling
    // away, which is why it only counts from the top of it.
    const { page } = stand;
    await stand.open();
    await stand.attach('demo');
    await stand.openSettings();
    const cdp = await page.context().newCDPSession(page);
    const box = await page.locator('#settings').boundingBox();
    let x = Math.round(box.x + box.width / 2);
    let y = Math.round(box.y + 20);
    await page.evaluate(() => { document.getElementById('settings').scrollTop = 0; });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 0; i < 8; i++) {
      y += 12;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

    await page.waitForFunction(() => document.getElementById('settings').hidden, null, { timeout: 3000 });
    // The drawer itself stays: this closed a panel, not the list.
    assert.equal(
      await page.evaluate(() => document.getElementById('screen-sessions').classList.contains('open')),
      true, 'the pull-down took the drawer with it');
    // And it is an answer, not the collapsing a closing drawer does: the panel
    // stays closed on the next visit.
    assert.equal(await page.evaluate(() => localStorage.getItem('pt-settings-open')), '0');
  });

  test('a pull up anywhere in the drawer opens the settings', async () => {
    // The panel slides up out of the row at the bottom, so a pull up says the
    // same thing as tapping it — and it counted only from that row, which is one
    // target at the very bottom of a tall screen. The gesture is wanted from
    // wherever the thumb is, so the bound is the scroll rather than the place:
    // here the list is two sessions and has nowhere to go, which is the case that
    // reads as "anywhere".
    const { page } = stand;
    await stand.open();
    await stand.attach('demo');
    await stand.openDrawer();
    // From closed, by state: the toggle toggles.
    if (await page.evaluate(() => !document.getElementById('settings').hidden)) {
      await page.click('#settings-toggle');
    }
    await page.waitForFunction(() => document.getElementById('settings').hidden, null, { timeout: 5000 });
    const before = await page.evaluate(() => {
      const b = document.querySelector('#tabs button.active');
      return b ? b.textContent : null;
    });

    // Over the session list, nowhere near the row the panel opens from.
    const cdp = await page.context().newCDPSession(page);
    const box = await page.locator('#session-list').boundingBox();
    const x = Math.round(box.x + box.width / 2);
    let y = Math.round(box.y + 40);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 0; i < 8; i++) {
      y -= 12;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

    await page.waitForSelector('#settings:not([hidden])', { timeout: 5000 });
    // And the click the gesture ends in is not a tap: over the list it lands on a
    // session, and switching session on the way into the settings is the defect
    // this swallow exists for.
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => document.getElementById('settings').hidden), false,
      'the click at the end of the swipe closed what the swipe opened');
    assert.equal(
      await page.evaluate(() => {
        const b = document.querySelector('#tabs button.active');
        return b ? b.textContent : null;
      }),
      before, 'the pull up switched session on its way into the settings');
    // It is the owner's answer, so it is remembered as one.
    assert.equal(await page.evaluate(() => localStorage.getItem('pt-settings-open')), '1');
  });

  test('the settings panel comes back the way it was left', async () => {
    // Closing the drawer collapses it, and that used to be the same act as
    // answering "closed": whoever keeps the text size and the keyboard mode
    // within reach reopened the panel on every visit.
    const { page } = stand;
    await stand.open();
    await stand.attach('demo');
    await stand.openSettings();
    await page.click('#drawer-close');
    // On the property, not the selector: Playwright's waitForSelector waits for
    // an element to become visible, and this one never will.
    const collapsed = () => page.waitForFunction(
      () => document.getElementById('settings').hidden, null, { timeout: 5000 });
    await collapsed();

    await stand.openDrawer();
    await page.waitForSelector('#settings:not([hidden])');
    assert.equal(await page.evaluate(() => localStorage.getItem('pt-settings-open')), '1',
      'closing the drawer overwrote the answer it was not asked');

    // And a reload is the same question: the preference is the browser's.
    await page.goto(stand.base);
    await stand.openDrawer();
    await page.waitForSelector('#settings:not([hidden])');

    // Closed on purpose stays closed, which is the other half of remembering.
    await page.click('#settings-toggle');
    await collapsed();
    await page.goto(stand.base);
    await stand.openDrawer();
    assert.equal(await page.evaluate(() => document.getElementById('settings').hidden), true);
  });
});

describe('tabs of one project, folded', () => {
  // Asked for on 2026-10-29: a setting that folds a project's tabs into one, and
  // that tab opens the list of them — up from a strip at the bottom, down from one
  // at the top. The project is the folder, not the name: the owner's `xnt-lr-845`
  // stands in ~/work/exante beside `exante`, so the sessions here are named so
  // that no prefix could find them.
  let stand;
  before(async () => {
    stand = await startStand({ sessions: ['demo'] });
    mkdirSync(join(stand.root, 'alpha', 'sub'), { recursive: true });
    for (const [name, dir] of [['alpha', 'alpha'], ['xnt-1', 'alpha'], ['xnt-2', 'alpha/sub'], ['beta', 'beta']]) {
      stand.tmux(['new-session', '-d', '-s', name, '-c', join(stand.root, dir), 'cat']);
    }
  });
  after(async () => { await stand.stop(); });

  const strip = () => stand.page.evaluate(() => [...document.querySelectorAll('#tabs button[data-session]')]
    .map((b) => b.dataset.group ? `${b.dataset.group}(${b.querySelector('.gcount').textContent})` : b.dataset.session));
  const rects = () => stand.page.evaluate(() => {
    const r = (sel) => document.querySelector(sel).getBoundingClientRect().toJSON();
    return { header: r('#screen-term header.bar'), term: r('#term'), menu: r('#group-menu') };
  });
  const menuRows = () => stand.page.evaluate(() =>
    [...document.querySelectorAll('#group-menu button[data-session]')].map((b) => b.dataset.session));

  test('one tab per project, a list off it towards the pane, and a row in it switches', async () => {
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    try {
      await page.waitForFunction(() => document.querySelectorAll('#tabs button[data-session]').length === 5,
        null, { timeout: 8000 });
      await stand.openSettings();
      assert.equal(await page.evaluate(() => document.getElementById('tab-groups').classList.contains('on')),
        false, 'folding is not off by default');
      await page.click('#tab-groups');
      await stand.shutDrawer();
      await page.waitForFunction(() => document.querySelector('#tabs button[data-group]'), null, { timeout: 5000 });
      const row = await strip();
      assert.ok(row.includes('alpha(3)') && row.includes('beta') && row.includes('demo') && row.length === 3,
        `the strip is ${JSON.stringify(row)}`);

      // Nothing in it chosen yet: the tab says the project, and wears the mark of
      // the session named after it even when the other tabs in the group differ.
      stand.tmux(['set-option', '-t', 'alpha', '@pockterm-kind', 'claude']);
      stand.tmux(['set-option', '-t', 'xnt-2', '@pockterm-kind', 'yolo']);
      const label = () => page.evaluate(() => document.querySelector('#tabs button[data-group="alpha"] .gname').textContent);
      const mark = () => page.evaluate(() => document.querySelector('#tabs button[data-group="alpha"] .kind').textContent);
      await page.waitForFunction(() => document.querySelector('#tabs button[data-group="alpha"] .kind')?.textContent === '❄️',
        null, { timeout: 5000 });
      assert.equal(await label(), 'alpha');

      // Over the pane, never in the column: the pane keeps its rows.
      const before = await rects();
      await page.click('#tabs button[data-group="alpha"]');
      await page.waitForSelector('#group-menu:not([hidden])');
      assert.deepEqual(await menuRows(), ['alpha', 'xnt-1', 'xnt-2']);
      let g = await rects();
      assert.ok(g.menu.bottom <= g.header.top + 0.5, `the list does not hang up off the strip: ${JSON.stringify(g)}`);
      assert.equal(g.term.height, before.term.height, 'opening the list moved the pane');
      const height = stand.tmux(['display', '-p', '-t', 'demo', '#{pane_height}']);

      await page.click('#group-menu button[data-session="xnt-2"]');
      await page.waitForFunction(() => {
        const b = document.querySelector('#tabs button.active');
        return b && b.dataset.group === 'alpha' && b.dataset.session === 'xnt-2';
      }, null, { timeout: 5000 });
      assert.equal(await page.evaluate(() => document.getElementById('group-menu').hidden), true,
        'the list outlived the choice');
      assert.equal(stand.tmux(['display', '-p', '-t', 'demo', '#{pane_height}']), height);
      // The tab says which of its tabs was chosen, and keeps saying it after leaving.
      assert.equal(await label(), 'xnt-2');
      assert.equal(await mark(), '⚡');
      await page.click('#tabs button[data-session="beta"]');
      await page.waitForFunction(() => document.querySelector('#tabs button.active')?.dataset.session === 'beta',
        null, { timeout: 5000 });
      assert.equal(await label(), 'xnt-2', 'leaving the group forgot which tab was chosen in it');
      assert.equal(await mark(), '⚡', 'leaving the group lost the chosen tab mark');
      assert.equal(await page.evaluate(() => document.querySelector('#tabs button[data-group="alpha"]').classList.contains('active')),
        false);

      // A tap outside closes it without switching.
      await page.click('#tabs button[data-group="alpha"]');
      await page.waitForSelector('#group-menu:not([hidden])');
      assert.equal(await page.evaluate(() => document.querySelector('#group-menu button.active')),
        null, 'the list marks a tab that is not on screen');
      await page.mouse.click(200, 200);
      await page.waitForSelector('#group-menu', { state: 'hidden' });

      // From a strip at the top, down.
      await stand.openSettings();
      await page.click('#strip-pos');
      await stand.shutDrawer();
      await page.click('#tabs button[data-group="alpha"]');
      await page.waitForSelector('#group-menu:not([hidden])');
      g = await rects();
      assert.ok(g.menu.top >= g.header.bottom - 0.5, `the list does not hang down off the strip: ${JSON.stringify(g)}`);
      await page.mouse.click(200, 400);
      await page.waitForSelector('#group-menu', { state: 'hidden' });

      // And off again, every tab its own.
      await stand.openSettings();
      await page.click('#tab-groups');
      await stand.shutDrawer();
      await page.waitForFunction(() => !document.querySelector('#tabs button[data-group]'), null, { timeout: 5000 });
      assert.equal((await strip()).length, 5);
    } finally {
      await page.evaluate(() => {
        try { localStorage.removeItem('pt-groups'); localStorage.removeItem('pt-strip'); } catch (_) {}
      });
    }
  });

  test('opening the list gives the focus up, or Android raises the keyboard', async () => {
    // "клик по вкладке открывает экранную клавиатуру на андроиде" (2026-10-29), and
    // the journal named the tab: `kb up after:"group"` 175-211ms behind every
    // `group-menu`. The folded tab takes no focus, the field kept the one it had,
    // and the list coming up is the layout moving under it. The keyboard is played
    // by the viewport and waited for on `data-kb`, as for the key bar.
    const { page } = stand;
    try {
      await stand.open();
      await stand.attach('demo');
      await page.evaluate(() => localStorage.setItem('pt-groups', 'on'));
      await stand.open();
      await stand.attach('demo');
      await page.waitForSelector('#tabs button[data-group="alpha"]', { timeout: 8000 });
      const holdsFocus = () => page.evaluate(
        () => document.activeElement === document.querySelector('.xterm-helper-textarea'));
      await page.click('#term');
      await page.setViewportSize({ width: 390, height: 420 });
      await page.waitForFunction(() => document.documentElement.dataset.kb === '1', null, { timeout: 5000 });
      await page.setViewportSize({ width: 390, height: 780 });
      await page.waitForFunction(() => document.documentElement.dataset.kb === '0', null, { timeout: 5000 });
      assert.equal(await holdsFocus(), true, 'the field had already lost the focus, so this proves nothing');

      await page.click('#tabs button[data-group="alpha"]');
      await page.waitForSelector('#group-menu:not([hidden])');
      assert.equal(await holdsFocus(), false,
        'the folded tab left the focus on the field, which on Android is the keyboard coming up');
      await page.mouse.click(200, 200);
      await page.waitForSelector('#group-menu', { state: 'hidden' });
    } finally {
      await page.evaluate(() => { try { localStorage.removeItem('pt-groups'); } catch (_) {} });
    }
  });

  test('the drawer folds them into the session named after the project, opened by its circle', async () => {
    // "группировку тоже в меню добавь через схлопывание с отображением значков",
    // "только там имя проекта пусть будет отображаться а не вкладка", and then
    // "лишняя сущность" of a head named alpha over a row alpha (2026-10-29): the
    // session named after the project is the row it folds into.
    const { page } = stand;
    try {
      // Attached before folding, since folded its row is out of sight; a reload
      // keeps the session and opens the drawer over it. And the page first in any
      // case: storage belongs to its origin, and a blank page has none.
      await stand.open();
      await stand.attach('xnt-1');
      await page.evaluate(() => { localStorage.setItem('pt-groups', 'on'); localStorage.removeItem('pt-expanded'); });
      await stand.open();
      const list = () => page.evaluate(() => [...document.querySelectorAll('#session-list li')]
        .filter((li) => !li.hidden)
        .map((li) => {
          const b = li.querySelector('button.session');
          return b.dataset.group
            ? `[${b.dataset.session ? '' : 'head '}${b.querySelector('.name').textContent} ${b.querySelector('.gcount').textContent}${b.classList.contains('current') ? ' here' : ''}]`
            : `${li.classList.contains('child') ? '  ' : ''}${b.dataset.session}`;
        }));
      await page.waitForSelector('#session-list button.session[data-group="alpha"]');
      let rows = await list();
      assert.ok(rows.includes('[alpha 3 here]') && rows.includes('beta') && rows.includes('demo') && rows.length === 3,
        `collapsed, the list is ${JSON.stringify(rows)}`);

      assert.equal(await page.evaluate(() => document.querySelector('#session-list button[data-group="alpha"]').dataset.session),
        'alpha', 'the project is folded into a head of its own beside the session named after it');

      await page.click('#session-list button[data-group="alpha"] .gcount');
      rows = await list();
      const at = rows.indexOf('[alpha 3]');
      assert.ok(at >= 0, `opened, the row still says it holds the session on screen: ${JSON.stringify(rows)}`);
      assert.deepEqual(rows.slice(at, at + 3), ['[alpha 3]', '  xnt-1', '  xnt-2']);
      // Opening is not switching.
      assert.equal(await page.evaluate(() => document.getElementById('screen-sessions').classList.contains('open')), true);

      // A row under it attaches like any other.
      await page.click('#session-list button.session[data-session="xnt-2"]');
      await page.waitForFunction(() => !document.getElementById('screen-sessions').classList.contains('open'));
      await page.waitForFunction(() => document.querySelector('#tabs button.active')?.dataset.session === 'xnt-2',
        null, { timeout: 5000 });

      await stand.openDrawer();
      await page.click('#session-list button[data-group="alpha"] .chev');
      rows = await list();
      assert.ok(rows.includes('[alpha 3 here]') && rows.length === 3, `closed again, the list is ${JSON.stringify(rows)}`);
      // The rest of that row is the session it is.
      await page.click('#session-list button[data-group="alpha"] .name');
      await page.waitForFunction(() => document.querySelector('#tabs button.active')?.dataset.session === 'alpha',
        null, { timeout: 5000 });
    } finally {
      await page.evaluate(() => {
        try { localStorage.removeItem('pt-groups'); localStorage.removeItem('pt-expanded'); } catch (_) {}
      });
    }
  });
});

describe('the tab strip on a desktop', () => {
  // A laptop's Chrome lays the strip's scrollbar out in the page, where a phone's
  // overlays it — and with a mouse it is the one way along the strip, since a drag
  // carries a tab. The stand draws it here (no --hide-scrollbars on a desktop).
  const names = Array.from({ length: 12 }, (_, i) => `session-long-name-${i}`);
  let stand;
  before(async () => { stand = await startStand({ sessions: names, desktop: true }); });
  after(async () => { await stand.stop(); });

  test('its scrollbar is thin, over the tabs, and half way between them and the keys', async () => {
    // Over the tabs: "симметрично как он был под ними, когда они были наверху".
    // Half way: "расстояние до верхних кнопок от верха бара и до нижних от низа
    // одинаковое". Thin: "как вертикальный у нас", the pane's 6px thumb. And in
    // 1.2.1 it ran past the bottom of the screen and the page grew a vertical
    // scrollbar of its own, which pushed this one off the edge.
    await stand.open();
    await stand.attach(names[0]);
    const { page } = stand;
    await page.waitForFunction((n) => document.querySelectorAll('#tabs button[data-session]').length === n,
      names.length, { timeout: 8000 });
    await page.waitForFunction(() => {
      const t = document.getElementById('tabs');
      return t.offsetHeight - t.clientHeight > 0;
    }, null, { timeout: 3000 });
    const m = await page.evaluate(() => {
      const r = (sel) => document.querySelector(sel).getBoundingClientRect();
      const t = document.getElementById('tabs');
      const sb = t.offsetHeight - t.clientHeight;
      const box = r('#tabs');
      const tab = r('#tabs button');
      return {
        thin: sb <= 6,
        over: box.top - r('#paste').bottom,
        under: tab.top - (box.top + sb),
        belowRow: r('#screen-term').bottom - r('#back').bottom,
        scroll: document.scrollingElement.scrollHeight - innerHeight,
        hit: document.elementFromPoint(tab.left + 10, tab.top + tab.height / 2)?.closest('#tabs button') !== null,
      };
    });
    assert.deepEqual(m, { thin: true, over: 8, under: 8, belowRow: 8, scroll: 0, hit: true },
      'the strip\'s scrollbar is not where it belongs');
  });

  test('at the top, its scrollbar is under the tabs, half way to the pane', async () => {
    // The mirror of the above, which is where it stood before the strip went down.
    await stand.open();
    const { page } = stand;
    try {
      await page.evaluate(() => localStorage.setItem('pt-strip', 'top'));
      await stand.open();
      await stand.attach(names[0]);
      await page.waitForFunction((n) => document.querySelectorAll('#tabs button[data-session]').length === n,
        names.length, { timeout: 8000 });
      await page.waitForFunction(() => {
        const t = document.getElementById('tabs');
        return t.offsetHeight - t.clientHeight > 0;
      }, null, { timeout: 3000 });
      const m = await page.evaluate(() => {
        const r = (sel) => document.querySelector(sel).getBoundingClientRect();
        const t = document.getElementById('tabs');
        const sb = t.offsetHeight - t.clientHeight;
        const box = r('#tabs');
        const tab = r('#tabs button');
        return {
          over: box.bottom - sb - tab.bottom,
          under: r('#term').top - box.bottom,
          aboveRow: r('#back').top - r('#screen-term').top,
          scroll: document.scrollingElement.scrollHeight - innerHeight,
        };
      });
      assert.deepEqual(m, { over: 8, under: 8, aboveRow: 8, scroll: 0 },
        'the strip\'s scrollbar is not where it belongs at the top');
    } finally {
      await page.evaluate(() => { try { localStorage.removeItem('pt-strip'); } catch (_) {} });
    }
  });
});

describe('the + in the strip, on a desktop', () => {
  // A touch screen's strip is ☰ and the tabs alone (2026-10-17); a laptop's has
  // the width for ⊞ and + beside them, and keeps both.
  let stand;
  before(async () => { stand = await startStand({ sessions: ['demo', 'work'], desktop: true }); });
  after(async () => { await stand.stop(); });

  test('the presets hang off the strip, over it at the bottom and under it at the top', async () => {
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    const header = () => page.evaluate(() => document.querySelector('#screen-term header.bar').getBoundingClientRect().toJSON());
    const presets = async () => {
      await page.click('#new-term');
      await page.waitForSelector('#new-menu-term:not([hidden])');
      const menu = await page.evaluate(() => document.getElementById('new-menu-term').getBoundingClientRect().toJSON());
      // Closed by a click on the +, which lands on the scrim lying over it.
      const plus = await page.locator('#new-term').boundingBox();
      await page.mouse.click(plus.x + plus.width / 2, plus.y + plus.height / 2);
      await page.waitForSelector('#new-menu-term', { state: 'hidden' });
      return menu;
    };
    let h = await header();
    let menu = await presets();
    assert.ok(Math.abs(menu.bottom - h.top) < 0.5 && menu.top >= 0,
      `the presets do not hang over the strip: ${JSON.stringify(menu)}`);
    try {
      await page.evaluate(() => localStorage.setItem('pt-strip', 'top'));
      await stand.open();
      await stand.attach('demo');
      h = await header();
      menu = await presets();
      assert.ok(Math.abs(menu.top - h.bottom) < 0.5, `the presets do not hang under the strip: ${JSON.stringify(menu)}`);
    } finally {
      await page.evaluate(() => { try { localStorage.removeItem('pt-strip'); } catch (_) {} });
    }
  });

  test('a session can be started without leaving the one you are in', async () => {
    // The tab strip is the session list on the terminal screen, so the same plus
    // belongs at the end of it — asked for from the phone, where going back to
    // the list to start something means losing sight of what is running. Off the
    // phone's strip since 2026-10-17 (the tabs had no room left), kept for a mouse.
    await stand.open();
    await stand.attach();
    const { page } = stand;
    const before = await page.locator('#tabs button').count();

    await page.click('#new-term');
    await page.click('#new-menu-term button[data-preset="shell"]');
    // The popup closes itself: it covers the top of the terminal.
    await page.waitForSelector('#new-menu-term', { state: 'hidden' });

    // The strip picks the session up on its own, and the terminal is still the
    // one that was open.
    await page.waitForFunction(
      (n) => document.querySelectorAll('#tabs button').length > n,
      before,
      { timeout: 8000 },
    );
    assert.equal(await page.locator('#screen-term:not([hidden])').count(), 1, 'it left the terminal');
  });

  test('the presets over the terminal can be dismissed', async () => {
    // Reported as there being no way to cancel that plus. The popup was laid out
    // from the top of the screen — an absolutely positioned flex child starts at
    // the content box, which is behind the header — so it covered ☰, the tabs and
    // the + itself: the tap meant to dismiss it landed on a preset and started a
    // session.
    await stand.open();
    await stand.attach();
    const { page } = stand;
    const before = await page.locator('#tabs button').count();

    await page.click('#new-term');
    await page.waitForSelector('#new-menu-term:not([hidden])');
    // The header is reachable: what sits on the + is the scrim, not a preset.
    const onThePlus = await page.evaluate(() => {
      const r = document.getElementById('new-term').getBoundingClientRect();
      const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return el ? (el.id || el.className) : '';
    });
    assert.match(onThePlus, /menu-scrim|new-term/, `a ${onThePlus} is sitting on the plus`);

    // One tap anywhere outside closes it, and starts nothing.
    await page.mouse.click(200, 400);
    await page.waitForSelector('#new-menu-term', { state: 'hidden' });
    await page.waitForTimeout(1200);
    assert.equal(await page.locator('#tabs button').count(), before, 'dismissing it started a session');
  });
});

describe("the owner's own session buttons", () => {
  let stand;
  before(async () => { stand = await startStand({ sessions: ['demo'] }); });
  after(async () => { await stand.stop(); });

  test('a button added in the settings starts a session with its command', async () => {
    // The four presets are make targets, and a fifth agent used to mean editing a
    // Makefile that on the host this serves is written by ansible. A custom button
    // is the same launcher with the command passed to it.
    await stand.open();
    const { page } = stand;
    await stand.openSettings();
    await page.fill('#custom-label', 'Квен');
    await page.fill('#custom-cmd', 'qwen --yolo');
    await page.click('#custom-add');
    await page.waitForSelector('#custom-list li:has-text("Квен")');
    // The fields are cleared only on a save that went through, so a refusal
    // leaves what was typed where it can be corrected.
    assert.equal(await page.inputValue('#custom-cmd'), '');

    // It joins the presets under +, in both menus, because they are one list.
    await page.click('#settings-toggle');
    const before = await page.locator('#session-list li').count();
    await page.click('#new');
    await page.click('#new-menu button[data-preset^="custom:"]');
    await page.waitForFunction(
      (n) => document.querySelectorAll('#session-list li').length > n, before, { timeout: 8000 });

    // What arrived at the other end is the command the owner typed. The stand's
    // `custom` target echoes it instead of running it — `qwen` is not installed
    // on a runner, and what is being tested is the trip, not the agent.
    const name = (await page.locator('#session-list li').last().locator('.name').textContent()).trim();
    let pane = '';
    for (let i = 0; i < 20 && !pane.includes('ran:'); i++) {
      pane = stand.tmux(['capture-pane', '-p', '-t', name]);
      if (!pane.includes('ran:')) await page.waitForTimeout(200);
    }
    assert.match(pane, /ran: qwen --yolo/, `the command did not reach the session: ${pane}`);
  });

  test('the session it starts does not inherit make\'s own variables', async () => {
    // A variable given on a make command line is exported to the recipe and rides
    // in MAKEFLAGS, so without clearing it the session carries PREFIX, DIR, KIND and
    // CMD — and a `make` typed by hand inside that session inherits them. Measured
    // on the author's host: `make custom CMD=qwen` in such a session came out named
    // after the folder of the session it was run from, and stamped with the button
    // that had started that one.
    //
    // Read off the pane's own process rather than from tmux, because the question is
    // what the shell in there actually has.
    await stand.open();
    const { page } = stand;
    await stand.openDrawer();
    const before = await page.locator('#session-list li').count();
    await page.click('#new');
    await page.click('#new-menu button[data-preset="shell"]');
    await page.waitForFunction(
      (n) => document.querySelectorAll('#session-list li').length > n, before, { timeout: 8000 });
    const name = (await page.locator('#session-list li').last().locator('.name').textContent()).trim();

    const pid = stand.tmux(['list-panes', '-t', name, '-F', '#{pane_pid}']).trim().split('\n')[0];
    const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').filter(Boolean);
    for (const v of ['PREFIX', 'DIR', 'KIND', 'CMD', 'MAKEFLAGS', 'MAKELEVEL']) {
      const found = env.find((e) => e.startsWith(`${v}=`));
      assert.equal(found, undefined, `the session inherited ${found} from make`);
    }
  });

  test('a tab carries the mark of the button that started it', async () => {
    // The whole trip, because every link in it is somewhere else: the page sends a
    // preset, the server passes KIND= to make, make stamps a tmux option on the
    // session it names, and the page reads it back with the session list. A break
    // anywhere shows on the phone as a tab with no mark and nothing saying why.
    await stand.open();
    const { page } = stand;
    await stand.openDrawer();
    const before = await page.locator('#session-list li').count();
    await page.click('#new');
    await page.click('#new-menu button[data-preset="claude"]');
    await page.waitForFunction(
      (n) => document.querySelectorAll('#session-list li').length > n, before, { timeout: 8000 });

    // tmux is where the fact is kept — not a register of the server's that a
    // rename or a restart could put out of step.
    const row = page.locator('#session-list li').last();
    const name = (await row.locator('.name').textContent()).trim();
    assert.equal(
      stand.tmux(['show-options', '-v', '-t', name, '@pockterm-kind']).trim(),
      'claude',
      'the button never reached the session',
    );
    // The drawer names it in the meta line, where the name cannot: the session is
    // named after its folder, so two buttons in one project read alike. Beside it,
    // where the pane actually is and how long it has been up — the line used to
    // carry "1 window", which is what the Makefile always makes and the page can
    // never reach a second of.
    const meta = await row.locator('.meta').textContent();
    assert.match(meta, /Claude/, `the button is missing from the row: ${meta}`);
    assert.doesNotMatch(meta, /window/, `the window count is back: ${meta}`);
    assert.match(meta, /только что|\d+[мчд]/, `no age in the row: ${meta}`);
    // The stand's projects root is the temp dir the presets run in, so a session
    // started there reads as that folder's own name.
    assert.ok(meta.split(' · ').length >= 3, `the row lost a field: ${meta}`);

    // Attach to the other session, so the strip has two tabs and the one under
    // test is not the one being looked at.
    await page.click('#session-list li:has-text("demo") button.session');
    await page.waitForSelector('#screen-term:not([hidden])');

    // The tab carries the "+" menu's own glyph, so the strip needs no legend. The
    // mark lives in a span of its own, never in the label — rewriting the label
    // rebuilds the button, and a WebView answers that by raising the keyboard.
    await page.waitForFunction((n) => {
      const b = [...document.querySelectorAll('#tabs button')].find((x) => x.dataset.session === n);
      // ❄ since the owner asked for it — Claude is cold — and the four defaults are
      // the first row of the grid a custom button picks its mark from.
      return b && b.querySelector('.kind') && b.querySelector('.kind').textContent === '❄️';
    }, name, { timeout: 8000 });

    // A long press asks what the mark means. Through the browser's own touch
    // input, not a synthetic event: what has to be proved is that the press does
    // not switch session as well, and only a real one produces the click that
    // would.
    const tab = page.locator(`#tabs button[data-session="${name}"]`);
    // The strip scrolls sideways and these names are long, so the tab under test
    // can be off the right edge — a touch at its layout position would land on
    // whatever is there instead, and on nothing at all past the viewport.
    await tab.scrollIntoViewIfNeeded();
    const box = await tab.boundingBox();
    const at = [{ x: box.x + box.width / 2, y: box.y + box.height / 2, radiusX: 8, radiusY: 8, force: 1, id: 1 }];
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at });
    await page.waitForSelector('#kind-help:not([hidden])', { timeout: 3000 });
    assert.match(await page.textContent('#kind-help'), /❄️ Claude/);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(300);
    assert.equal(
      await page.evaluate(() => document.querySelector('#tabs button.active')?.dataset.session),
      'demo',
      'asking what a tab is switched to it',
    );
  });

  test('a command that could reach a shell is refused, and says why', async () => {
    // The command becomes CMD= on a make command line and make hands it to a
    // shell. On a phone there is no log to open, so the reason has to be on
    // screen — and what was typed has to stay there to be fixed.
    await stand.open();
    const { page } = stand;
    await stand.openSettings();
    const before = await page.locator('#custom-list li').count();
    await page.fill('#custom-label', 'Плохо');
    await page.fill('#custom-cmd', 'qwen; rm -rf /');
    await page.click('#custom-add');
    await page.waitForSelector('#custom-note:not([hidden])');
    assert.match(await page.textContent('#custom-note'), /quotes|;|&/);
    assert.equal(await page.locator('#custom-list li').count(), before, 'the refused button was added');
    assert.equal(await page.inputValue('#custom-cmd'), 'qwen; rm -rf /', 'what was typed was thrown away');
  });

  test('a button can be changed, and stays the same button', async () => {
    // Retyping it as a new one would work and cost the id, and the id is what the
    // tabs it opened are marked with: every session it had started would be marked
    // by a button that no longer exists. So the edit keeps it.
    await stand.open();
    const { page } = stand;
    await stand.openSettings();
    const id = await page.getAttribute('#new-menu button[data-preset^="custom:"]', 'data-preset');

    await page.click('#custom-list li:has-text("Квен") button.rename');
    // The fields carry what is there now — an edit is a correction, not a retype —
    // and the row says which button they are about, since the two are far apart
    // once the keyboard is up.
    assert.equal(await page.inputValue('#custom-label'), 'Квен');
    assert.equal(await page.inputValue('#custom-cmd'), 'qwen --yolo');
    assert.equal(await page.locator('#custom-list li.editing').count(), 1);
    assert.match(await page.textContent('#custom-add'), /Сохранить/);

    const rows = await page.locator('#custom-list li').count();
    await page.fill('#custom-cmd', 'qwen --yolo --verbose');
    await page.click('#custom-add');
    await page.waitForSelector('#custom-list li:has-text("qwen --yolo --verbose")');
    assert.equal(await page.locator('#custom-list li').count(), rows, 'the edit added a second button');
    assert.equal(
      await page.getAttribute('#new-menu button[data-preset^="custom:"]', 'data-preset'), id,
      'the button that was edited is not the button that came back',
    );
    // Nothing is left half-edited: the next tap on Добавить must add, not save.
    assert.equal(await page.locator('#custom-list li.editing').count(), 0);
    assert.match(await page.textContent('#custom-add'), /Добавить/);
    assert.equal(await page.inputValue('#custom-cmd'), '');

    // The same tap that opened the editing closes it, leaving the button alone —
    // there is no room on a phone for a Cancel of its own.
    await page.click('#custom-list li:has-text("Квен") button.rename');
    assert.equal(await page.locator('#custom-list li.editing').count(), 1);
    await page.click('#custom-list li:has-text("Квен") button.rename');
    assert.equal(await page.locator('#custom-list li.editing').count(), 0);
    assert.equal(await page.inputValue('#custom-label'), '');

    // Put the command back: the tests after this one are about the same button.
    await page.click('#custom-list li:has-text("Квен") button.rename');
    await page.fill('#custom-cmd', 'qwen --yolo');
    await page.click('#custom-add');
    await page.waitForSelector('#custom-list li:has-text("qwen --yolo")');
  });

  test('a default can be given a command, and keeps its mark', async () => {
    // The four were a menu written into the page and a map in Go. Editable means
    // they are entries in the same list as the owner's own — so this is the whole
    // chain: the label and the command are the host's, the glyph is the page's, and
    // what actually runs is the Makefile's `custom` target with CMD= now that the
    // button carries a command of its own.
    await stand.open();
    const { page } = stand;
    await stand.openSettings();
    await page.click('#custom-list li:has-text("Claude (yolo)") button.rename');
    // A default's command field is empty because its id is the make target, and the
    // placeholder is the only place a phone can be told that empty is an answer.
    assert.equal(await page.inputValue('#custom-cmd'), '');
    assert.match(await page.getAttribute('#custom-cmd', 'placeholder'), /make yolo/);

    await page.fill('#custom-label', '⚡ Ярость');
    await page.fill('#custom-cmd', 'echo edited-yolo');
    await page.click('#custom-add');
    await page.waitForSelector('#custom-list li:has-text("Ярость")');

    // Still asked for by its own name — the id is what the tabs it opened carry.
    const b = page.locator('#new-menu button[data-preset="yolo"]');
    assert.equal(await b.count(), 1, 'an edited default stopped being itself');
    // The gap between the mark and the label is a margin on the mark's own cell
    // now, not a space in the text: the cell is what asks for the colour form.
    assert.match(await b.textContent(), /⚡\s?Ярость/);

    // And the command reaches the session: the stand's custom target echoes it.
    await stand.shutDrawer();
    await stand.openDrawer();
    const before = await page.locator('#session-list li').count();
    await page.click('#new');
    await page.click('#new-menu button[data-preset="yolo"]');
    await page.waitForFunction(
      (n) => document.querySelectorAll('#session-list li').length > n, before, { timeout: 8000 });
    const name = (await page.locator('#session-list li').last().locator('.name').textContent()).trim();
    let pane = '';
    for (let i = 0; i < 20 && !pane.includes('ran:'); i++) {
      pane = stand.tmux(['capture-pane', '-p', '-t', name]);
      if (!pane.includes('ran:')) await page.waitForTimeout(200);
    }
    assert.match(pane, /ran: echo edited-yolo/, `the edited command did not reach the session: ${pane}`);
    // The stamp is still the button's id, so the tab draws ⚡ rather than nothing.
    assert.equal(stand.tmux(['show-options', '-v', '-t', name, '@pockterm-kind']).trim(), 'yolo');
  });

  test('a button can name a make target instead of carrying a command', async () => {
    // A Makefile has targets the four do not cover — the author's own has
    // `cont-yolo` — and reaching one from a phone meant typing `make cont-yolo` as
    // a command. That runs make *inside* the session the button just made: a second
    // session appears beside it and the first one dies. So the same words mean the
    // target now, which is also what the rows already show for the defaults.
    await stand.open();
    const { page } = stand;
    await stand.openSettings();
    await page.fill('#custom-label', 'Cont yolo');
    await page.fill('#custom-cmd', 'make cont-yolo');
    await page.click('#custom-add');
    await page.waitForSelector('#custom-list li:has-text("Cont yolo")');
    const row = page.locator('#custom-list li:has-text("Cont yolo")');
    assert.match(await row.textContent(), /make cont-yolo/, 'the row does not say what it runs');

    // It starts through that target, with no CMD in sight.
    await stand.shutDrawer();
    await stand.openDrawer();
    const before = await page.locator('#session-list li').count();
    await page.click('#new');
    await page.click('#new-menu button[data-preset^="custom:"]:has-text("Cont yolo")');
    await page.waitForFunction(
      (n) => document.querySelectorAll('#session-list li').length > n, before, { timeout: 8000 });
    const name = (await page.locator('#session-list li').last().locator('.name').textContent()).trim();
    let pane = '';
    for (let i = 0; i < 20 && !pane.includes('ran:'); i++) {
      pane = stand.tmux(['capture-pane', '-p', '-t', name]);
      if (!pane.includes('ran:')) await page.waitForTimeout(200);
    }
    assert.match(pane, /ran: the cont-yolo target/, `the target did not run: ${pane}`);

    // And editing puts back what was typed, or renaming the button would leave one
    // that runs nothing.
    await stand.openSettings();
    await page.click('#custom-list li:has-text("Cont yolo") button.rename');
    assert.equal(await page.inputValue('#custom-cmd'), 'make cont-yolo');
    await page.click('#custom-list li:has-text("Cont yolo") button.rename');
  });

  test('a mark is picked from a grid, and the tabs it opens carry it', async () => {
    // The way to give a button a glyph was to type an emoji at the front of its
    // label — a trick you had to know, and a character out of a name that has 24.
    // Three custom buttons therefore all drew the same star, which is the row the
    // owner was looking at when he asked for a grid.
    await stand.open();
    const { page } = stand;
    await stand.openSettings();
    await page.click('#custom-mark');
    await page.waitForSelector('#mark-grid:not([hidden])');
    await page.click('#mark-grid button:has-text("🚀")');
    // The picker closes on the pick and shows it, so the form says what will be
    // saved before anything is.
    assert.equal(await page.evaluate(() => document.getElementById('mark-grid').hidden), true);
    assert.match(await page.textContent('#custom-mark'), /🚀/);

    await page.fill('#custom-label', 'Ракета');
    await page.fill('#custom-cmd', 'qwen');
    await page.click('#custom-add');
    await page.waitForSelector('#custom-list li:has-text("Ракета")');
    assert.match(await page.textContent('#custom-list li:has-text("Ракета")'), /🚀/);
    assert.match(await page.textContent('#new-menu button[data-preset^="custom:"]:has-text("Ракета")'), /🚀/);

    // And the tab the button opens carries the same glyph: one vocabulary for the
    // menu, the strip and the drawer.
    await stand.shutDrawer();
    await stand.openDrawer();
    const before = await page.locator('#session-list li').count();
    await page.click('#new');
    await page.click('#new-menu button[data-preset^="custom:"]:has-text("Ракета")');
    await page.waitForFunction(
      (n) => document.querySelectorAll('#session-list li').length > n, before, { timeout: 8000 });
    const name = (await page.locator('#session-list li').last().locator('.name').textContent()).trim();
    await page.waitForFunction(
      (n) => [...document.querySelectorAll('#tabs button')].some(
        (b) => b.dataset.session === n && (b.textContent || '').includes('🚀')),
      name, { timeout: 8000 });

    // Every surface draws it in a cell of its own, and that cell asks for the
    // colour form. The page's font stack is the system UI font, which has a text
    // glyph for ❄ and ☀ — so the mark came out the colour of the label beside it,
    // reported as the icons being colourless on the tabs and in the menu while the
    // drawer's heavier rows happened to reach the colour font.
    const cells = await page.evaluate((n) => {
      const row = [...document.querySelectorAll('#custom-list li')]
        .find((li) => (li.textContent || '').includes('Ракета'));
      const where = {
        list: row && row.querySelector('.name .kind'),
        menu: ([...document.querySelectorAll('#new-menu button[data-preset^="custom:"]')]
          .find((b) => (b.textContent || '').includes('Ракета')) || {}).querySelector?.('.kind'),
        tab: document.querySelector(`#tabs button[data-session="${n}"] .kind`),
      };
      const out = {};
      for (const [what, el] of Object.entries(where)) {
        out[what] = el ? { text: el.textContent, font: getComputedStyle(el).fontFamily } : null;
      }
      return out;
    }, name);
    for (const [what, cell] of Object.entries(cells)) {
      assert.ok(cell, `${what} draws the mark outside a cell of its own`);
      assert.match(cell.text, /🚀/, `${what} has no mark in its cell: ${cell.text}`);
      assert.match(cell.font, /Noto Color Emoji/,
        `${what} does not ask for the colour form: ${cell.font}`);
    }

    // Editing loads the mark back, and the same glyph again clears it — one tap in,
    // one tap out, rather than a button of its own for "no mark".
    await stand.openSettings();
    await page.click('#custom-list li:has-text("Ракета") button.rename');
    assert.match(await page.textContent('#custom-mark'), /🚀/);
    await page.click('#custom-mark');
    await page.click('#mark-grid button:has-text("🚀")');
    assert.match(await page.textContent('#custom-mark'), /⭐/);
    await page.click('#custom-add');
    // Waited for properly: `li:has-text(…)` is Playwright's own selector engine
    // and not CSS, so inside the browser it threw — the wait rejected at once,
    // the catch swallowed it, and the assertion raced the save. It passed while
    // the box was idle and failed twice in a row once it was busy.
    await page.waitForFunction(() => {
      const row = [...document.querySelectorAll('#custom-list li')]
        .find((e) => (e.textContent || '').includes('Ракета'));
      return row && !(row.textContent || '').includes('🚀');
    }, null, { timeout: 15000 });
    assert.match(await page.textContent('#custom-list li:has-text("Ракета")'), /⭐/);
  });

  test('the grid opens under the button that opens it', async () => {
    // Reported from the phone: it was drawn at the end of the panel, a screen away
    // from the 44px button it belongs to — and that button had been styled as a
    // full-width bar by `#buttons-box .add button`, which an id selector loses to.
    await stand.open();
    const { page } = stand;
    await stand.openSettings();
    await page.click('#custom-mark');
    await page.waitForSelector('#mark-grid:not([hidden])');
    // Both measured with the grid open: opening it scrolls the panel, so a box taken
    // before the tap describes a layout that has since moved.
    const markBox = await page.locator('#custom-mark').boundingBox();
    const gridBox = await page.locator('#mark-grid').boundingBox();
    assert.ok(markBox.width < 120, `the mark button is a bar, not a button: ${markBox.width}px`);
    assert.ok(gridBox.y >= markBox.y, 'the grid is above the button that opens it');
    assert.ok(gridBox.y - (markBox.y + markBox.height) < 120,
      `the grid is ${Math.round(gridBox.y - markBox.y - markBox.height)}px away from its button`);
    await page.click('#custom-mark');

    // And the mark shares its line with the name, which is the pair a button is
    // named by. Every input in this form takes a line of its own, and that basis
    // wrapped the name to the next row — leaving the mark above it, a control
    // belonging to nothing on screen.
    // Both taken with the grid closed, for the same reason the pair above was taken
    // with it open: closing it moves everything under it.
    await page.waitForFunction(() => document.getElementById('mark-grid').hidden);
    const barBox = await page.locator('#custom-mark').boundingBox();
    const nameBox = await page.locator('#custom-label').boundingBox();
    assert.ok(nameBox.x > barBox.x + barBox.width - 2,
      `the name is not to the right of the mark: ${JSON.stringify({ barBox, nameBox })}`);
    const share = Math.min(nameBox.y + nameBox.height, barBox.y + barBox.height)
      - Math.max(nameBox.y, barBox.y);
    assert.ok(share > nameBox.height / 2,
      `the mark and the name are not on one line: they share ${Math.round(share)}px`);
    assert.equal(await page.getAttribute('#custom-label', 'placeholder'), 'название');
  });

  test('the form shows the glyph the button will be drawn with', async () => {
    // Reported from the phone: "сейчас там звезда всегда". Nothing picked is the
    // common case — every button of the owner's had no mark of its own — and a ⭐ on
    // the form while the row above shows ❄️ describes the form's own state instead
    // of what is being edited.
    await stand.open();
    const { page } = stand;
    await stand.openSettings();
    await page.click('#custom-list li:has-text("Claude") >> nth=0 >> button.rename');
    assert.match(await page.textContent('#custom-mark'), /❄️/, 'the form does not show the default\'s glyph');
    await page.click('#custom-list li:has-text("Claude") >> nth=0 >> button.rename');

    // And it follows the label as it is typed, because that is one of the things the
    // glyph is read from.
    await page.fill('#custom-label', 'Codex что-то');
    assert.match(await page.textContent('#custom-mark'), /☀️/);
    await page.fill('#custom-label', 'Ничего знакомого');
    assert.match(await page.textContent('#custom-mark'), /⭐/);
    await page.fill('#custom-label', '');
  });

  test('a default keeps the glyph its button has, and Claude is cold', async () => {
    // The owner's own vocabulary: Claude is cold, Codex is sol. It applies to a
    // button with no mark of its own, so one tap in the grid overrules it — and the
    // four defaults have their own glyphs, which the grid's first row is made of.
    await stand.open();
    const { page } = stand;
    await stand.openSettings();
    assert.match(await page.textContent('#custom-list li:has-text("Claude") >> nth=0'), /❄️/);
    await page.fill('#custom-label', 'Codex-cont');
    await page.fill('#custom-cmd', 'codex resume');
    await page.click('#custom-add');
    await page.waitForSelector('#custom-list li:has-text("Codex-cont")');
    assert.match(await page.textContent('#custom-list li:has-text("Codex-cont")'), /☀️/);
  });

  test('a default can be removed, and the reset brings it back alone', async () => {
    await stand.open();
    const { page } = stand;
    await stand.openSettings();
    const del = page.locator('#custom-list li:has-text("Shell") button.close');
    await del.click();
    await del.click();
    await page.waitForFunction(
      () => !document.querySelector('#new-menu button[data-preset="shell"]'), null, { timeout: 5000 });
    // Removed means removed: the server refuses to start it, or hiding a button
    // would have been all this did.
    const refused = await page.evaluate(async () => {
      const res = await fetch(`/api/sessions/new${location.search ? location.search : ''}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preset: 'shell' }),
      });
      return { status: res.status, body: (await res.text()).trim() };
    });
    assert.equal(refused.status, 400, `a removed button still started a session: ${JSON.stringify(refused)}`);

    // The reset restores the four and leaves the owner's own where they are —
    // `qwen` typed on a phone is not a default, and losing it to a mistap would be
    // worse than the mess being cleaned up. Two taps, like every removal here.
    await page.click('#custom-reset');
    assert.match(await page.textContent('#custom-reset'), /Сбросить\?/);
    await page.click('#custom-reset');
    await page.waitForSelector('#custom-list li:has-text("Shell")');
    assert.equal(await page.locator('#new-menu button[data-preset="shell"]').count(), 1);
    // The edit from the previous test is undone too: a default is stock again.
    await page.waitForSelector('#custom-list li:has-text("Claude (yolo)")');
    assert.equal(await page.locator('#custom-list li:has-text("Ярость")').count(), 0);
  });

  test('the buttons are the host\'s, so a reload finds them', async () => {
    // Not localStorage: what they start happens on the host, a second phone must
    // find the same buttons, and CI restarts the binary several times a day.
    const { page } = stand;
    await page.goto(stand.base);
    await page.waitForFunction(() => {
      const term = document.getElementById('screen-term');
      const drawer = document.getElementById('screen-sessions');
      return !term.hidden || drawer.classList.contains('open');
    }, null, { timeout: 10000 });
    await stand.openSettings();
    await page.waitForSelector('#custom-list li:has-text("Квен")');
    // Its entry under +, by the button rather than by the count: the owner's own
    // buttons are however many were added by the tests before this one.
    assert.equal(await page.locator('#new-menu button[data-preset^="custom:"]:has-text("Квен")').count(), 1);

    // Removing takes two taps, the same as closing a session: one tap was enough
    // for a while, and a stray touch took a button away with nothing asked. The
    // first tap only arms.
    const del = page.locator('#custom-list li:has-text("Квен") button.close');
    const rows = await page.locator('#custom-list li').count();
    await del.click();
    assert.equal(await page.locator('#custom-list li').count(), rows, 'the first tap removed it');
    assert.match(await del.textContent(), /\?/, 'the armed button does not say it is armed');
    assert.ok(await del.evaluate((b) => b.classList.contains('armed')));

    // And the second one takes it out of the menu as well, because it is one list.
    // Only that one: removing a button of the owner's own is not a reset, and the
    // defaults are not touched either.
    await del.click();
    await page.waitForFunction(
      (n) => document.querySelectorAll('#custom-list li').length === n - 1, rows, { timeout: 5000 });
    assert.equal(await page.locator('#new-menu button[data-preset^="custom:"]:has-text("Квен")').count(), 0);
    assert.equal(await page.locator('#new-menu button[data-preset="claude"]').count(), 1);
  });

  test('↻ reads the buttons again, so one added elsewhere shows without a reload', async () => {
    // The page read the list once, when it opened: two buttons added through the
    // API from a session on the host stayed out of the drawer until a reload.
    await stand.open();
    const { page } = stand;
    await stand.openSettings();
    await page.click('#settings-toggle');
    const posted = await page.evaluate(async () => {
      const url = `/api/presets${location.search}`;
      const { buttons } = await (await fetch(url)).json();
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ buttons: [...buttons, { label: 'Джемини', cmd: 'gemini --yolo' }] }),
      });
      return res.status;
    });
    assert.equal(posted, 200);
    const shown = 'button[data-preset^="custom:"]:has-text("Джемини")';
    assert.equal(await page.locator(`#new-menu ${shown}`).count(), 0, 'the page saw the change by itself');
    await page.click('#refresh');
    await page.waitForSelector(`#new-menu ${shown}`, { state: 'attached', timeout: 5000 });
    await page.waitForSelector('#custom-list li:has-text("Джемини")', { state: 'attached', timeout: 5000 });
  });

  test('a failed presets fetch at startup is retried once the host answers', async () => {
    // Waking a phone after two hours dropped the startup /api/presets while
    // /api/sessions recovered four seconds later (2026-11-08): without a retry on
    // the session poll, this host's custom buttons stayed empty for the rest of
    // the session and its tabs wore the fallback star.
    const { page } = stand;
    let dropped = false;
    await page.route('**/api/presets*', async (route) => {
      if (!dropped) {
        dropped = true;
        await route.fulfill({ status: 502, body: 'Bad Gateway' });
        return;
      }
      await route.continue();
    });
    try {
      await page.goto(stand.base);
      const shown = 'button[data-preset^="custom:"]:has-text("Джемини")';
      await page.waitForSelector(`#new-menu ${shown}`, { state: 'attached', timeout: 8000 });
      assert.equal(dropped, true);
    } finally {
      await page.unroute('**/api/presets*');
    }
  });
});

// Its own stand with one session, because that is the whole case: the modal
// drawer is what is left when nothing is running, and with anything else alive
// the page steps back to a tab instead.
describe('closing the last session there is', () => {
  let stand;
  before(async () => { stand = await startStand({ sessions: ['only'] }); });
  after(async () => { await stand.stop(); });

  test('closing the session you are in does not leave a black page', async () => {
    // Reported as the window hanging empty after closing the very session being
    // used. With nothing attached the terminal screen is hidden and ☰ lives in
    // its header, so a drawer that could still be dismissed left a black page
    // with nothing to tap and no way back but a reload.
    await stand.open();
    const { page } = stand;
    await stand.attach('only');
    await stand.tapMenu();
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('screen-sessions')).transform === 'none',
      null, { timeout: 3000 });

    const row = page.locator('#session-list li:has-text("only")');
    await row.locator('button.close').click();
    await row.locator('button.close').click();
    await page.waitForFunction(() => document.getElementById('screen-term').hidden, null, { timeout: 8000 });

    // Nothing behind it, so nothing offers a way out: no chevron, no scrim.
    assert.equal(await page.locator('#drawer-close').isVisible(), false, 'a way out of an empty page');
    assert.equal(await page.evaluate(() => document.getElementById('drawer-scrim').hidden), true);
    // And it stays put even if something does tap where they were — beside the
    // drawer, which is the right edge by default.
    await page.mouse.click(10, 400);
    await page.waitForTimeout(400);
    assert.equal(
      await page.evaluate(() => document.getElementById('screen-sessions').classList.contains('open')),
      true, 'the drawer closed onto a black page',
    );
    // The strip went with the session rather than keeping its tab.
    assert.equal(await page.locator('#tabs button').count(), 0);

    // Starting one brings the way out back.
    await page.click('#new');
    await page.click('#new-menu button[data-preset="shell"]');
    await page.waitForFunction(
      () => document.querySelectorAll('#session-list li').length > 0, null, { timeout: 8000 });
    const name = (await page.locator('#session-list li').last().locator('.name').textContent()).trim();
    await page.click(`button.session:has-text("${name}")`);
    await page.waitForSelector('#screen-term:not([hidden])');
    await stand.tapMenu();
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('screen-sessions')).transform === 'none',
      null, { timeout: 3000 });
    assert.equal(await page.locator('#drawer-close').isVisible(), true, 'no way back with a session behind it');
    await page.click('#drawer-close');
    await page.waitForFunction(() => !document.getElementById('screen-sessions').classList.contains('open'));
  });
});

describe('selection and the clipboard', () => {
  let stand;
  before(async () => { stand = await startStand(); });
  after(async () => { await stand.stop(); });

  test('the pane and the frozen copy of it are drawn in one font', async () => {
    // Reported from the Windows desktop as an ugly font, and it was a different
    // font: xterm asks for `courier-new, courier, monospace` unless told
    // otherwise, and Courier New ships on Windows alone. Naming the system faces
    // instead only moved the problem — one screen still came out in Noto Sans
    // Mono on the phone, DejaVu Sans Mono here and Consolas there, because a
    // stack picks whatever the machine has. So the face travels in the binary,
    // and this asserts the pane ends up on it: the file resolved, xterm measured
    // the cell again, and the frozen copy of the pane reads the same names — a
    // picture of the screen in another typeface reads as another screen.
    await stand.open();
    await stand.attach();
    const { page } = stand;

    await page.click('#term');
    await page.keyboard.type('one font for both');
    await page.waitForFunction(
      () => document.querySelector('.xterm-rows')?.textContent?.includes('one font for both'));

    // The pane starts on the system faces on purpose — xterm measures the cell
    // once, before a font file can have arrived — so this waits for the swap
    // rather than reading the family once and calling it a failure.
    const plain = (v) => v.replace(/["']/g, '').replace(/\s+/g, ' ').trim();
    const swapped = () => page.waitForFunction(() => {
      const want = getComputedStyle(document.documentElement).getPropertyValue('--mono');
      const got = getComputedStyle(document.querySelector('.xterm-rows')).fontFamily;
      const flat = (v) => v.replace(/["']/g, '').replace(/\s+/g, ' ').trim();
      return !!flat(want) && flat(got) === flat(want);
    }, null, { timeout: 10000 });
    try {
      await swapped();
    } catch (_) {
      // A bare timeout here says nothing about which half failed, and both
      // halves are silent by design: a face that never loaded and a swap that
      // never happened leave the same readable pane in the wrong font.
      const now = await page.evaluate(() => ({
        pane: getComputedStyle(document.querySelector('.xterm-rows')).fontFamily,
        embedded: getComputedStyle(document.documentElement).getPropertyValue('--mono-embedded').trim(),
      }));
      assert.fail(`the pane stayed in ${now.pane} instead of taking ${now.embedded}; `
        + `the journal says ${JSON.stringify((stand.serverLog().match(/\{"event":"font".*/) || ['nothing'])[0])}`);
    }

    await page.click('#select');
    await page.waitForSelector('#snapshot:not([hidden])');
    const font = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const embedded = root.getPropertyValue('--mono-embedded').trim();
      const marks = root.getPropertyValue('--mono-marks').trim();
      return {
        pane: getComputedStyle(document.querySelector('.xterm-rows')).fontFamily,
        copy: getComputedStyle(document.getElementById('snapshot')).fontFamily,
        named: root.getPropertyValue('--mono'),
        system: root.getPropertyValue('--mono-system'),
        embedded,
        marks,
        // Whether the file is really there, as against merely asked for: a face
        // that failed to load leaves the name in the stack and the pane in the
        // next font along.
        loaded: document.fonts.check(`14px ${embedded}`),
      };
    });
    await page.click('#sel-done');
    await page.waitForSelector('#snapshot', { state: 'hidden' });

    assert.ok(plain(font.named), 'the stylesheet names no --mono for the two to read');
    assert.equal(font.loaded, true, `${font.embedded} never loaded, so the pane is on a system face`);
    assert.equal(plain(font.pane), plain(font.copy),
      `the pane is drawn in ${font.pane} and the copy in ${font.copy}`);
    assert.equal(plain(font.pane), plain(font.named),
      `the pane is drawn in ${font.pane} and the stylesheet says ${font.named}`);
    assert.ok(plain(font.pane).startsWith(plain(font.embedded)),
      `the embedded face is not the first name on the pane: ${font.pane}`);
    assert.notEqual(plain(font.named), plain(font.system),
      'the two values are identical, so xterm would ignore the second one and never measure again');
    assert.ok(!/courier/i.test(font.pane), `the pane is still drawn in ${font.pane}`);
    // The device has no console, so which font the pane ended up in is a
    // question the journal answers rather than a screenshot.
    assert.match(stand.serverLog(), /"event":"font".*"embedded":true/,
      'nothing in the journal says the embedded font went on');
  });

  test('the marks the letters have not got come from the second embedded family', async () => {
    // The primary face is Droid Sans Mono — the one Android's own `monospace`
    // resolves to, which is the look this was asked to keep — and it has no box
    // drawing, no ● and no ✳ at all. Those used to fall through to a system face,
    // which is the per-machine typeface the embedded font exists to stop, so a
    // second family carries them, ordered in --mono rather than split by
    // unicode-range.
    //
    // This case used to prove the order by watching the family arrive: nothing had
    // drawn a mark, so it must not be loaded, and typing one must fetch it. That
    // guard is gone as of 2026-08-27, when the bars were drawn in the same two
    // families — the key bar's own ↑ ↓ ← → and ⏎ are marks, so the family is asked
    // for the moment the terminal screen appears and there is no "before" left to
    // read. The order is asserted outright instead of being inferred from it, which
    // is the stronger reading anyway: what a browser has loaded says nothing about
    // which name comes first.
    await stand.open();
    await stand.attach();
    const { page } = stand;
    const plain = (v) => v.replace(/["']/g, '').replace(/\s+/g, ' ').trim();

    const named = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      return {
        mono: root.getPropertyValue('--mono'),
        embedded: root.getPropertyValue('--mono-embedded').trim(),
        marks: root.getPropertyValue('--mono-marks').trim(),
      };
    });
    assert.ok(plain(named.marks), 'the stylesheet names no --mono-marks');
    const order = plain(named.mono).split(',').map((n) => n.trim());
    assert.equal(order[0], plain(named.embedded), `--mono starts with ${order[0]}`);
    assert.equal(order[1], plain(named.marks), `the marks are not second in --mono: ${order[1]}`);
    assert.ok(order.length > 2, 'no system name is left for what neither family holds');

    // Both files really arrived, as against merely being named: a face that failed
    // to load leaves the name in the stack and the mark in the next font along.
    for (const family of [named.embedded, named.marks]) {
      await page.waitForFunction((f) => document.fonts.check(`14px ${f}`), family, { timeout: 10000 });
    }

    // And the pane draws them: box drawing, a shape, and the two the agent's TUI
    // and this page draw.
    await page.click('#term');
    await page.keyboard.type('─│┌●✳❯✓');
    await page.waitForFunction(
      () => (document.querySelector('.xterm-rows')?.textContent || '').includes('✳'));
  });

  test('the frozen copy holds more than the screen, and scrolls through it', async () => {
    // Reported from the phone as the copy window not scrolling, which is exactly
    // what it did: the frozen copy was the visible screen and nothing else, so it
    // was as tall as its own box — measured on the stand, `scrollHeight` equal to
    // `clientHeight` — and the mode could only ever copy what was already in front
    // of you. It holds what this page has drawn now, ending at the screen it was
    // entered from.
    await stand.open();
    await stand.attach();
    const { page } = stand;

    await page.click('#term');
    for (let i = 1; i <= 80; i++) await page.keyboard.type(`line ${i} of the output\n`);
    await page.waitForFunction(
      () => document.querySelector('.xterm-rows')?.textContent?.includes('line 80 of the output'));
    // The first lines are off the top of the screen, which is the whole point:
    // they are what the old copy window could not reach.
    assert.equal(
      await page.evaluate(() => document.querySelector('.xterm-rows').textContent.includes('line 2 of the output')),
      false, 'the screen still holds the early lines, so this proves nothing');

    await page.click('#select');
    await page.waitForSelector('#snapshot:not([hidden])');
    // The screen is frozen at once and the history behind it arrives a round trip
    // later — the mode opening only after that would read as a button that does
    // nothing. So the wait is for the answer, not for the mode.
    await page.waitForFunction(() => {
      const s = document.getElementById('snapshot');
      return s.scrollHeight > s.clientHeight;
    }, null, { timeout: 5000 });
    const pre = await page.evaluate(() => {
      const s = document.getElementById('snapshot');
      return {
        over: s.scrollHeight > s.clientHeight,
        atEnd: s.scrollHeight - s.clientHeight - s.scrollTop < 2,
        early: s.textContent.includes('line 2 of the output'),
        last: s.textContent.includes('line 80 of the output'),
      };
    });
    assert.equal(pre.over, true, 'the copy window is still exactly as tall as its own box');
    assert.equal(pre.early, true, 'what scrolled off the screen is not in the copy');
    assert.equal(pre.last, true, 'the screen it was entered from is not in the copy');
    // Opened at the end, where the mode was entered from: what is wanted is
    // usually in front of you, and everything before it is a drag away.
    assert.equal(pre.atEnd, true, 'the copy window opened somewhere in the middle of the history');

    // And nothing floats over it: both would take drags from the one gesture this
    // mode has — the stack in the corner, the rail down the right edge.
    assert.equal(await page.locator('#pager').isHidden(), true, 'the pager stayed over the frozen copy');
    assert.equal(await page.locator('#scrollbar').isHidden(), true, 'the rail stayed over the frozen copy');
    await page.click('#sel-done');
    await page.waitForSelector('#snapshot', { state: 'hidden' });
  });

  test('copy puts the selection in the clipboard and lets go of the screen', async () => {
    await stand.open();
    await stand.attach();
    const { page } = stand;

    // Something to select: the test session runs `cat`, so what is typed
    // comes back on the screen.
    await page.click('#term');
    await page.keyboard.type('hello from the terminal');
    await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent?.includes('hello from the terminal'));
    await page.click('#select');
    await page.waitForSelector('#snapshot:not([hidden])');

    // Select the frozen text the way a finger would: over the <pre>.
    await page.evaluate(() => {
      const pre = document.getElementById('snapshot');
      const range = document.createRange();
      range.selectNodeContents(pre);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    });

    await page.click('#copy');

    const clip = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(clip.includes('hello from the terminal'), `clipboard holds ${JSON.stringify(clip)}`);

    // The hang: selection mode stayed on, the frozen screen kept covering the
    // terminal, and no tap could bring the keyboard back.
    assert.ok(await page.locator('#snapshot').isHidden(), 'the frozen screen stayed up after Copy');
    const focused = await page.evaluate(() => document.activeElement && document.activeElement.tagName);
    assert.equal(focused, 'TEXTAREA', `focus went to ${focused} instead of the terminal`);
  });

  test('the copy stops at the edge of the frozen copy', async () => {
    // Reported as the clipboard taking more than was selected. A document
    // selection does not stop at an element, and the copy window opens at its own
    // bottom edge — which is where the last line is, and where a handle dragged
    // downwards ends up. Measured on the stand against the old code: two lines
    // selected at the end of the frozen copy came back with
    // `\n📋 Copy\n✕ Done\n✂\n📥 Paste\n📎\n💬` after them, the labels of the bars
    // a thumb is covering while it drags.
    await stand.open();
    await stand.attach();
    const { page } = stand;

    await page.click('#term');
    for (let i = 1; i <= 6; i++) await page.keyboard.type(`row ${i} of the output\n`);
    await page.waitForFunction(
      () => document.querySelector('.xterm-rows')?.textContent?.includes('row 6 of the output'));
    await page.click('#select');
    await page.waitForSelector('#snapshot:not([hidden])');
    // The mode opens on the screen it froze and the host's answer replaces it a
    // round trip later. Measuring in between measures a copy window about to be
    // redrawn — which is what `data-from` is there to wait on.
    await page.waitForSelector('#snapshot[data-from="host"]', { timeout: 5000 });

    // Anchored in the frozen copy and dragged past its end, which is one notch of
    // a handle away from what everybody does.
    const want = await page.evaluate(() => {
      const pre = document.getElementById('snapshot');
      const at = pre.textContent.indexOf('row 6 of the output');
      const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
      let seen = 0, node = null, offset = 0;
      while (walker.nextNode()) {
        const n = walker.currentNode;
        if (seen + n.length > at) { node = n; offset = at - seen; break; }
        seen += n.length;
      }
      const inside = document.createRange();
      inside.selectNodeContents(pre);
      const range = document.createRange();
      range.setStart(node, offset);
      range.setEnd(document.body, document.body.childNodes.length);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      // What the frozen copy holds from there on: the whole of what a copy may take.
      const ours = document.createRange();
      ours.setStart(node, offset);
      ours.setEnd(inside.endContainer, inside.endOffset);
      return { ours: ours.toString(), whole: String(sel) };
    });
    assert.ok(want.whole.length > want.ours.length,
      'the selection did not reach outside the frozen copy, so this proves nothing');

    await page.click('#copy');
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(clip, want.ours, `clipboard holds ${JSON.stringify(clip)}`);
    assert.ok(!/Paste|Done/.test(clip), `the bars came with it: ${JSON.stringify(clip)}`);
  });

  test('a long press picks a paragraph, and another drops it', async () => {
    // Dragging Android's own handles through a copy window 2000 lines deep is the
    // least precise gesture on this page. A paragraph is picked whole, marked
    // where it stands, and cannot grow behind your back: additive by a press
    // somewhere else, subtractive by a press on what is already marked.
    //
    // Driven through the browser's own touch input, because a hold is a duration
    // and synthetic events have no clock.
    await stand.open();
    await stand.attach();
    const { page } = stand;

    // Three paragraphs: the stand's session runs `cat`, so each line typed comes
    // back under itself and a bare Enter leaves a blank line between blocks.
    //
    // The leading Enter is what makes them three. The tests before this one left
    // the pane full of output with no blank line at the end of it, so `alpha one`
    // continued a paragraph a hundred lines tall whose first line box is off the
    // top of the screen — and a press aimed at that landed outside the copy window
    // and picked nothing, which is exactly what a paragraph is defined not to do.
    await page.click('#term');
    await page.keyboard.type('\nalpha one\nalpha two\n\nbeta only\n\ngamma last\n');
    await page.waitForFunction(
      () => document.querySelector('.xterm-rows')?.textContent?.includes('gamma last'));
    await page.click('#select');
    await page.waitForSelector('#snapshot:not([hidden])');
    // On the host's answer, not on the paragraphs: a pick made before it lands is
    // a pick on a text about to be replaced, and the test would be racing it.
    await page.waitForSelector('#snapshot[data-from="host"]', { timeout: 5000 });
    await page.waitForFunction(
      () => document.querySelectorAll('#snapshot .para').length >= 3, null, { timeout: 5000 });

    const cdp = await page.context().newCDPSession(page);
    // The first line box of the paragraph holding a word, near its left edge: the
    // room to the right of a short line belongs to the <pre>, not to the span.
    const press = async (word) => {
      const at = await page.evaluate((w) => {
        const el = [...document.querySelectorAll('#snapshot .para')].find((e) => e.textContent.includes(w));
        if (!el) return null;
        el.scrollIntoView({ block: 'center' });
        const r = el.getClientRects()[0];
        const box = document.getElementById('snapshot').getBoundingClientRect();
        const x = Math.round(r.x + 4);
        const y = Math.round(r.y + r.height / 2);
        // A press outside the copy window picks nothing and says nothing, which
        // reads as the gesture not working at all.
        const inside = x > box.left && x < box.right && y > box.top && y < box.bottom;
        const under = document.elementFromPoint(x, y);
        return { x, y, inside, on: under ? under.className : null, para: !!under && under.classList.contains('para') };
      }, word);
      assert.ok(at, `no paragraph holds ${word}`);
      assert.ok(at.inside && at.para, `the press aimed at ${JSON.stringify(at)}`);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
      // PARA_HOLD is 400ms; the wait is longer because a loaded box fires a timer
      // late, and a press that was not held is a different gesture.
      await page.waitForTimeout(700);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(100);
    };
    // The first two words of each picked paragraph: a paragraph is one line now —
    // the pane's own wraps are joined back — so the line itself is the whole block.
    const marked = () => page.evaluate(
      () => [...document.querySelectorAll('#snapshot .para.picked')]
        .map((e) => e.textContent.trim().split(/\s+/).slice(0, 2).join(' ')));

    await press('alpha one');
    assert.deepEqual(await marked(), ['alpha one'], 'the long press picked nothing');
    // The click a long press ends in must not be taken for a tap: that is the way
    // out of the mode, and it would leave with the pick.
    assert.ok(await page.locator('#snapshot').isVisible(), 'the long press left selection mode');

    await press('gamma last');
    assert.deepEqual(await marked(), ['alpha one', 'gamma last'], 'a second press did not add');

    await press('gamma last');
    assert.deepEqual(await marked(), ['alpha one'], 'a press on a picked paragraph did not drop it');

    await press('beta only');
    // Screen order, not the order they were tapped.
    assert.deepEqual(await marked(), ['alpha one', 'beta only'], 'the picks are not in screen order');

    await page.click('#copy');
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(clip.includes('alpha one') && clip.includes('alpha two') && clip.includes('beta only'),
      `clipboard holds ${JSON.stringify(clip)}`);
    assert.ok(!clip.includes('gamma last'), `the paragraph that was dropped came too: ${JSON.stringify(clip)}`);
    // A blank line between them, which is what separated them on screen, and
    // nothing after the last one — this text is pasted into a shell as often as
    // into a message.
    assert.ok(clip.includes('\n\nbeta only'), `the blank line between them is gone: ${JSON.stringify(clip)}`);
    assert.equal(clip, clip.trimEnd(), 'the copy ends in a newline nobody typed');
  });

  test('a double tap takes a line out of a paragraph, and again the word in it', async () => {
    // Less than a paragraph had no gesture at all: on Android the word comes from a
    // long press, and this mode has taken that one for the pick. So the double tap —
    // which selects nothing on a phone and cannot zoom a `width=device-width` page —
    // does it here, and the selection is the page's own rather than the platform's.
    await stand.open();
    await stand.attach();
    const { page } = stand;

    // Three lines with no blank between them are one paragraph, and the middle one
    // is what the gesture has to be able to take out of it.
    await page.click('#term');
    await page.keyboard.type('\nalpha_one alpha_two\nbeta_two gamma_three\ndelta_four\n');
    await page.waitForFunction(
      () => document.querySelector('.xterm-rows')?.textContent?.includes('delta_four'));

    await page.click('#select');
    await page.waitForSelector('#snapshot:not([hidden])');
    await page.waitForSelector('#snapshot[data-from="host"]', { timeout: 5000 });
    const line = 'beta_two gamma_three';
    await page.waitForFunction(
      (w) => [...document.querySelectorAll('#snapshot .para')].some((e) => e.textContent.includes(w)),
      line, { timeout: 5000 });

    // Aimed by the range of the line itself rather than by a line box: the stand's
    // pane echoes what is typed and then prints it again, so which box is which is
    // not something to count on.
    const at = await page.evaluate((want) => {
      const el = [...document.querySelectorAll('#snapshot .para')].find((e) => e.textContent.includes(want));
      el.scrollIntoView({ block: 'center' });
      const node = el.firstChild;
      const i = node.textContent.indexOf(want);
      const r = document.createRange();
      r.setStart(node, i);
      r.setEnd(node, i + want.length);
      const box = r.getClientRects()[0];
      return { x: Math.round(box.x + 3), y: Math.round(box.y + box.height / 2) };
    }, line);

    const cdp = await page.context().newCDPSession(page);
    const tap = async () => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
      await page.waitForTimeout(50);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(80);
    };
    const held = () => page.evaluate(() => window.getSelection().toString());

    // One tap does nothing at all — which is what makes a pair safe at any speed a
    // thumb manages, and what two releases got wrong by making it the way out.
    await tap();
    assert.ok(await page.locator('#snapshot').isVisible(), 'a single tap left the copy mode');
    assert.equal(await held(), '', 'a single tap selected something');

    await tap();
    assert.equal(await held(), line, 'the double tap did not take the line');

    // The same place again asks for less of it. The pause is what makes the next two
    // taps a pair of their own: inside the window every further tap is a second one,
    // so tapping on without stopping cycles the grain rather than holding it.
    await page.waitForTimeout(600);
    await tap();
    await tap();
    assert.equal(await held(), 'beta_two', 'the second double tap did not narrow to the word');

    // One highlight for one question: a selection is drawn in the same colour a
    // pick is, both taken from `--marked`. Two kinds of highlight in one window
    // were reported as exactly that, the browser's own teal being the second.
    const paint = await page.evaluate(() => {
      const el = document.querySelector('#snapshot .para');
      const sel = getComputedStyle(document.getElementById('snapshot'), '::selection').backgroundColor;
      el.classList.add('picked');
      const pick = getComputedStyle(el).backgroundColor;
      el.classList.remove('picked');
      return { sel, pick };
    });
    assert.equal(paint.sel, paint.pick, `the selection and the pick are drawn differently: ${JSON.stringify(paint)}`);

    // And Copy hands over what is highlighted, the picks being out of the way.
    await page.click('#copy');
    assert.equal((await page.evaluate(() => navigator.clipboard.readText())).trim(), 'beta_two');
  });

  test('a tap on the room around the text is the way out', async () => {
    await stand.open();
    await stand.attach();
    const { page } = stand;

    await page.click('#term');
    await page.keyboard.type('\nshort line\n');
    await page.waitForFunction(
      () => document.querySelector('.xterm-rows')?.textContent?.includes('short line'));
    await page.click('#select');
    await page.waitForSelector('#snapshot[data-from="host"]', { timeout: 5000 });

    // The room to the right of a short line belongs to the <pre>, not to the span.
    const at = await page.evaluate(() => {
      const el = [...document.querySelectorAll('#snapshot .para')].find((e) => e.textContent.includes('short line'));
      el.scrollIntoView({ block: 'center' });
      const r = el.getClientRects()[0];
      const box = document.getElementById('snapshot').getBoundingClientRect();
      const x = Math.round(Math.min(r.right + 40, box.right - 30));
      const y = Math.round(r.y + r.height / 2);
      return { x, y, onPara: !!document.elementFromPoint(x, y)?.classList?.contains('para') };
    });
    assert.equal(at.onPara, false, `the tap aimed at a paragraph after all: ${JSON.stringify(at)}`);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
    await page.waitForTimeout(50);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForSelector('#snapshot', { state: 'hidden', timeout: 5000 });
  });

  test('a mouse drag that ends past the line keeps the mode and the selection', async () => {
    // Reported as "the selection ends with the mode closed and nothing copied" for a
    // drag taken to the end of a line: the release lands in the room beside the text,
    // and the browser sends the click to what both ends share — the <pre> itself.
    await stand.open();
    await stand.attach();
    const { page } = stand;

    await page.click('#term');
    await page.keyboard.type('\ndrag past me\n');
    await page.waitForFunction(
      () => document.querySelector('.xterm-rows')?.textContent?.includes('drag past me'));
    await page.click('#select');
    await page.waitForSelector('#snapshot[data-from="host"]', { timeout: 5000 });

    const at = await page.evaluate(() => {
      const el = [...document.querySelectorAll('#snapshot .para')].find((e) => e.textContent.includes('drag past me'));
      el.scrollIntoView({ block: 'center' });
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.textContent.indexOf('drag past me');
        if (i < 0) continue;
        range.setStart(n, i);
        range.setEnd(n, i + 'drag past me'.length);
        const r = range.getBoundingClientRect();
        const box = document.getElementById('snapshot').getBoundingClientRect();
        const y = Math.round(r.y + r.height / 2);
        const x = Math.round(Math.min(r.right + 40, box.right - 30));
        return { x0: Math.round(r.left + 1), x, y, onPara: !!document.elementFromPoint(x, y)?.closest?.('.para') };
      }
      return null;
    });
    assert.ok(at, 'the line is not in one text node');
    assert.equal(at.onPara, false, `the drag does not end in the room beside the text: ${JSON.stringify(at)}`);
    await page.mouse.move(at.x0, at.y);
    await page.mouse.down();
    for (let x = at.x0; x < at.x; x += 10) await page.mouse.move(x, at.y);
    await page.mouse.move(at.x, at.y);
    await page.mouse.up();
    await page.waitForTimeout(200);

    assert.ok(await page.locator('#snapshot').isVisible(), 'the drag closed the copy mode');
    assert.match(await page.evaluate(() => String(window.getSelection())), /^drag past me/);
    await page.click('#copy');
    assert.match((await page.evaluate(() => navigator.clipboard.readText())), /^drag past me/);
  });

  test('the Markdown the pane drew is in the copy, not the drawing of it', async () => {
    // Reported as the copy losing Markdown, and that is what it was: what the agent
    // wrote as `**слово**` reaches the pane as an attribute and left the clipboard
    // as a bare word. tmux hands the attributes back when asked (`capture-pane -e`)
    // and the page reads two of them into text — bold and the light blue an inline
    // code span is drawn in.
    //
    // End to end on purpose: a real pane carrying real attributes, the server's own
    // capture, and the page's own converter. The unit tests cover the shapes off the
    // live panes; what this one proves is that the flag, the frame and the page meet.
    await stand.open();
    await stand.attach();
    const { page } = stand;

    // The pane runs `cat`, so bytes sent to it are echoed and the terminal applies
    // them: this is the only way to get styled text onto the stand's pane.
    const styled = '\x1b[1mважное\x1b[0m \x1b[1mслово\x1b[0m и \x1b[38;5;153mmake\x1b[39m \x1b[38;5;153mcheck\x1b[39m тут';
    stand.tmux(['send-keys', '-t', 'demo', '-l', styled]);
    stand.tmux(['send-keys', '-t', 'demo', 'Enter']);
    // And the one header level a pane carries: `#` is drawn bold+italic+underlined
    // (`1;3;4`), measured off this program's own pane. `##` and `###` are bold and
    // stay bold, so the underline is the whole of the level.
    stand.tmux(['send-keys', '-t', 'demo', '-l', '\x1b[1;3;4mЗаголовок первого уровня\x1b[0m']);
    stand.tmux(['send-keys', '-t', 'demo', 'Enter']);
    await page.waitForFunction(
      () => document.querySelector('.xterm-rows')?.textContent?.includes('Заголовок первого уровня'),
      null, { timeout: 5000 });

    await page.click('#select');
    await page.waitForSelector('#snapshot[data-from="host"]', { timeout: 5000 });
    const shown = await page.evaluate(() => document.getElementById('snapshot').textContent);
    // One pair of marks around the pair of words, and one pair of backticks around
    // the command: the renderer sets the attribute per word, and the page joins the
    // neighbours back into the span they came from.
    assert.ok(shown.includes('**важное слово** и `make check` тут'),
      `the copy window holds ${JSON.stringify(shown.slice(-160))}`);
    assert.ok(shown.includes('# Заголовок первого уровня'),
      `the underlined line is not a header: ${JSON.stringify(shown.slice(-200))}`);
    // And no escape sequence reached the text a person selects.
    assert.ok(!shown.includes('\x1b'), 'the escapes are on screen instead of the marks');

    // What is copied is what is shown — the same string, so a pick and a selection
    // cannot disagree about it.
    await page.evaluate(() => {
      const pre = document.getElementById('snapshot');
      const range = document.createRange();
      range.selectNodeContents(pre);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await page.click('#copy');
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(clip.includes('**важное слово** и `make check` тут'),
      `clipboard holds ${JSON.stringify(clip.slice(-160))}`);
  });

  test('a box table in the copy is a Markdown table', async () => {
    // The agent's table reaches the pane as `┌┬┐ │ ├┼┤ └┴┘`, and a copy of the
    // drawing is a wall of box glyphs. End to end: a real box printed to the pane,
    // the server's own capture, the page's own converter.
    //
    // In a session of its own with the tty echo off — the shared `cat` echoes what
    // is typed and then prints it again, so a box drawn into it comes out doubled:
    // every border and every row twice over, which is a stand artifact and not
    // anything an agent does. Echo off, `cat` prints the box once.
    stand.tmux(['new-session', '-d', '-s', 'tbl', 'sh', '-c', 'stty -echo; exec cat']);
    await stand.open();
    await stand.attach('tbl');
    const { page } = stand;

    // The third column carries its room in front of the numbers, which is the only
    // trace a rendered table keeps of `---:`.
    const table = [
      '┌────────────┬──────────┬────────┐',
      '│ Приложение │  Время   │  Штук  │',
      '├────────────┼──────────┼────────┤',
      '│ Советские  │ 8.5 мин  │    98  │',
      '│ мультики   │          │        │',
      '├────────────┼──────────┼────────┤',
      '│ BSPlayer   │ 0.8 мин  │   240  │',
      '└────────────┴──────────┴────────┘',
    ];
    // One write with the newlines in it: cat prints the box once, unechoed.
    stand.tmux(['send-keys', '-t', 'tbl', '-l', table.join('\n') + '\n']);
    await page.waitForFunction(
      () => document.querySelector('.xterm-rows')?.textContent?.includes('BSPlayer'),
      null, { timeout: 5000 });

    await page.click('#select');
    await page.waitForSelector('#snapshot[data-from="host"]', { timeout: 5000 });
    const shown = await page.evaluate(() => document.getElementById('snapshot').textContent);
    assert.ok(shown.includes('| Приложение | Время | Штук |'), `no header row: ${JSON.stringify(shown.slice(-300))}`);
    // And the alignment the padding carried: left, left, right.
    assert.ok(shown.includes('| --- | --- | ---: |'), `no separator row: ${JSON.stringify(shown.slice(-300))}`);
    assert.ok(shown.includes('| Советские мультики | 8.5 мин | 98 |'),
      `the wrapped cell was not joined: ${JSON.stringify(shown.slice(-300))}`);
    assert.ok(!shown.includes('┌') && !shown.includes('│'),
      `box glyphs reached the copy: ${JSON.stringify(shown.slice(-260))}`);
  });

  test('the browser is refused a selection before its own long press, and a tap keeps the picks', async () => {
    // Reported from the phone: the first long press marks a paragraph, the second
    // selects a word instead — handles and Android's own Копировать/Поделиться over
    // the copy window. Both halves of that are here.
    //
    // The refusal used to be done by the pick's own timer, so every way the pick
    // could fail to fire — a thumb drifting past the travel bound, a timer late on
    // a busy main thread — was a way the refusal never happened and Chrome's long
    // press at 500ms took the gesture. It has a clock of its own now, PARA_BAN at
    // 200ms, and needs nothing else to be true. The stand has no touch text
    // selection to be refused, so what is asserted is the lever: the class is on
    // well before 500ms and gone after the finger.
    await stand.open();
    await stand.attach();
    const { page } = stand;

    await page.click('#term');
    await page.keyboard.type('\nfirst block here\n\nsecond block here\n');
    await page.waitForFunction(
      () => document.querySelector('.xterm-rows')?.textContent?.includes('second block here'));
    await page.click('#select');
    await page.waitForSelector('#snapshot[data-from="host"]', { timeout: 5000 });
    await page.waitForFunction(
      () => document.querySelectorAll('#snapshot .para').length >= 2, null, { timeout: 5000 });

    const cdp = await page.context().newCDPSession(page);
    const at = await page.evaluate(() => {
      const el = [...document.querySelectorAll('#snapshot .para')].find((e) => e.textContent.includes('first block'));
      el.scrollIntoView({ block: 'center' });
      const r = el.getClientRects()[0];
      return { x: Math.round(r.x + 4), y: Math.round(r.y + r.height / 2) };
    });
    const banned = () => page.evaluate(
      () => document.getElementById('snapshot').classList.contains('holding'));

    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
    await page.waitForTimeout(320); // past PARA_BAN, short of Chrome's own 500ms
    assert.equal(await banned(), true, 'the browser could still make a selection out of this press');
    // And a drift that costs the pick must not cost the refusal: a press that
    // moved 15px and stopped is still a press the browser would answer.
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [{ x: at.x + 20, y: at.y }],
    });
    await page.waitForTimeout(50);
    assert.equal(await banned(), true, 'a drift lifted the refusal with the pick');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForFunction(
      () => !document.getElementById('snapshot').classList.contains('holding'),
      null, { timeout: 3000 });
    assert.equal(await page.locator('#snapshot .para.picked').count(), 0,
      'a press that travelled picked a paragraph anyway');

    // Now a mark, and the tap that dismisses that menu: it lands on the paragraph
    // under it, and it used to take the pick with it.
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
    await page.waitForTimeout(700);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForFunction(
      () => document.querySelectorAll('#snapshot .para.picked').length === 1, null, { timeout: 3000 });

    // A tap on text: nothing happens, the mark stays.
    const other = await page.evaluate(() => {
      const el = [...document.querySelectorAll('#snapshot .para')].find((e) => e.textContent.includes('second block'));
      const r = el.getClientRects()[0];
      return { x: Math.round(r.x + 4), y: Math.round(r.y + r.height / 2) };
    });
    await page.mouse.click(other.x, other.y);
    await page.waitForTimeout(200);
    assert.equal(await page.locator('#snapshot .para.picked').count(), 1,
      'a tap on a paragraph dropped the picks');
    assert.equal(await page.locator('#snapshot').isVisible(), true, 'a tap on a paragraph left the mode');

    // The blank room no paragraph owns is the deliberate target, and it starts over.
    const blank = await page.evaluate(() => {
      const box = document.getElementById('snapshot').getBoundingClientRect();
      return { x: Math.round(box.right - 30), y: Math.round(box.bottom - 30) };
    });
    await page.mouse.click(blank.x, blank.y);
    await page.waitForFunction(
      () => document.querySelectorAll('#snapshot .para.picked').length === 0, null, { timeout: 3000 });
    assert.equal(await page.locator('#snapshot').isVisible(), true, 'starting over left the mode as well');
  });

  test('the system copy also lets go of the screen', async () => {
    await stand.open();
    await stand.attach();
    const { page } = stand;

    // There has to be something on the frozen screen: a copy over an empty
    // selection raises no copy event at all, and the test would be measuring
    // its own emptiness.
    await page.click('#term');
    await page.keyboard.type('something to select');
    await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent?.includes('something to select'));

    await page.click('#select');
    await page.waitForSelector('#snapshot:not([hidden])');
    await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.getElementById('snapshot'));
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    });

    // Android's own selection menu offers Copy. It fires the document's copy
    // event and never touches pockterm's button — execCommand is the closest
    // a synthesised test gets to that (a pressed Control+C does not reach the
    // browser's editing command through CDP).
    await page.evaluate(() => document.execCommand('copy'));

    // state:'hidden' matters — the default waits for the element to become
    // visible, which a hidden one never does.
    await page.waitForSelector('#snapshot', { state: 'hidden', timeout: 5000 });
  });
});

describe('a mouse drag over the live pane', () => {
  let stand;
  before(async () => { stand = await startStand({ desktop: true }); });
  after(async () => { await stand.stop(); });

  test('what tmux copies on release reaches the clipboard', async () => {
    // Reported from the laptop as a drag that highlights, snaps back to the live
    // screen and leaves the clipboard as it was. The drag is tmux's (mouse on): it
    // copies on release, leaves copy-mode and hands the text over as OSC 52, which
    // the page used to drop.
    await stand.open();
    await stand.attach();
    const { page } = stand;
    await page.evaluate(() => navigator.clipboard.writeText('before the drag'));
    await page.click('#term');
    await page.keyboard.type('drag me to the clipboard');
    await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent?.includes('drag me to the clipboard'));

    // Where the words are drawn, from the row's own text.
    const box = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.xterm-rows > div')]
        .find((r) => r.textContent.includes('drag me to the clipboard'));
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const at = n.textContent.indexOf('drag me');
        if (at < 0) continue;
        range.setStart(n, at);
        range.setEnd(n, at + 'drag me'.length);
        const r = range.getBoundingClientRect();
        return { x: r.left, y: r.top + r.height / 2, w: r.width };
      }
      return null;
    });
    assert.ok(box, 'the typed words are not split across one text node');
    const y = Math.round(box.y);
    await page.mouse.move(Math.round(box.x + 2), y);
    await page.mouse.down();
    for (let x = box.x + 2; x < box.x + box.w - 2; x += 8) {
      await page.mouse.move(Math.round(x), y);
      await page.waitForTimeout(20);
    }
    await page.mouse.move(Math.round(box.x + box.w - 2), y);
    await page.mouse.up();

    await page.waitForFunction(async () => (await navigator.clipboard.readText()) !== 'before the drag',
      null, { timeout: 5000 }).catch(() => {});
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    // tmux ends the selection on the cell before the release, hence a prefix.
    assert.match(clip, /^drag m/, `clipboard holds ${JSON.stringify(clip)}; journal: ${
      (stand.serverLog().match(/\{"event":"(osc52|copy)".*/g) || ['nothing']).join(' | ')}`);
    assert.match(stand.serverLog(), /"event":"copy","how":"\w+","chars":\d+,"via":"osc52"/);
  });
});

describe('typing and deleting', () => {
  let stand;
  before(async () => { stand = await startStand(); });
  after(async () => { await stand.stop(); });

  // The reported bug is Android-only: Gboard keeps a composing region and its
  // Backspace re-commits the word into a terminal that has moved on. A desktop
  // Chromium has no IME to reproduce that with. What is checked here is that the
  // plain path is sound — if typing duplicated text, the keyboard would not be
  // the only suspect.
  //
  // The bar's own backspace was the other half of this and is gone: the
  // on-screen keyboard has one of its own, and the key went to the Ctrl latch,
  // which no on-screen keyboard offers. What that latch puts on the wire is
  // test/ui/bytes.test.mjs.
  const line = () => document.querySelector('.xterm-rows')?.textContent || '';

  test('the keyboard delete does not duplicate the word', async () => {
    await stand.open();
    await stand.attach();
    const { page } = stand;

    await page.click('#term');
    await page.keyboard.type('word');
    await page.waitForFunction(() => (document.querySelector('.xterm-rows')?.textContent || '').includes('word'));
    await page.keyboard.press('Backspace');
    await page.waitForFunction(
      () => {
        const t = document.querySelector('.xterm-rows')?.textContent || '';
        return t.includes('wor') && !t.includes('word');
      },
      null,
      { timeout: 5000 },
    );

    const seen = await page.evaluate(line);
    assert.equal((seen.match(/wor/g) || []).length, 1, `screen holds ${JSON.stringify(seen.slice(0, 80))}`);
  });
});

describe('starting and renaming sessions', () => {
  let stand;
  before(async () => { stand = await startStand({ sessions: ['demo'] }); });
  after(async () => { await stand.stop(); });

  test('a session can be started from an empty-handed phone', async () => {
    await stand.open();
    const { page } = stand;
    const before = await page.locator('#session-list li').count();

    await page.click('#new');
    await page.click('#new-menu button[data-preset="shell"]');

    // The list refreshes on its own once tmux has the session.
    await page.waitForFunction(
      (n) => document.querySelectorAll('#session-list li').length > n,
      before,
      { timeout: 8000 },
    );
  });

  test('closing a session takes its tab with it', async () => {
    // Reported as the strip at the top not being redrawn when a terminal is
    // closed. It was only ever redrawn on an attach, so a closed session kept
    // its tab, a renamed one kept its old name, and a new one showed up nowhere.
    await stand.open();
    const { page } = stand;
    const before = await page.locator('#session-list li').count();
    await page.click('#new');
    await page.click('#new-menu button[data-preset="shell"]');
    await page.waitForFunction(
      (n) => document.querySelectorAll('#session-list li').length > n, before, { timeout: 8000 });

    // Attach to the fixture, then close the one just started from the drawer.
    await stand.attach('demo');
    await page.waitForFunction(() => document.querySelectorAll('#tabs button').length >= 2, null, { timeout: 5000 });
    const tabs = await page.locator('#tabs button').count();

    await stand.tapMenu();
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('screen-sessions')).transform === 'none',
      null, { timeout: 3000 });
    const victim = page.locator('#session-list li').last();
    const name = (await victim.locator('.name').textContent()).trim();
    await victim.locator('button.close').click();
    await victim.locator('button.close').click(); // armed, then confirmed

    await page.waitForFunction(
      (n) => document.querySelectorAll('#tabs button').length < n, tabs, { timeout: 8000 });
    const left = await page.locator('#tabs button').allTextContents();
    assert.ok(!left.includes(name), `the closed session is still a tab: ${left.join(', ')}`);
  });

  test('closing takes two taps, and the first one is reversible', async () => {
    await stand.open();
    const { page } = stand;

    // Start one to close, so the test never touches the fixture session.
    const before = await page.locator('#session-list li').count();
    await page.click('#new');
    await page.click('#new-menu button[data-preset="shell"]');
    await page.waitForFunction(
      (n) => document.querySelectorAll('#session-list li').length > n, before, { timeout: 8000 });

    const victim = page.locator('#session-list li').last();
    const name = await victim.locator('.name').textContent();

    // One tap only arms it: an agent mid-task must survive a stray touch.
    await victim.locator('button.close').click();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#session-list li').count(), before + 1, 'one tap closed a session');

    await victim.locator('button.close').click();
    await page.waitForFunction(
      (n) => !Array.from(document.querySelectorAll('#session-list .name')).some((e) => e.textContent === n),
      name,
      { timeout: 8000 },
    );
  });

  test('a session can be renamed, and a bad name is refused out loud', async () => {
    await stand.open();
    const { page } = stand;

    await page.click('#session-list li:first-child button.rename');
    await page.fill('#rename-input', 'bad name');
    await page.click('#rename-save');
    // A refusal has to say why: a silent button reads as broken.
    await page.waitForFunction(
      () => /name must be/i.test(document.getElementById('toast').textContent || ''),
      null,
      { timeout: 5000 },
    );

    await page.fill('#rename-input', 'notes');
    await page.click('#rename-save');
    await page.waitForFunction(
      () => Array.from(document.querySelectorAll('#session-list .name')).some((e) => e.textContent === 'notes'),
      null,
      { timeout: 8000 },
    );
  });
});

describe('switching sessions', () => {
  let stand;
  before(async () => { stand = await startStand({ sessions: ['one', 'two'] }); });
  after(async () => { await stand.stop(); });

  test('nothing but a tap on the terminal takes focus', async () => {
    // The list is the point of this case, and it used to be four selectors long —
    // `#hide`, `#show-bars`, one bar key, one tab. The console pad shipped on
    // 2026-08-27 and raised the keyboard on every tap the next morning: "тапы по
    // новому меню опять активируют клавиатуру. и так по вкладке. вообще надо все
    // проверить". So this walks the whole surface of the terminal screen instead,
    // and a new control that is not in it is a control nobody checked.
    //
    // What is measured is the terminal's **own** field holding the focus, by
    // identity rather than by tag: the composer is a textarea too, and 💬 is
    // supposed to focus it. On Android a focused field is a keyboard — either at
    // once, or at the next thing that moves the layout, which is why the report
    // arrives as "sometimes".
    await stand.open();
    await stand.attach('one');
    const { page } = stand;
    const onPane = () => page.evaluate(() =>
      document.activeElement === document.querySelector('.xterm-helper-textarea'));
    const drop = () => page.evaluate(() => document.activeElement && document.activeElement.blur());

    // Each entry is a tap and what it leaves behind: the ones that open something
    // are followed by the tap that closes it, because the closing tap is a control
    // too — `cmd-hide` was named in the journal beside `cmds`.
    const taps = [
      // The console pad: its opener, a command, and the ▴ that leaves it.
      '#cmds', '#cmdpad button[data-cmd="pwd"]',
      '#cmds', '#cmd-hide',
      // The key bar, including the latch and the pad it opens.
      '[data-key="esc"]', '[data-key="up"]', '[data-key="tab"]', '[data-key="ctrl-o"]',
      '#keybar [data-mod="ctrl"]', '#ctrlpad [data-ctrl="a"]',
      // Hiding the bars and coming back.
      '#hide', '#show-bars',
      // The strip.
      '#tabs button:not(.active)',
      // The clip's own popup, opened from the row that also carries ✂ and 💬.
      '#pick', '#menu-scrim',
      // Selection mode, and the way out of it.
      '#select', '#sel-done',
    ];
    for (const sel of taps) {
      await drop();
      await page.click(sel);
      await page.waitForTimeout(200);
      assert.equal(await onPane(), false, `${sel} left the pane's field holding the focus`);
    }

    // The pager is inside #term like the pad, and it fades a few seconds after the
    // last touch on the pane — untouchable while faded, on purpose — so it is woken
    // the way a thumb wakes it. That tap is the one control here that is *supposed*
    // to take the focus, which is why it is not in the list above.
    await page.click('#term');
    await drop();
    await page.click('#page-up');
    await page.waitForTimeout(200);
    assert.equal(await onPane(), false, '#page-up left the pane\'s field holding the focus');
    // ⇩ is not here: it only exists once the pane has history, which the stand's
    // `cat` never produces. Its own focus rule has its own case in scroll.test.mjs —
    // it is where this whole area was reported from.

    // And the one control that is about typing does take a field — the composer's,
    // not the pane's. Both halves matter: 💬 opening nothing is a keyboard that
    // never comes for someone who asked, and 💬 focusing the pane instead would put
    // the keys through to tmux behind the message being written.
    await drop();
    await page.click('#mode');
    await page.waitForTimeout(200);
    assert.equal(await onPane(), false, '💬 focused the pane rather than the composer');
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id),
      'prompt', '💬 opened no field to type into');
    // Back to the keys, for whatever runs after this: 💬 is a toggle.
    await page.click('#mode');
    await page.waitForSelector('#keybar', { state: 'visible' });
  });

  test('a switch leaves the keyboard as it found it', async () => {
    await stand.open();
    await stand.attach('one');
    const { page } = stand;

    // Not typing: nothing focused, so nothing should raise the keyboard.
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.click('#tabs button:not(.active)');
    await page.waitForTimeout(400);
    let focused = await page.evaluate(() => document.activeElement && document.activeElement.tagName);
    assert.notEqual(focused, 'TEXTAREA', 'the switch grabbed focus and would raise the keyboard');

    // Typing: focus stays where it was, without anyone restoring it — the
    // switch must not call focus() at all. On Android focus survives the
    // keyboard being dismissed, so "restoring" it there raises the keyboard
    // for someone who had just put it away.
    await page.click('#term');
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'TEXTAREA');
    await page.click('#tabs button:not(.active)');
    await page.waitForTimeout(400);
    focused = await page.evaluate(() => document.activeElement && document.activeElement.tagName);
    assert.equal(focused, 'TEXTAREA', 'the switch dropped focus and the keyboard would close');
  });

  test('leaving the app with the keyboard up gives the focus up', async () => {
    // Reported 2026-11-10 as «при возврате в покткрм открывается клавиатура.
    // не должна сама». Leaving the app hides the keyboard without taking the
    // focus from the field, and coming back moves the layout — the refit on
    // becoming visible among the movers — which on Android raises a keyboard
    // again for whatever holds it. The journal read it as eleven `kb up` lines
    // in three minutes with `after:"BUTTON"` and a growing `ms`: no press
    // between them, only returns to the app.
    //
    // So the page gives the focus up on its way *out* (`releaseBackFromApp`),
    // at the moment the app itself is going: by then the system has already
    // taken the keyboard down, so the release's own bound — never while the
    // keyboard is measured up, its owner is typing — stands down on its own,
    // and a key pressed to read keeps the field's focus through the keyboard
    // going down, which five tests above assert from the other side.
    // The other bounds are `releaseForBarKey`'s — a composition open, a word
    // the field has not handed over — so nothing in flight is wiped.
    //
    // The keyboard being down is played by the viewport and waited for on
    // `data-kb`, as for the key bar: a page that never saw a keyboard is
    // outside this rule. Going out is played the way the poll-stop tests play
    // it, by the event itself — headless Chromium has no backgrounded page to
    // offer.
    await stand.open();
    await stand.attach('one');
    const { page } = stand;
    const holdsFocus = () => page.evaluate(
      () => document.activeElement === document.querySelector('.xterm-helper-textarea'));

    // The state the report was made from: the keyboard has been up (the field
    // holds the focus, and the page knows the device has one), and is down
    // now — the back gesture took it, the focus stayed.
    await page.click('#term');
    await page.setViewportSize({ width: 390, height: 420 });
    await page.waitForFunction(() => document.documentElement.dataset.kb === '1', null, { timeout: 5000 });
    await page.setViewportSize({ width: 390, height: 780 });
    await page.waitForFunction(() => document.documentElement.dataset.kb === '0', null, { timeout: 5000 });
    assert.equal(await holdsFocus(), true, 'the field had already lost the focus, so this proves nothing');

    // Leaving the app: the field must let go, or the return raises the
    // keyboard over a page nobody is typing into.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    assert.equal(await holdsFocus(), false,
      'the field kept the focus on the way out, which on Android is the keyboard coming back on the return');

    // Coming back is only the event here, but it is the refit in it that
    // costs: the focus must still be gone after it.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(200);
    assert.equal(await holdsFocus(), false,
      'the return gave the focus back, and the keyboard would come up with it');

    // And a word in flight is the keyboard's still: the release stands down
    // when the field is holding text, so a blur cannot wipe a word xterm has
    // not read yet (see endEditByBlur for what that costs).
    await page.click('#term');
    await page.setViewportSize({ width: 390, height: 420 });
    await page.waitForFunction(() => document.documentElement.dataset.kb === '1', null, { timeout: 5000 });
    await page.evaluate(() => {
      const field = document.querySelector('.xterm-helper-textarea');
      field.value = 'word';
    });
    await page.setViewportSize({ width: 390, height: 780 });
    await page.waitForFunction(() => document.documentElement.dataset.kb === '0', null, { timeout: 5000 });
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    assert.equal(await holdsFocus(), true,
      'the release took the focus from a field still holding a word, and the word would go nowhere');
    await page.evaluate(() => {
      const field = document.querySelector('.xterm-helper-textarea');
      field.value = '';
      Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
  });
});

describe('the key bar', () => {
  let stand;
  before(async () => { stand = await startStand(); });
  after(async () => { await stand.stop(); });

  const box = (page, sel) => page.locator(sel).boundingBox();

  test('the bar is laid out as asked: cross in the middle, pairs in columns', async () => {
    await stand.open();
    await stand.attach();
    const { page } = stand;

    const at = async (sel) => box(page, sel);
    const esc = await at('[data-key="esc"]');
    const up = await at('[data-key="up"]');
    const down = await at('[data-key="down"]');
    const left = await at('[data-key="left"]');
    const right = await at('[data-key="right"]');
    const stop = await at('[data-key="ctrl-c"]');
    const unfold = await at('[data-key="ctrl-o"]');
    const tab = await at('[data-key="tab"]');
    const ctrl = await at('[data-mod="ctrl"]');
    const altEnter = await at('[data-key="alt-enter"]');
    const enter = await at('[data-key="enter"]');
    const hide = await at('#hide');

    const sameColumn = (a, b, what) => {
      assert.ok(Math.abs(a.x - b.x) < 2, `${what} are not in one column`);
      assert.ok(a.y < b.y, `${what} are in the wrong order`);
    };

    // Escape holds the top-left corner, Tab sits under it, ^C beside it.
    assert.ok(esc.x < stop.x && esc.y < tab.y, 'escape is not the top-left key');
    sameColumn(esc, tab, 'escape and Tab');
    assert.ok(Math.abs(esc.y - stop.y) < 2, '^C is not beside escape');

    // The arrows keep their cross, a column to the right of those two.
    sameColumn(up, down, 'up and down');
    assert.ok(left.x < down.x, 'left is not to the left of down');
    assert.ok(right.x > down.x, 'right is not to the right of down');
    assert.ok(stop.x < up.x && tab.x < left.x, 'the arrows are not right of Esc and ^C');

    // The pairs, each asked for by name: Ctrl over the arrow that ends the
    // cross — it took the backspace's place, the keyboard having one of its own
    // and no ^R at all — the two enters, and ^O over the hide toggle, in the
    // cell ✓ (accept) held until 2026-08-19.
    sameColumn(ctrl, right, 'Ctrl and the right arrow');
    sameColumn(altEnter, enter, 'alt+enter and enter');
    sameColumn(unfold, hide, '^O and hide');

    // The forward delete gave its key to ^O, and the backspace gave its own to
    // Ctrl: neither is a key this bar carries any more.
    assert.equal(await page.locator('#keybar [data-key="delete"]').count(), 0);
    assert.equal(await page.locator('#keybar [data-key="backspace"]').count(), 0);
  });

  test('^O took accept\'s cell, and the macro stayed in prompt mode', async () => {
    await stand.open();
    await stand.attach();
    const { page } = stand;
    // ✓ is a right arrow and an Enter — two keys this bar already carries — and
    // ^O is a byte nothing else on a phone can send. So the key bar has one ^O
    // and no ✓; the quick row above the composer still has the macro, which is
    // where a bar with room for two wide buttons can afford it.
    assert.equal(await page.locator('#keybar [data-key="ctrl-o"]').count(), 1);
    assert.equal(await page.locator('#keybar [data-macro="accept"]').count(), 0);
    assert.equal(await page.locator('#quickbar [data-macro="accept"]').count(), 1);
  });

  test('tab has a button again, shift-tab does not', async () => {
    await stand.open();
    await stand.attach();
    const { page } = stand;
    // It was dropped as a key "an agent conversation does not use", and that was
    // a guess: the agent's own input completes a path with it, and the
    // on-screen keyboard has no Tab at all — which is the question every key on
    // this bar has to answer.
    assert.equal(await page.locator('#keybar [data-key="tab"]').count(), 1);
    assert.equal(await page.locator('[data-key="shift-tab"]').count(), 0);
  });

  test('one tap hides every bar, one brings them back', async () => {
    await stand.open();
    await stand.attach();
    const { page } = stand;

    await page.click('#hide');
    for (const sel of ['#keybar', '#modebar']) {
      assert.ok(await page.locator(sel).isHidden(), `${sel} stayed on screen`);
    }
    // Something has to bring them back, or the only way out is a reload.
    await page.click('#show-bars');
    assert.ok(await page.locator('#keybar').isVisible(), 'the bars did not come back');
  });

  test('the bottom bar reads as a third row of the key bar', async () => {
    await stand.open();
    await stand.attach();
    const { page } = stand;
    // Two bars stacked, each with its own padding, left 12px between the keys and
    // Paste against 4px between the key rows — read on the screen as two rows and
    // a separate one under them. The space under the last key row is the grid's
    // own gap and no more.
    const gaps = await page.evaluate(() => {
      const keys = [...document.querySelectorAll('#keybar button')].map((b) => b.getBoundingClientRect());
      const tops = [...new Set(keys.map((r) => r.top))].sort((a, b) => a - b);
      const row = (t) => keys.find((r) => r.top === t);
      const paste = document.getElementById('paste').getBoundingClientRect();
      return {
        between: tops.length > 1 ? tops[1] - row(tops[0]).bottom : null,
        below: paste.top - row(tops[tops.length - 1]).bottom,
      };
    });
    assert.ok(gaps.between !== null, 'the key bar is not two rows at this size');
    assert.ok(Math.abs(gaps.below - gaps.between) < 1,
      `Paste sits ${gaps.below}px under the keys, the key rows ${gaps.between}px apart`);
  });

  test('the bottom row is six keys the size of the ones above it', async () => {
    await stand.open();
    await stand.attach();
    const { page } = stand;
    // Paste used to stretch across whatever ✂ 📎 💬 left it, and the row read as a
    // different bar under the key grid. Asked for as six buttons of one size, in
    // this order, with Paste down to its icon so it fits a sixth of a phone.
    const row = await page.evaluate(() => {
      const box = (b) => b.getBoundingClientRect();
      const keys = [...document.querySelectorAll('#keybar button')].map(box);
      const cells = [...document.querySelectorAll('#modebar > button')].filter((b) => !b.hidden);
      return {
        names: cells.map((b) => b.id || b.dataset.key),
        widths: cells.map((b) => box(b).width),
        lefts: cells.map((b) => box(b).left),
        keyLefts: keys.slice(0, 6).map((r) => r.left),
        keyWidth: keys[0].width,
        tops: [...new Set(cells.map((b) => box(b).top))],
        // The words on the row against the word on the key above: End was drawn
        // smaller than Esc, three letters each (reported from the phone, v206).
        esc: getComputedStyle(document.querySelector('#keybar [data-key="esc"]')).fontSize,
        home: getComputedStyle(document.querySelector('#modebar [data-key="home"]')).fontSize,
        end: getComputedStyle(document.querySelector('#modebar [data-key="end"]')).fontSize,
      };
    });
    assert.equal(row.home, row.esc, `Home is drawn at ${row.home}, Esc at ${row.esc}`);
    assert.equal(row.end, row.esc, `End is drawn at ${row.end}, Esc at ${row.esc}`);
    assert.deepEqual(row.names, ['select', 'paste', 'home', 'end', 'pick', 'mode']);
    assert.equal(row.tops.length, 1, `the row broke into ${row.tops.length} lines`);
    for (const [i, w] of row.widths.entries()) {
      assert.ok(Math.abs(w - row.keyWidth) < 1, `${row.names[i]} is ${w}px against the keys' ${row.keyWidth}px`);
      assert.ok(Math.abs(row.lefts[i] - row.keyLefts[i]) < 1,
        `${row.names[i]} stands at ${row.lefts[i]}px, the key above it at ${row.keyLefts[i]}px`);
    }
  });

  test('the way back to the end appears only when scrolled back', async () => {
    await stand.open();
    await stand.attach();
    const { page } = stand;

    // Not scrolled: no button, because there is nowhere to come back from.
    assert.ok(await page.locator('#to-bottom').isHidden(), 'the button is up without cause');

    // The server reports the pane's copy-mode over the socket; this is the
    // same frame it sends.
    await page.evaluate(() => {
      const el = document.getElementById('to-bottom');
      el.hidden = false; // stand-in for the server frame
    });
    assert.ok(await page.locator('#to-bottom').isVisible());
    // A finger on the pane, because the stack fades a few seconds after the last
    // scrolling and this test scrolled nothing — it puts the button up by hand.
    await page.click('#term');
    await page.click('#to-bottom');
  });

  test('alt+enter is on the bar, and plain enter is elsewhere', async () => {
    await stand.open();
    await stand.attach();
    const { page } = stand;
    // The pair matters: one sends the message, the other adds a line to it,
    // and from a phone there is no other way to reach the second.
    assert.equal(await page.locator('#keybar [data-key="alt-enter"]').count(), 1);
    assert.equal(await page.locator('#keybar [data-key="enter"]').count(), 1);
  });

  test('a key gives the focus up, or the keyboard comes back over the pane', async () => {
    // Reported from the phone 2026-08-25 — the bars' own buttons opening the
    // keyboard again — and named by the page itself in the journal: four `kb up`
    // lines inside one minute, `after:"down"` and `after:"right"`, 137-243ms behind
    // the press. The keys were left as they were when ▾ and the ✂/📥/📎 row were
    // given the release, on the grounds that they take no focus. That is half the
    // rule: the terminal's field keeps the focus from whenever it was last typed
    // into, and Android raises a keyboard for whatever holds it as soon as the
    // layout moves under it — walking an agent's menu with ↓ moves it by
    // definition.
    //
    // The keyboard is played by the viewport and waited for on the page's own
    // `data-kb`, as in the answer row's test: a page that never saw one is outside
    // this rule altogether, and the viewport reads short before the page hears of
    // it.
    await stand.open();
    await stand.attach();
    const { page } = stand;
    const holdsFocus = () => page.evaluate(
      () => document.activeElement === document.querySelector('.xterm-helper-textarea'));

    await page.click('#term');
    await page.setViewportSize({ width: 390, height: 420 });
    await page.waitForFunction(() => document.documentElement.dataset.kb === '1', null, { timeout: 5000 });
    await page.setViewportSize({ width: 390, height: 780 });
    await page.waitForFunction(() => document.documentElement.dataset.kb === '0', null, { timeout: 5000 });
    assert.equal(await holdsFocus(), true, 'the field had already lost the focus, so this proves nothing');

    // The bytes are read off the socket rather than the pty: what is being asserted
    // is that the release did not cost the keystroke it was pressed for, and the
    // stand's pane answers an arrow with nothing at all.
    await page.evaluate(() => {
      window.__barKeys = [];
      if (window.__barHooked) return;
      window.__barHooked = true;
      const native = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        if (typeof data !== 'string') {
          (window.__barKeys || (window.__barKeys = [])).push(new TextDecoder().decode(data));
        }
        return native.call(this, data);
      };
    });
    await page.click('#keybar [data-key="down"]');
    await page.waitForTimeout(200);
    assert.equal(await holdsFocus(), false,
      'the key bar left the focus on the field, which on Android is the keyboard coming back');
    assert.ok((await page.evaluate(() => window.__barKeys.join(''))).includes('\x1b[B'),
      'the release cost the key it was pressed for');

    // The bound that keeps the release from paying for itself with a word: a field
    // the keyboard has left something in is the keyboard's, and xterm empties that
    // field when it loses the focus and reads it a task later (see endEditByBlur).
    await page.click('#term');
    assert.equal(await holdsFocus(), true, 'the tap on the terminal gave nothing back to type into');
    await page.evaluate(() => { document.querySelector('.xterm-helper-textarea').value = 'сло'; });
    await page.click('#keybar [data-key="esc"]');
    await page.waitForTimeout(200);
    assert.equal(await holdsFocus(), true, 'the blur took the word the keyboard was still holding');
    await page.evaluate(() => { document.querySelector('.xterm-helper-textarea').value = ''; });

    // Ctrl is the exception on this bar, and it is one on purpose: the latch is
    // spent by the next letter the keyboard types into that very field, so the
    // button that arms it must leave the focus where it is.
    await page.click('#keybar [data-mod="ctrl"]');
    await page.waitForTimeout(150);
    assert.equal(await holdsFocus(), true, 'arming Ctrl took away the field the latch is spent in');

    // And the pad it opens is not an exception: it exists for a screen with no
    // keyboard on it, so it above all must not summon one.
    await page.click('#ctrlpad button[data-ctrl="l"]');
    await page.waitForTimeout(200);
    assert.equal(await holdsFocus(), false,
      'the control pad kept the focus and would raise a keyboard over the output it was opened over');
  });
});

describe('attaching a file', () => {
  let stand;
  before(async () => { stand = await startStand(); });
  after(async () => { await stand.stop(); });

  test('the clip asks which source, and each opens the picker with its own filter', async () => {
    // One `accept` cannot ask for all of them: `image/*` opens the gallery,
    // where a document cannot be reached at all, no filter opens the file
    // manager, where a screenshot is three taps in, and `capture` opens the
    // camera instead of a chooser. So the clip opens a menu, and the picker
    // itself is opened from inside the tap on a source — a browser hands a file
    // chooser to a gesture and to nothing else.
    await stand.open();
    await stand.attach();
    const { page } = stand;

    await page.click('#pick');
    await page.waitForSelector('#attach-menu:not([hidden])');
    // Lit while it is open, like every other lever here.
    assert.equal(await page.locator('#pick.on').count(), 1);

    // The camera first, and the gallery straight after it on purpose: each
    // source carries its own file input with its own `accept`/`capture`, so a
    // source left behind by the last tap cannot open the wrong app.
    const sources = [
      ['#attach-photo', 'image/*', 'environment'],
      ['#attach-image', 'image/*', null],
      ['#attach-video', 'video/*', null],
      ['#attach-doc', '', null],
    ];
    for (const [sel, accept, capture] of sources) {
      if (await page.locator('#attach-menu[hidden]').count()) {
        await page.click('#pick');
        await page.waitForSelector('#attach-menu:not([hidden])');
      }
      // The picker is the app's business; what must hold here is that the
      // source row reaches its own input, and that input carries its pair.
      // A desktop has no camera, so `capture` is asserted as the attribute
      // and nothing more.
      const asked = await page.evaluate((where) => new Promise((resolve) => {
        const label = document.querySelector(where);
        const input = label.querySelector('input[type=file]');
        if (!input) { resolve({ accept: 'the source has no file input', capture: null }); return; }
        input.addEventListener('click', (e) => {
          e.preventDefault();
          resolve({ accept: input.accept, capture: input.getAttribute('capture') });
        }, { once: true });
        label.click();
        setTimeout(() => resolve({ accept: 'the picker never opened', capture: null }), 1000);
      }), sel);
      assert.equal(asked.accept, accept, `${sel} opened the picker with accept=${JSON.stringify(asked.accept)}`);
      assert.equal(asked.capture, capture, `${sel} opened the picker with capture=${JSON.stringify(asked.capture)}`);
      // Gone once a source has been chosen: it stands in front of the bar.
      await page.waitForSelector('#attach-menu', { state: 'hidden' });
    }

    // And a tap outside closes it having opened nothing — the scrim covers the
    // clip as well, so the button that opened the menu dismisses it too.
    await page.click('#pick');
    await page.waitForSelector('#attach-menu:not([hidden])');
    await page.click('#menu-scrim');
    await page.waitForSelector('#attach-menu', { state: 'hidden' });
    assert.equal(await page.locator('#pick.on').count(), 0);
  });

  test('a picker that hands back no file says so', async () => {
    // The first photo taken from the camera (2026-08-25) never arrived, and
    // nothing on screen or in the journal said where it stopped: an upload line
    // is written only once there is a file. A `change` carrying an empty list is
    // an answer with no file in it, and from a thumb that is indistinguishable
    // from a tap that did nothing.
    await stand.open();
    await stand.attach();
    const { page } = stand;

    await page.evaluate(() => {
      document.getElementById('toast').textContent = '';
      document.querySelector('#attach-image .pick-file').dispatchEvent(new Event('change'));
    });
    await page.waitForFunction(
      () => /nothing came back/.test(document.getElementById('toast').textContent || ''),
      null,
      { timeout: 5000 },
    );
  });

  test('a picked file is uploaded', async () => {
    await stand.open();
    await stand.attach();
    const { page } = stand;

    // A picked file goes through the same upload as a paste.
    await page.setInputFiles('#attach-image .pick-file', {
      name: 'shot.png',
      mimeType: 'image/png',
      buffer: Buffer.from(PNG_B64, 'base64'),
    });
    await page.waitForFunction(
      () => /attached/.test(document.getElementById('toast').textContent || ''),
      null,
      { timeout: 5000 },
    );
  });

  test('a picker that returns without firing change is still taken', async () => {
    // Reported from the owner's phone, 2026-12-17: on the installed PWA every
    // source opened its chooser and a file was picked, yet the page was handed
    // neither `change` nor `cancel` — `pick` in the journal and nothing after
    // it, while the share sheet worked. The selection is still readable on the
    // input when the page comes back to the foreground, and that is what the
    // return check takes.
    await stand.open();
    await stand.attach();
    const { page } = stand;

    // The chooser is the app's business; stop it opening while keeping the
    // click that arms the wait.
    await page.evaluate(() => {
      document.querySelector('#attach-image .pick-file').addEventListener('click', (e) => e.preventDefault(), { once: true });
      document.getElementById('toast').textContent = '';
    });
    await page.click('#pick');
    await page.waitForSelector('#attach-menu:not([hidden])');
    await page.click('#attach-image');
    // The 300 ms floor after the tap has to be behind us.
    await page.waitForTimeout(400);
    await page.evaluate((b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], 'silent.png', { type: 'image/png' }));
      document.querySelector('#attach-image .pick-file').files = dt.files;
      // No change event: only the page coming back to the foreground.
      window.dispatchEvent(new Event('focus'));
    }, PNG_B64);
    await page.waitForFunction(
      () => /attached/.test(document.getElementById('toast').textContent || ''),
      null,
      { timeout: 5000 },
    );
  });

  test('every attach source is a file input laid over its label, not display:none', async () => {
    // 2026-12-17: on the installed PWA (Android 10, Chrome 159) a `hidden` file
    // input opened nothing, and one moved to 1px off-screen in the layout had
    // its chooser cancelled the instant it opened. The tap must land on a real,
    // on-screen input, and the input must be the box the thumb touches.
    await stand.open();
    await stand.attach();
    const { page } = stand;
    await page.click('#pick');
    await page.waitForSelector('#attach-menu:not([hidden])');
    const state = await page.evaluate(() => [...document.querySelectorAll('#attach-menu .attach-src')].map((label) => {
      const el = label.querySelector('input[type=file]');
      const cs = getComputedStyle(el);
      const lr = label.getBoundingClientRect();
      const ir = el.getBoundingClientRect();
      const hit = document.elementFromPoint((lr.left + lr.right) / 2, (lr.top + lr.bottom) / 2);
      return {
        id: label.id,
        hidden: el.hasAttribute('hidden'),
        display: cs.display,
        covers: ir.top <= lr.top + 1 && ir.bottom >= lr.bottom - 1
          && ir.left <= lr.left + 1 && ir.right >= lr.right - 1,
        onScreen: ir.width > 0 && ir.height > 0 && ir.top >= 0 && ir.bottom <= window.innerHeight,
        hit: hit === el,
      };
    }));
    assert.equal(state.length, 4);
    for (const s of state) {
      assert.equal(s.hidden, false, `${s.id}: the input is hidden`);
      assert.notEqual(s.display, 'none', `${s.id}: the input is display:none`);
      assert.ok(s.covers, `${s.id}: the input does not cover its label`);
      assert.ok(s.onScreen, `${s.id}: the input is not on screen`);
      assert.ok(s.hit, `${s.id}: a tap on the label does not land on the input`);
    }
  });

  test('a picked video is uploaded', async () => {
    // The clip offers films as a source of their own, and this is the whole path
    // behind that button: the browser names the file, the server sniffs video
    // out of the bytes, and because video is not an image it is kept as the
    // document it is — by that name. A source whose files the store refuses
    // would be a button that always fails, which is why this is asserted here
    // and not only in the store's own tests.
    await stand.open();
    await stand.attach();
    const { page } = stand;

    // The head of an mp4 — a `ftyp` box — padded out to something with a size.
    const mp4 = Buffer.concat([
      Buffer.from([
        0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32,
        0x00, 0x00, 0x00, 0x00, 0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d,
      ]),
      Buffer.alloc(64),
    ]);
    await page.setInputFiles('#attach-video .pick-file', {
      name: 'VID_20260825_120958.mp4',
      mimeType: 'video/mp4',
      buffer: mp4,
    });
    await page.waitForFunction(
      () => /attached .*\.mp4/.test(document.getElementById('toast').textContent || ''),
      null,
      { timeout: 5000 },
    );
  });

  test('a pasted screenshot is saved and its path typed into the terminal', async () => {
    await stand.open();
    await stand.attach();
    const { page } = stand;

    await page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const file = new File([bytes], 'shot.png', { type: 'image/png' });
      const dt = new DataTransfer();
      dt.items.add(file);
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, PNG_B64);

    await page.waitForFunction(
      () => document.getElementById('toast') &&
        !document.getElementById('toast').hidden &&
        /attached/.test(document.getElementById('toast').textContent),
      null,
      { timeout: 5000 },
    );

    // Not "exactly one": the picker case in this suite uploads too. What
    // matters is that this paste added a file of its own.
    const saved = readdirSync(stand.uploads).filter((f) => f.endsWith('.png'));
    assert.ok(saved.length >= 1, `uploads holds ${JSON.stringify(saved)}`);
  });

  test('a screenshot sent from the share sheet lands in the open tab', async () => {
    // A screenshot on Android is a file in the gallery and never reaches the
    // clipboard, so 📥 found nothing to paste (2026-10-13). The app is a share
    // target instead: the system POSTs the file to /share and opens the app on
    // it. This is that POST as a navigation, the way the share sheet makes it —
    // a form rather than fetch, so the worker answers a page load and the page
    // that comes back is the one that has to find the file.
    await stand.open();
    await stand.attach();
    const { page } = stand;
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 10000 });

    await page.evaluate((b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], 'Screenshot_shared.png', { type: 'image/png' }));
      const form = document.createElement('form');
      form.method = 'POST';
      form.action = '/share';
      form.enctype = 'multipart/form-data';
      const input = document.createElement('input');
      input.type = 'file';
      input.name = 'files';
      input.files = dt.files;
      form.append(input);
      document.body.append(form);
      form.submit();
    }, PNG_B64);

    await page.waitForFunction(
      () => /attached/.test((document.getElementById('toast') || {}).textContent || ''),
      null,
      { timeout: 10000 },
    );
    assert.equal(new URL(page.url()).search, '', 'the address still asks for the shared files');
    // Typed into the pane that was open before the share, not merely uploaded.
    const pane = stand.tmux(['capture-pane', '-p', '-J', '-t', 'demo']).replace(/\s+/g, '');
    assert.ok(pane.includes(stand.uploads.replace(/\s+/g, '')),
      `the path never reached the pane:\n${pane.slice(-400)}`);
  });

  test('a share that opens a window of its own goes to the tab last open', async () => {
    // Android starts a share as a second copy of the app (2026-10-13), and a new
    // window has none of the first one's sessionStorage — the picture waited on
    // the session list for a tab to be picked. A fresh page in the same browser
    // is that window: the device's storage, nothing of the tab's.
    await stand.open();
    await stand.attach();
    const fresh = await stand.page.context().newPage();
    try {
      await fresh.goto(stand.base);
      await fresh.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 10000 });
      await fresh.evaluate((b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], 'Screenshot_window.png', { type: 'image/png' }));
        const form = document.createElement('form');
        form.method = 'POST';
        form.action = '/share';
        form.enctype = 'multipart/form-data';
        const input = document.createElement('input');
        input.type = 'file';
        input.name = 'files';
        input.files = dt.files;
        form.append(input);
        document.body.append(form);
        form.submit();
      }, PNG_B64);
      await fresh.waitForFunction(
        () => /attached/.test((document.getElementById('toast') || {}).textContent || ''),
        null,
        { timeout: 10000 },
      );
      assert.equal(await fresh.evaluate(() => document.getElementById('screen-term').hidden), false,
        'the share was left on the session list');
    } finally {
      await fresh.close();
    }
  });

  test('several screenshots picked at once arrive as one message', async () => {
    // A message about a screen is often about three of them, and one upload is
    // one request: `/api/upload` takes a body rather than a form. So a selection
    // is a request each, one after another, and the paths are typed in a single
    // write — bracketed paste is what makes that one message to the agent instead
    // of one per picture.
    await stand.open();
    await stand.attach();
    const { page } = stand;

    // The store's directory is made by the first upload, so a run of this test on
    // its own finds no directory at all — not an empty one.
    const shots = () => (existsSync(stand.uploads)
      ? readdirSync(stand.uploads).filter((f) => f.endsWith('.png')) : []);
    const before = shots().length;
    // The pane runs `cat`, so what is typed comes back on the screen and the two
    // paths can be read off it.
    await page.click('#term');
    await page.setInputFiles('#attach-image .pick-file', ['one.png', 'two.png'].map((name) => ({
      name, mimeType: 'image/png', buffer: Buffer.from(PNG_B64, 'base64'),
    })));

    await page.waitForFunction(
      () => /attached 2 files/.test(document.getElementById('toast').textContent || ''),
      null, { timeout: 15000 },
    );
    const saved = shots();
    assert.equal(saved.length, before + 2, `uploads holds ${JSON.stringify(saved)}`);

    // Both paths on the screen, and nothing typed between them: they went as one
    // write, so what the agent is handed names two files in one message.
    await page.waitForFunction(() => {
      const seen = document.querySelector('.xterm-rows')?.textContent || '';
      return (seen.match(/paste-[^\s]+\.png/g) || []).length >= 2;
    }, null, { timeout: 5000 });
    const typed = await page.evaluate(() => document.querySelector('.xterm-rows').textContent);
    const names = (typed.match(/paste-[-0-9a-zA-Z]+\.png/g) || []);
    assert.ok(names.length >= 2, `the terminal holds ${JSON.stringify(typed.slice(-160))}`);
    assert.notEqual(names[0], names[1], 'the same file was attached twice');
  });

  test('a document goes the same road, and keeps the name it was picked under', async () => {
    // The picker used to ask for `image/*`, and the store used to refuse
    // anything that did not sniff as a picture — so a spec or a log had no way
    // in at all. What a document costs that a screenshot does not is its name:
    // the bytes say nothing about whether this is a note or a Makefile.
    await stand.open();
    await stand.attach();
    const { page } = stand;

    await page.click('#term');
    await page.setInputFiles('#attach-doc .pick-file', {
      name: 'заметки по стенду.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# note\n\nbody of the note\n'),
    });
    await page.waitForFunction(
      () => /attached/.test(document.getElementById('toast').textContent || ''),
      null, { timeout: 15000 },
    );

    const saved = readdirSync(stand.uploads).filter((f) => f.endsWith('.md'));
    assert.equal(saved.length, 1, `uploads holds ${JSON.stringify(readdirSync(stand.uploads))}`);
    // The spaces are gone — the path is typed into a pane as one word — and
    // the alphabet the file was named in is not.
    assert.match(saved[0], /^paste-[-0-9]+-[0-9]+-заметки-по-стенду\.md$/);

    // The pane runs `cat`, so what was typed comes back on screen: the path is
    // what the agent is handed, and it has to be the whole of it. Read with the
    // whitespace out — the pane is 51 columns and the path is longer, so what
    // is on screen is one name across two rows.
    await page.waitForFunction((name) => {
      const seen = document.querySelector('.xterm-rows')?.textContent || '';
      return seen.replace(/\s+/g, '').includes(name);
    }, saved[0], { timeout: 5000 });
  });

  test('a batch of documents is one message, and a picture may travel in it', async () => {
    // The batch was written for screenshots and nothing in it ever asked what a
    // file was — but "several documents at once" is a question about behaviour,
    // not about intent, and the answer has to be held to rather than inferred
    // from a filter that is no longer there. Mixed on purpose: one pick can
    // carry both, and both are one message to the agent.
    await stand.open();
    await stand.attach();
    const { page } = stand;

    const has = (ext) => (existsSync(stand.uploads)
      ? readdirSync(stand.uploads).filter((f) => f.endsWith(ext)) : []);
    const before = has('.txt').length;
    await page.click('#term');
    await page.setInputFiles('#attach-doc .pick-file', [
      { name: 'first.txt', mimeType: 'text/plain', buffer: Buffer.from('first note\n') },
      { name: 'second.txt', mimeType: 'text/plain', buffer: Buffer.from('second note\n') },
      { name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from(PNG_B64, 'base64') },
    ]);

    await page.waitForFunction(
      () => /attached 3 files/.test(document.getElementById('toast').textContent || ''),
      null, { timeout: 20000 },
    );
    assert.equal(has('.txt').length, before + 2, `uploads holds ${JSON.stringify(has('.txt'))}`);

    // One write: the three paths are on one line, in the order they were
    // picked, which is what bracketed paste makes a single message out of.
    await page.waitForFunction(() => {
      const seen = (document.querySelector('.xterm-rows')?.textContent || '').replace(/\s+/g, '');
      return /first\.txt.*second\.txt.*shot\.png/.test(seen);
    }, null, { timeout: 5000 });
  });
});

describe('opening a named session', () => {
  let stand;
  before(async () => { stand = await startStand({ sessions: ['one', 'two'] }); });
  after(async () => { await stand.stop(); });

  // How a tapped notification arrives: the app puts the session it was raised
  // for into the URL. Before this, the tap opened whatever was open last —
  // with several agents running, usually not the one that just finished.
  test('?session= attaches to that session and leaves the address clean', async () => {
    const { page } = stand;
    await page.goto(`${stand.base}/?session=two`);
    await page.waitForSelector('#screen-term:not([hidden])');
    await page.waitForFunction(() => !document.getElementById('status') ||
      document.getElementById('status').hidden);
    const active = await page.locator('#tabs button.active').textContent();
    assert.equal(active, 'two', `attached to ${active}, not to two`);

    // The parameter is consumed: a later reload restores what is being looked
    // at, not the session some notification named an hour ago.
    assert.equal(new URL(page.url()).searchParams.get('session'), null);
  });

  test('an unknown session name lands on the list instead of nowhere', async () => {
    const { page } = stand;
    await page.goto(`${stand.base}/?session=killed-since`);
    await page.waitForSelector('#session-list li');
  });
});

describe('which bar the phone opens on', () => {
  let stand;
  before(async () => { stand = await startStand({ sessions: ['one'] }); });
  after(async () => { await stand.stop(); });

  test('a browser opens on the key bar', async () => {
    await stand.open();
    await stand.attach('one');
    const { page } = stand;
    assert.equal(await page.locator('#keybar').isVisible(), true, 'the key bar is the browser default');
    assert.equal(await page.locator('#composer').isVisible(), false);
  });

  // Inside the app the composer comes first: the terminal's own field is the
  // one an IME rewrites behind the page's back, and dictation — whole phrases
  // at a time — is the worst case of it.
  test('inside the app the composer comes first, and ⌨ is remembered', async () => {
    const { page } = stand;
    await page.addInitScript(() => { window.PockNative = { copy: () => true }; });
    // open() knows the page may come back straight into the terminal: it
    // restores the session it was last attached to.
    await stand.open();
    await stand.attach('one');
    assert.equal(await page.locator('#composer').isVisible(), true, 'the composer is the app default');
    assert.equal(await page.locator('#keybar').isVisible(), false);

    // Nothing is taken away: ⌨ brings the key bar back...
    await page.click('#mode');
    assert.equal(await page.locator('#keybar').isVisible(), true);

    // ...and the choice outlives a reload, so the default is what shows until
    // a choice is made, not a rule.
    await stand.open();
    await stand.attach('one');
    assert.equal(await page.locator('#keybar').isVisible(), true, 'the choice was forgotten');
  });
});

describe('what the composer remembers', () => {
  let stand;
  before(async () => { stand = await startStand({ sessions: ['one'] }); });
  after(async () => { await stand.stop(); });

  // Open on the composer rather than the key bar: inside the app it is the
  // default, and this whole block is about that field.
  const openComposer = async () => {
    await stand.page.addInitScript(() => { window.PockNative = { copy: () => true }; });
    // Keep hold of the sockets the page opens: taking one away is the only way
    // from out here to put the page in the state this block is about. Offline
    // emulation does not do it — loopback traffic is not what it governs.
    await stand.page.addInitScript(() => {
      window.__sockets = [];
      window.WebSocket = new Proxy(window.WebSocket, {
        construct(target, args) {
          const s = new target(...args);
          window.__sockets.push(s);
          return s;
        },
      });
    });
    await stand.open();
    await stand.attach('one');
    await stand.page.waitForSelector('#composer:not([hidden])');
  };

  test('a message that could not be sent stays in the field', async () => {
    // Reported from the phone: the send does not go through and the text is
    // gone. `send()` dropped whatever it was given while the socket was not
    // open — right for a keystroke, which has nowhere to go — and the composer
    // cleared the field in the same tick, on the assumption that it had.
    await openComposer();
    const { page } = stand;
    assert.equal(await page.locator('#history').isVisible(), false,
      'nothing has been sent from this install yet');
    await page.fill('#prompt', 'сообщение в никуда');
    // The socket is taken away and the form submitted in the same task. Both
    // halves matter: `close()` leaves OPEN synchronously, so the state the
    // handler reads is certain, and the page starts reconnecting on a timer of
    // its own — anything slower than this would be racing its recovery.
    await page.evaluate(() => {
      window.__sockets[window.__sockets.length - 1].close();
      document.getElementById('composer').requestSubmit();
    });
    await page.waitForTimeout(300);
    assert.equal(await page.inputValue('#prompt'), 'сообщение в никуда',
      'the text was thrown away with the send');
    assert.match(await page.textContent('#toast'), /not sent/,
      'nothing said that it had not gone');
    // Nothing went out, so there is nothing to remember: the history is what
    // was sent, and the field is where what was not sent stays.
    assert.equal(await page.locator('#history').isVisible(), false);
  });

  test('what was sent can be found again, and a draft outlives a reload', async () => {
    await openComposer();
    const { page } = stand;
    // Still nothing offered: the send that failed above is in the field, not in
    // the history — what is remembered here is what went out.
    assert.equal(await page.locator('#history').isVisible(), false);

    await page.fill('#prompt', 'первое сообщение');
    await page.click('#send');
    await page.waitForFunction(() => document.getElementById('prompt').value === '',
      null, { timeout: 5000 });
    assert.equal(await page.locator('#history').isVisible(), true,
      'nothing offers what was sent before');

    await page.click('#history');
    await page.waitForSelector('#history-list:not([hidden])');
    assert.equal(await page.locator('#history-list button').count(), 1);
    await page.click('#history-list button');
    assert.equal(await page.inputValue('#prompt'), 'первое сообщение',
      'the recalled message did not land in the field');
    // Into the field and not down the socket: it is usually recalled because
    // something went wrong with it the first time.
    assert.equal(await page.locator('#history-list').isVisible(), false);

    // And what is half-written survives the reload the page itself asks for
    // after a deploy.
    await page.fill('#prompt', 'недописанное');
    await page.waitForTimeout(500); // the draft is written on a short timer
    await stand.open();
    await stand.attach('one');
    await page.waitForSelector('#composer:not([hidden])');
    assert.equal(await page.inputValue('#prompt'), 'недописанное',
      'the draft did not survive the reload');
    // The history outlives it too — it is the same storage and the same install.
    assert.equal(await page.locator('#history').isVisible(), true);
  });
});

describe('the notification channel, checked without waiting for an agent', () => {
  let stand;
  before(async () => { stand = await startStand(); });
  after(async () => { await stand.stop(); });

  test('the probe says what happened, and the journal says which device asked', async () => {
    // The two failures this separates were indistinguishable for a day: a notice
    // the browser refused, and one it accepted while the phone drew nothing
    // (the installed app's system channel switched off — `Notification.permission`
    // keeps saying `granted` through that). Everything else on this path is
    // raised by the watcher, hours apart, so there was nothing to tap.
    const { page } = stand;
    await stand.open();
    await stand.openSettings();
    await page.click('#notify-test');

    for (let i = 0; i < 100 && !/"event":"notify-test"/.test(stand.serverLog()); i++) {
      await page.waitForTimeout(50);
    }
    const line = (stand.serverLog().match(/\{"event":"notify-test".*/) || [''])[0];
    assert.match(line, /"event":"notify-test"/, 'the probe left nothing in the journal');
    assert.doesNotMatch(line, /"via":"none"/,
      `a browser with a worker and a granted permission should have raised one: ${line}`);
    // Where the button is, and not in the toast: the toast is drawn inside the
    // terminal screen, which is behind the drawer these settings live in, so a
    // probe reporting there reports to nobody. This test found that on its first
    // run rather than the owner finding it on the phone.
    await page.waitForSelector('#notify-note:not([hidden])', { timeout: 5000 });
    const said = await page.locator('#notify-note').textContent();
    assert.doesNotMatch(said, /^\s*$/, 'the probe left its note empty');

    // Three installed PWAs answer this host, and their lines used to be
    // indistinguishable — a laptop drawing notices perfectly reads exactly like
    // the phone that draws none.
    const hello = (stand.serverLog().match(/\{"event":"hello".*/) || [''])[0];
    assert.match(hello, /"dev":"[a-z0-9]+"/, `no device on the journal line: ${hello}`);

    assert.deepEqual(stand.pageErrors, []);
  });

  test('the host hands out a key to subscribe with, and the page says what came of it', async () => {
    // The key is what a browser needs before it can subscribe at all, and it is
    // the same key for every device: generated once and kept, because it is
    // baked into every subscription there is. A new one at startup would leave
    // every phone silently unreachable — and CI restarts this binary several
    // times a working day.
    const { page } = stand;
    await stand.open();
    const key = await page.evaluate(async () => {
      const res = await fetch('/api/push');
      if (!res.ok) return `status ${res.status}`;
      return (await res.json()).key;
    });
    assert.match(String(key), /^[A-Za-z0-9_-]{80,}$/, `the host handed out ${key}`);

    // Whether the subscription itself succeeds is not this stand's to decide —
    // a headless Chromium has no push service behind it — but the attempt has to
    // leave a line either way. A silent failure here is the whole class of bug
    // this channel was built to end.
    for (let i = 0; i < 100 && !/"event":"push"/.test(stand.serverLog()); i++) {
      await page.waitForTimeout(50);
    }
    const said = (stand.serverLog().match(/\{"event":"push".*/) || [''])[0];
    assert.match(said, /"ok":(true|false)/, `the page never said what became of the subscription: ${said}`);
    if (/"ok":false/.test(said)) {
      assert.match(said, /"(reason|error)":/, `a failure with no reason in it: ${said}`);
    }
  });

  test('a subscription that did not happen leaves the drawing with the page', async () => {
    // The two channels are exclusive on this side — whichever can deliver owns
    // the drawing, or one finish arrives twice — so the state has to be readable
    // rather than inferred. A headless Chromium has no push service behind it,
    // which makes this stand the case that must not go silent: no subscription,
    // and the page still drawing its own notices.
    const { page } = stand;
    await stand.open();
    for (let i = 0; i < 100 && !/"event":"push"/.test(stand.serverLog()); i++) {
      await page.waitForTimeout(50);
    }
    const owns = await page.evaluate(() => document.documentElement.dataset.push || '');
    assert.equal(owns, 'no', 'the drawing was handed to a worker that cannot deliver here');
  });
});

describe('a new version on the server', () => {
  let stand;
  before(async () => { stand = await startStand(); });
  after(async () => { await stand.stop(); });

  test('the page offers the update and the button takes it', async () => {
    // CI installs a build the moment it arrives, so the unit restarts under
    // whoever is looking and every page reconnects — still running the assets
    // it loaded before the restart. That is the one thing a page cannot work
    // out for itself: its own code is the old code, and it looks exactly as
    // healthy as before. The server names what it serves; this is the page
    // acting on it.
    const { page } = stand;
    await stand.open();
    await stand.attach();
    assert.equal(await page.locator('#update-bar').isVisible(), false,
      'the page is the one the server serves, so nothing should be offered');
    // The page names the version the binary was stamped with, not a number of
    // its own: the sources carry only a mark, written over as they are served.
    const built = execFileSync(new URL('../../bin/pockterm', import.meta.url).pathname, ['version'])
      .toString().trim();
    assert.match(built, /^\d+\.\d+\.\d+/, `bin/pockterm version says ${built}`);
    assert.equal(await page.locator('#versions').textContent(), `pockterm ${built}`);

    // A page from before the deploy, made the way the phone gets one: the
    // assets it is running are older than the ones on the server. Rewriting
    // the response is the only way to have both versions in one test — the
    // binary parses its own embedded app.js, so the two agree by construction.
    await page.context().route('**/js/app.js', async (route) => {
      const res = await route.fetch();
      const body = (await res.text()).replace(/APP_VERSION = '[^']+'/, "APP_VERSION = 'v0'");
      await route.fulfill({ response: res, body });
    });
    await stand.open();
    await stand.attach();

    await page.waitForSelector('#update-bar:not([hidden])');
    const said = await page.locator('#update-text').textContent();
    assert.match(said, /v0/, `the bar does not say what the page is running: ${said}`);
    assert.doesNotMatch(said, /^\s*$/, 'the bar is empty');

    // Closing it puts the bar away for this served version and keeps it away
    // when the socket reconnects.
    await page.click('#update-close');
    await page.waitForSelector('#update-bar', { state: 'hidden' });
    await stand.attach();
    assert.equal(await page.locator('#update-bar').isVisible(), false,
      'the dismissed update bar came back on reconnect');

    // A fresh load brings the offer back so #update-now can be exercised.
    await stand.open();
    await stand.attach();
    await page.waitForSelector('#update-bar:not([hidden])');

    // Taking it is a reload, and a reload of the real assets lands on a page
    // the server agrees with. The marker proves the document is a new one:
    // hiding the bar without reloading would be the same defect, quieter.
    await page.context().unroute('**/js/app.js');
    // The new page is slow to come, the way it is over the tunnel, and the
    // button is pressed again while it is on its way. On the phone each such
    // press started the load over (2026-10-30): the second press must neither
    // reload again nor leave the button looking untouched.
    let loads = 0;
    const isPage = (url) => url.pathname === '/';
    await page.context().route(isPage, async (route) => {
      loads++;
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    await page.evaluate(() => { window.__beforeReload = true; });
    // Pressed from inside the page: Playwright's click waits out the
    // navigation it starts, and the old page is what is being looked at here.
    // The second press is the page's own timer: by the time a second evaluate
    // came back from the test, the new page could have replaced this one.
    const pressed = await page.evaluate(() => {
      const b = document.getElementById('update-now');
      b.click();
      setTimeout(() => b.click(), 300);
      return b.textContent;
    });
    assert.equal(pressed, 'Обновляется…', 'the button does not show that it was pressed');
    await page.waitForFunction(() => window.__beforeReload === undefined, null, { timeout: 8000 });
    await page.context().unroute(isPage);
    assert.equal(loads, 1, `the page was asked for ${loads} times`);
    await page.waitForSelector('#screen-term:not([hidden])');
    await page.waitForSelector('#update-bar', { state: 'hidden' });

    assert.deepEqual(stand.pageErrors, []);
  });
});

describe('a new version when the socket belongs to another host', () => {
  let stand;
  before(async () => { stand = await startStand(); });
  after(async () => { await stand.stop(); });

  test('the page asks its own origin, not only the socket host', async () => {
    // A page served here can attach to a session on a peer host; its only
    // socket is then opened to that peer, and the config frame names the
    // peer's version. The origin's assets are what a reload fetches, so the
    // page asks the origin itself: here no session is attached at all and
    // there is no socket, yet the offer still comes.
    const { page } = stand;
    await page.context().route('**/js/app.js', async (route) => {
      const res = await route.fetch();
      const body = (await res.text()).replace(/APP_VERSION = '[^']+'/, "APP_VERSION = 'v0'");
      await route.fulfill({ response: res, body });
    });
    let asked = 0;
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/version') asked++;
    });
    await page.goto(stand.base);
    // The bar lives inside the terminal pane, which is hidden until a session
    // is attached; with no socket at all it can be shown but not visible, so
    // the state is what this checks.
    await page.waitForFunction(() => !document.getElementById('update-bar').hidden, null, { timeout: 10000 });
    const said = await page.locator('#update-text').textContent();
    assert.match(said, /v0/, `the bar does not say what the page is running: ${said}`);
    assert.ok(asked > 0, 'the page never asked its own origin for the version');
    await page.context().unroute('**/js/app.js');
    assert.deepEqual(stand.pageErrors, []);
  });
});

describe('the folders of the projects root', () => {
  let stand;
  before(async () => { stand = await startStand({ sessions: ['demo'], projects: ['alpha', 'beta'] }); });
  after(async () => { await stand.stop(); });

  test('the drawer lists the folders, and nothing that is not one', async () => {
    await stand.open();
    const { page } = stand;
    await page.click('#folders');
    await page.waitForSelector('#folder-list:not([hidden]) button.folder');
    const names = await page.locator('#folder-list button.folder .name').allTextContents();
    // The root comes first and by its own name: a session in the projects root
    // is ordinary, and "the root" as a label hides which directory that is.
    assert.match(names[0], /^pockterm-ui-/, `first row is ${JSON.stringify(names[0])}`);
    assert.ok(names.includes('alpha') && names.includes('beta'), names.join(','));
    // A dotted directory is not a project, and the list is one to tap.
    assert.ok(!names.includes('.git'), 'a dotted directory is offered as a project');
    // One list at a time: two scrolling lists leave neither room for a thumb.
    assert.equal(await page.locator('#session-list').isHidden(), true);
  });

  test('a folder starts a session there, named after it', async () => {
    await stand.open();
    const { page } = stand;
    await page.click('#folders');
    await page.click('#folder-list button.folder:has-text("alpha")');
    // Tapping a folder does not start anything by itself — which preset is still
    // an open question, and the answer is the menu that was always there.
    await page.waitForSelector('#new-menu:not([hidden])');
    assert.match(await page.locator('#new-where').textContent(), /alpha/,
      'the presets do not say where they will start');
    await page.click('#new-menu button[data-preset="shell"]');

    // The list is what was asked for, so the drawer goes back to it.
    await page.waitForFunction(
      () => Array.from(document.querySelectorAll('#session-list .name')).some((e) => e.textContent === 'alpha'),
      null, { timeout: 8000 });
    // And tmux agrees about where it opened: the page can show a name without
    // the session being anywhere near that directory.
    // list-panes rather than display-message: with no client attached the
    // latter has no target to render a format against and answers with nothing,
    // which would read here as "the session is in the wrong place".
    const where = stand.tmux(['list-panes', '-t', '=alpha', '-F', '#{pane_current_path}']).trim();
    assert.match(where, /\/alpha$/, `the session opened in ${where}`);
  });

  test('the second session in a folder is numbered, not refused', async () => {
    await stand.open();
    const { page } = stand;
    for (const _ of [1, 2]) {
      await page.click('#folders');
      await page.click('#folder-list button.folder:has-text("beta")');
      await page.click('#new-menu button[data-preset="shell"]');
      await page.waitForTimeout(1200);
    }
    const names = await page.locator('#session-list .name').allTextContents();
    assert.ok(names.includes('beta'), names.join(','));
    assert.ok(names.some((n) => /^beta-\d+$/.test(n)), `no numbered second session in ${names.join(',')}`);
  });

  test('the plain + still means the root', async () => {
    await stand.open();
    const { page } = stand;
    // Opening the folder view and leaving it must not leave the + pointing at a
    // folder: the caption is the only thing that would have said so.
    await page.click('#folders');
    await page.click('#folder-list button.folder:has-text("alpha")');
    await page.click('#new');
    assert.equal(await page.locator('#new-where').isHidden(), true,
      'the + still claims a folder');
  });
});

describe('a tab says what its session is doing', () => {
  let stand;
  before(async () => { stand = await startStand({ sessions: ['demo'] }); });
  after(async () => { await stand.stop(); });

  test('the attached tab is framed, not filled', async () => {
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    const style = await page.evaluate(() => {
      const b = document.querySelector('#tabs button.active');
      const s = getComputedStyle(b);
      return { border: s.borderTopColor, background: s.backgroundColor };
    });
    // The fill is spoken for — it says what the session is doing — so being here
    // is a frame. A filled tab would have left the session you are in as the one
    // that cannot tell you whether its agent is still running.
    assert.notEqual(style.border, 'rgba(0, 0, 0, 0)', 'the attached tab has no frame');
    // The accent is the frame's colour now, not the fill's.
    assert.ok(!/^rgb\(122, 162, 247\)/.test(style.background),
      `the attached tab is still filled with the accent: ${style.background}`);
  });

  test('purple while output arrives, green once it has gone quiet', async () => {
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    // The stand's session runs `cat`, so a keystroke comes back as output and the
    // pane changes — which is exactly what the watcher reads.
    // Plain "demo", not "=demo": the exact-match prefix is for session targets
    // and send-keys wants a pane — tmux answers "can't find pane: =demo".
    //
    // Printed until the strip agrees, not once: the watcher's first reading of a
    // pane is deliberately not activity — it is whatever was already on screen —
    // so a single line typed before it has looked is invisible, and nothing else
    // moves a pane running `cat`. One line, one tick, and the race is decided by
    // whichever went first; this settles it by outlasting the tick.
    const typing = setInterval(() => {
      try { stand.tmux(['send-keys', '-t', 'demo', 'working now', 'Enter']); } catch (_) {}
    }, 700);
    try {
      await page.waitForFunction(
        () => !!document.querySelector('#tabs button.working'), null, { timeout: 20000 });
    } finally {
      clearInterval(typing);
    }
    // POCKTERM_IDLE is 2s in the stand, and the watcher reads the pane every 2s.
    await page.waitForFunction(
      () => !!document.querySelector('#tabs button.done'), null, { timeout: 20000 });
    // Both states at once would be a tab claiming two things; the classes are
    // exclusive because the state is one value, not two flags.
    assert.equal(await page.locator('#tabs button.working.done').count(), 0);
  });

  test('a finish repaints the strip with nothing else left to do it', async () => {
    // Reported as a tab standing at what it had been doing after the agent
    // finished: the colour came back only when something else redrew the strip,
    // and scrolling the pager up and down was what the owner found.
    //
    // The poll is what usually covers this up — pollTabs asks every 3s — so the
    // case worth pinning is the one where it does not run: the page behind
    // something. That is also the case the frame is sent in, because a notice is
    // skipped for the pages that have that very session on screen. With the poll
    // off and the frame delivered, the frame is the only thing that can repaint
    // the strip, and the assertion is about the frame rather than about a race
    // with a timer.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;

    // The strip has to agree the session is working before it can be caught
    // missing that it stopped. Printed until it does, for the reason the test
    // above gives: the watcher's first reading of a pane is not activity.
    const typing = setInterval(() => {
      try { stand.tmux(['send-keys', '-t', 'demo', 'working now', 'Enter']); } catch (_) {}
    }, 700);
    try {
      await page.waitForFunction(
        () => !!document.querySelector('#tabs button.working'), null, { timeout: 20000 });
    } finally {
      clearInterval(typing);
    }

    // Behind something. The lie is told to the page and not to the browser:
    // there is no lever for one tab's visibility here, and it is the page's own
    // reading of `visibilityState` that both stops the poll and tells the server
    // this session is not on screen — the two halves this test needs.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true });
      Object.defineProperty(document, 'hidden', { get: () => true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    // The pane is quiet now, so the watcher calls it done after POCKTERM_IDLE —
    // 2s in the stand — and sends the notice. The server's own line is waited for
    // first because it separates two failures that look identical from the strip:
    // a frame that never went out is a broken stand, a frame that went out and
    // left the tab alone is the defect.
    const sent = /notify: done demo to [1-9]\d* page\(s\), 0 showing it/;
    for (let i = 0; i < 200 && !sent.test(stand.serverLog()); i += 1) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.match(stand.serverLog(), sent,
      'the finish never reached this page, so nothing asked the strip to repaint');

    // No timeout worth the name: with the poll off there is no second chance
    // coming, so this either happens on the frame or not at all.
    await page.waitForFunction(
      () => !!document.querySelector('#tabs button[data-session="demo"].done'),
      null, { timeout: 5000 });
    // And the state it left behind is gone with it: a tab carrying both would be
    // claiming to be doing something it has finished.
    assert.equal(await page.locator('#tabs button.working').count(), 0);
  });

  test('scrolled back, the way to the live end says a question is waiting there', async () => {
    // The row of answers is not drawn while the pane is scrolled back — those
    // numbers belong to an older screen — and that left a question with nothing
    // on screen about it at all. Reported as the menu not being drawn, with the
    // journal showing the page 24 lines into the past at that moment.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;

    // Something to scroll back through, then a menu, both through the pane: this
    // is the watcher's own reading of a real screen.
    for (let i = 0; i < 40; i += 1) stand.tmux(['send-keys', '-t', 'demo', `line ${i}`, 'Enter']);
    stand.tmux(['send-keys', '-t', 'demo', 'Apply this change?', 'Enter']);
    stand.tmux(['send-keys', '-t', 'demo', '❯ 1. Yes', 'Enter']);
    stand.tmux(['send-keys', '-t', 'demo', '  2. No', 'Enter']);
    await page.waitForFunction(
      () => !!document.querySelector('#tabs button[data-session="demo"].asking'),
      null, { timeout: 20000 });
    // At the live end the mark belongs to the tab and to nothing else: the answer
    // row is on screen there, which is the thing that answers the question.
    assert.equal(await page.locator('#to-bottom.asking').count(), 0,
      'the way back is marked while the way back is not even needed');

    // Into the past by the page's own way in: ⇞ is the one button always on
    // screen, and a wheel needs a pointer this viewport does not have.
    await page.click('#page-up');
    await page.waitForSelector('#to-bottom:not([hidden])', { timeout: 10000 });
    await page.waitForFunction(
      () => document.getElementById('to-bottom').classList.contains('asking'),
      null, { timeout: 10000 });
    const mark = await page.evaluate(() => {
      const b = document.getElementById('to-bottom');
      const s = getComputedStyle(b, '::after');
      return { content: s.content, colour: s.color, faded: document.getElementById('pager').classList.contains('idle') };
    });
    assert.ok(/!/.test(mark.content), `no mark on the way back: ${mark.content}`);
    assert.equal(mark.colour, 'rgb(255, 210, 63)', `the mark is ${mark.colour}`);
    // Awake, or the mark would be invisible exactly when it matters.
    assert.equal(mark.faded, false, 'the stack is faded, so nothing of this is on screen');

    // Back to the live end, and the mark goes with the button: the stand is shared,
    // and a pane left in the past is what the next test would inherit.
    await page.click('#to-bottom');
    await page.waitForSelector('#to-bottom', { state: 'hidden', timeout: 10000 });
  });

  test('a waiting agent turns its tab blue, with the mark over its top edge', async () => {
    // The state the answer buttons are drawn from, said on the strip as well: the
    // buttons only exist for the session you are looking at, and the question you
    // want to know about is usually in the one you are not.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    // A menu, through the pane rather than into the page: this is the watcher's
    // reading of a real screen, which is where the state comes from.
    stand.tmux(['send-keys', '-t', 'demo', 'Apply this change?', 'Enter']);
    stand.tmux(['send-keys', '-t', 'demo', '❯ 1. Yes', 'Enter']);
    stand.tmux(['send-keys', '-t', 'demo', '  2. No', 'Enter']);
    await page.waitForFunction(
      () => !!document.querySelector('#tabs button[data-session="demo"].asking'),
      null, { timeout: 20000 });

    const mark = await page.evaluate(() => {
      const b = document.querySelector('#tabs button.asking');
      const s = getComputedStyle(b, '::before');
      const t = getComputedStyle(b);
      return {
        content: s.content,
        colour: s.color,
        position: s.position,
        duration: t.animationDuration,
        direction: t.animationDirection,
        blue: t.backgroundImage.includes('59, 125, 255'),
      };
    });
    assert.ok(/!/.test(mark.content), `no mark on the tab: ${mark.content}`);
    assert.equal(mark.colour, 'rgb(255, 210, 63)', `the mark is ${mark.colour}`);
    assert.equal(mark.position, 'absolute', 'the mark is in the text flow, not over the edge');
    assert.ok(mark.blue, 'the tab is not blue while an answer is wanted');
    // The same sweep as working: same speed, same phase mechanism.
    assert.equal(mark.duration, '4.2s');
    assert.equal(mark.direction, 'alternate');

    // The strip clips both axes because it scrolls sideways, so the mark's upper
    // half lives in padding of the strip's own — without it the mark is cut off.
    const room = await page.evaluate(() => {
      const strip = document.getElementById('tabs');
      const b = strip.querySelector('button');
      return {
        pad: parseFloat(getComputedStyle(strip).paddingTop),
        gap: b.getBoundingClientRect().top - strip.getBoundingClientRect().top,
      };
    });
    assert.ok(room.pad >= 6 && room.gap >= 6, `no room over the tabs: ${JSON.stringify(room)}`);
  });

  test('an API error paints its tab red and notifies even when notifications are off', async () => {
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;

    await page.evaluate(async () => {
      await fetch('/api/notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'off' }),
      });
      Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true });
      Object.defineProperty(document, 'hidden', { get: () => true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    stand.tmux(['send-keys', '-t', 'demo', '✕ [API Error: exception TypeError: fetch failed sending request]', 'Enter']);
    stand.tmux(['send-keys', '-t', 'demo', 'ℹ This request failed. Press F12 for diagnostics, or run /settings and change "Error Verbosity" to full for full details.', 'Enter']);

    const sent = /notify: error demo to [1-9]\d* page\(s\), 0 showing it/;
    for (let i = 0; i < 200 && !sent.test(stand.serverLog()); i += 1) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.match(stand.serverLog(), sent, 'API error notice did not bypass off mode');

    await page.waitForFunction(
      () => !!document.querySelector('#tabs button[data-session="demo"].error'),
      null, { timeout: 5000 });
    const bg = await page.evaluate(() => getComputedStyle(document.querySelector('#tabs button[data-session="demo"].error')).backgroundColor);
    assert.equal(bg, 'rgb(74, 28, 36)');
  });

  test('a badge says what is still running while the session is quiet', async () => {
    // The colour goes green the moment the agent stops speaking, and the shells
    // and monitors it left behind do not stop with it. The watcher reads their
    // count off the agent's own footer; the stand's session runs `cat`, so
    // sending that footer through it puts the real thing on the pane.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    stand.tmux(['send-keys', '-t', 'demo', 'bypass permissions on · 1 shell, 2 monitors ·', 'Enter']);
    // Two plates, and their counts are the footer's two numbers rather than the
    // sum of them: "3" said that something was running and not what.
    await page.waitForFunction(
      () => {
        const box = document.querySelector('#tabs button[data-session="demo"] .bg');
        return box?.dataset.sh === '1' && box?.dataset.mon === '2';
      },
      null, { timeout: 20000 });

    // In the tab's own corner, not spliced into the name: the row scrolls
    // sideways and the names are what is read along it. And in two colours, so
    // which kind is which survives a glance at 9px.
    const plates = await page.evaluate(() => {
      const b = document.querySelector('#tabs button[data-session="demo"]');
      const box = b.querySelector('.bg');
      const of = (which) => {
        const s = getComputedStyle(box, which);
        return { content: s.content, background: s.backgroundColor, clip: s.clipPath };
      };
      const s = getComputedStyle(box);
      const bg = box.getBoundingClientRect();
      const tab = b.getBoundingClientRect();
      return {
        position: s.position,
        offText: Math.abs(bg.right - (tab.right - parseFloat(getComputedStyle(b).paddingRight))),
        below: bg.bottom - tab.bottom,
        height: bg.height,
        shell: of('::before'),
        monitor: of('::after'),
      };
    });
    assert.equal(plates.position, 'absolute', 'the badges are in the text flow');
    // Flush with the right edge of the name — the tab's own content box — and
    // hanging half of themselves under the bottom border. Not in the corner
    // itself: a plate there either ate the width the name is read in or hung
    // over the tab beside it.
    assert.ok(plates.offText <= 1.5,
      `the badges do not end where the name does: ${JSON.stringify(plates)}`);
    assert.ok(plates.below >= plates.height * 0.4 && plates.below <= plates.height * 0.6,
      `the badges do not hang half under the edge: ${JSON.stringify(plates)}`);
    // Each says its own count and nothing else: at this size a glyph in front of
    // the number was the smudge the single plate used to be defended with.
    assert.match(plates.shell.content, /^"?1"?$/, `the shell plate says ${plates.shell.content}`);
    assert.match(plates.monitor.content, /^"?2"?$/, `the monitor plate says ${plates.monitor.content}`);
    // So which kind is which is the shape and the colour, and both have to differ.
    assert.notEqual(plates.shell.clip, plates.monitor.clip,
      'both kinds are drawn in the same shape');
    assert.equal(plates.monitor.background, 'rgb(127, 220, 164)',
      `the monitor plate is ${plates.monitor.background}`);
    assert.notEqual(plates.monitor.background, plates.shell.background,
      'both kinds are drawn in the same colour');
    // Shields, and the point at the bottom is what makes them ones.
    assert.ok(/^polygon\(/.test(plates.shell.clip), `not a shield: ${plates.shell.clip}`);
    assert.ok(/^polygon\(/.test(plates.monitor.clip), `not a shield: ${plates.monitor.clip}`);

    // The subagents are the other edge of the same tab: one head each, no number,
    // and the agent's own list is what they are counted from. Two facts about a
    // session, two edges — what it left running below, who is running for it
    // above.
    stand.tmux(['send-keys', '-t', 'demo', '● main', 'Enter']);
    stand.tmux(['send-keys', '-t', 'demo', '◯ general-purpose  Разбор  14s', 'Enter']);
    await page.waitForFunction(
      () => (document.querySelector('#tabs button[data-session="demo"] .agents')?.textContent || '').length > 0,
      null, { timeout: 20000 });
    const heads = await page.evaluate(() => {
      const b = document.querySelector('#tabs button[data-session="demo"]');
      const el = b.querySelector('.agents');
      const r = el.getBoundingClientRect();
      const tab = b.getBoundingClientRect();
      const cs = getComputedStyle(b);
      return {
        text: el.textContent,
        font: getComputedStyle(el).fontFamily,
        above: tab.top - r.top,
        height: r.height,
        offText: Math.abs(r.right - (tab.right - parseFloat(cs.paddingRight))),
        plates: b.querySelector('.bg').dataset.mon,
      };
    });
    // The pane echoes every line twice, so the block lists the agent twice —
    // which is the point of counting rather than parsing: two lines, two heads.
    // Counted in code points: a head is a surrogate pair, and `/^🤖+$/` without
    // the u flag repeats half of one.
    const drawn = [...heads.text];
    assert.ok(drawn.length > 0 && drawn.every((c) => c === '🤖'),
      `the heads are ${JSON.stringify(heads.text)}`);
    assert.equal(drawn.length, 2, `one head per listed agent: ${heads.text}`);
    assert.match(heads.font, /Noto Color Emoji/, `the head is drawn in ${heads.font}`);
    // Hung on the top edge the way the plates hang on the bottom one, and ending
    // where the name ends, so the tab has one right margin rather than two.
    assert.ok(heads.above > 2 && heads.above < heads.height, `not on the edge: ${JSON.stringify(heads)}`);
    assert.ok(heads.offText <= 1.5, `not aligned with the name: ${JSON.stringify(heads)}`);
    // And the block does not cost the plates their line: it sits below the one
    // that says what is running, and counting it against the footer's window is
    // what made them disappear.
    assert.equal(heads.plates, '2', 'the agents block pushed the plates out of the footer');

    // Past four the row of heads stops being counted at a glance, so from five on
    // it is one head and a plate with the number. The list itself shows five and
    // says how many more are below — that line is counted too, or eight agents
    // would come out as five. Echoed twice like every line here: 2 + 3 + 3.
    stand.tmux(['send-keys', '-t', 'demo', '  ↓ 3 more', 'Enter']);
    await page.waitForFunction(
      () => document.querySelector('#tabs button[data-session="demo"] .agents .count'),
      null, { timeout: 20000 });
    const many = await page.evaluate(() => {
      const el = document.querySelector('#tabs button[data-session="demo"] .agents');
      const plate = el.querySelector('.count');
      const cs = getComputedStyle(plate);
      return {
        heads: [...el.childNodes].filter((c) => c.nodeType === 3).map((c) => c.data).join(''),
        count: plate.textContent,
        background: cs.backgroundColor,
        font: cs.fontFamily,
        height: plate.getBoundingClientRect().height,
        title: el.title,
      };
    });
    assert.equal(many.heads, '🤖', `one head for eight agents: ${JSON.stringify(many)}`);
    assert.equal(many.count, '8', `the plate says ${many.count}`);
    assert.notEqual(many.background, 'rgba(0, 0, 0, 0)', 'the number is not on a plate');
    assert.doesNotMatch(many.font, /Emoji/, `the number is drawn in ${many.font}`);
    assert.ok(many.height > 0 && many.height <= 14, `the plate is ${many.height}px tall`);
    assert.match(many.title, /^8 subagent/, `the title says ${many.title}`);

    // A dynamic workflow is drawn last in the same block — same circle, a bar of
    // pills where the subagent has its time — and it gets a bee of its own rather
    // than another head: one workflow is many agents.
    stand.tmux(['send-keys', '-t', 'demo', '◯ audit-wave-a  ▱▱▱▱▱▱▱▱  ↓ 12k', 'Enter']);
    await page.waitForFunction(
      () => (document.querySelector('#tabs button[data-session="demo"] .agents')?.textContent || '').includes('🐝'),
      null, { timeout: 20000 });
    const swarm = await page.evaluate(() =>
      document.querySelector('#tabs button[data-session="demo"] .agents').textContent);
    assert.deepEqual([...swarm], ['🤖', '8', '🐝', '🐝'],
      `the workflows were not told from the subagents: ${swarm}`);

    // And it goes away when the bottom of the pane stops claiming it: a badge
    // that only ever appeared would say "something is running" about every
    // session that was ever busy.
    //
    // Two lines, not one, and the reason is the stand rather than the page: a
    // real TUI redraws its footer over itself, while `cat` on an echoing pty
    // leaves a transcript — every line appears twice, once from the terminal's
    // echo and once from cat. So the claim is pushed out of the pane's last few
    // lines here instead of being overwritten.
    stand.tmux(['send-keys', '-t', 'demo', 'bypass permissions on', 'Enter']);
    stand.tmux(['send-keys', '-t', 'demo', 'bypass permissions on', 'Enter']);
    await page.waitForFunction(
      () => !document.querySelector('#tabs button[data-session="demo"]')?.dataset.bg,
      null, { timeout: 20000 });
  });

  test('a count the width cut off goes to the monitors', async () => {
    // The agent clips its own status line to the pane, and at the 48 columns a
    // phone gives a shared window the cut lands before the second word starts:
    // "3 shells, 3 monitors · ← for agents" arrives as "3 shells, 3". Captured
    // off the owner's pane 13.09.2026, when three monitors were invisible in
    // either orientation — the tab drew the shells and nothing else, because
    // there was not even a stump of "monitors" left to read.
    //
    // The kind comes from the comma rather than from the word: the agent writes
    // one phrase per kind and only the shells and monitors are written as a
    // pair, so the count after that comma is the monitors and gets their plate.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    stand.tmux(['send-keys', '-t', 'demo', 'bypass permissions on · 3 shells, 3', 'Enter']);
    await page.waitForFunction(
      () => {
        const box = document.querySelector('#tabs button[data-session="demo"] .bg');
        return box?.dataset.sh === '3' && box.dataset.mon === '3';
      },
      null, { timeout: 20000 });

    const plates = await page.evaluate(() => {
      const b = document.querySelector('#tabs button[data-session="demo"]');
      const box = b.querySelector('.bg');
      const monitor = getComputedStyle(box, '::after');
      return {
        plates: b.dataset.bg,
        monitorContent: monitor.content,
        monitorBg: monitor.backgroundColor,
        unnamed: box.querySelectorAll('.oth').length,
      };
    });
    // Drawn by the monitors' own plate, not by a third one standing in for it:
    // a plate with no kind said "and this many more", and with the comma
    // answering the kind there is nothing left for it to say.
    assert.equal(plates.monitorContent, '"3"', `the monitor plate says ${plates.monitorContent}`);
    assert.equal(plates.plates, '2', `the corner reserves room for ${plates.plates} plates`);
    assert.equal(plates.unnamed, 0, 'the plate with no kind is still drawn');

    // It goes when the claim does, like the shells beside it.
    stand.tmux(['send-keys', '-t', 'demo', 'bypass permissions on', 'Enter']);
    stand.tmux(['send-keys', '-t', 'demo', 'bypass permissions on', 'Enter']);
    await page.waitForFunction(
      () => !document.querySelector('#tabs button[data-session="demo"]')?.dataset.bg,
      null, { timeout: 20000 });
  });

  test('the drawer says it too, in the same colours as the strip', async () => {
    // The drawer is what you open to see what else is running, and it was the one
    // surface that could not say what any of it was doing: the state was on the
    // tabs only. Same three colours, same keyframes, same phase mechanism —
    // a row and a tab describing one session differently is worse than either of
    // them saying nothing.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    const typing = setInterval(() => {
      try { stand.tmux(['send-keys', '-t', 'demo', 'still going', 'Enter']); } catch (_) {}
    }, 700);
    try {
      await stand.openDrawer();
      // The row is painted by the same poll as the strip, so it goes on answering
      // while the drawer is open rather than being a snapshot of when it opened.
      await page.waitForFunction(
        () => !!document.querySelector('#session-list button.session[data-session="demo"].working'),
        null, { timeout: 20000 });
    } finally {
      clearInterval(typing);
    }
    const both = await page.evaluate(() => {
      const row = document.querySelector('#session-list button.session[data-session="demo"]');
      const tab = document.querySelector('#tabs button[data-session="demo"]');
      const of = (el) => {
        const s = getComputedStyle(el);
        return {
          duration: s.animationDuration,
          direction: s.animationDirection,
          delay: s.animationDelay,
          purple: s.backgroundImage.includes('125, 92, 255'),
        };
      };
      return { row: of(row), tab: of(tab) };
    });
    assert.ok(both.row.purple, 'the row is not sweeping purple while output arrives');
    assert.equal(both.row.duration, both.tab.duration, 'the row and the tab sweep at different speeds');
    assert.equal(both.row.direction, both.tab.direction);
    // The same phase for one session, because both come from its name.
    assert.equal(both.row.delay, both.tab.delay, 'the row and the tab are out of phase');

    // And the row carries the mark of the button that started the session, which
    // its meta line already names in words.
    const before = await page.locator('#session-list li').count();
    await page.click('#new');
    await page.click('#new-menu button[data-preset="shell"]');
    await page.waitForFunction(
      (n) => document.querySelectorAll('#session-list li').length > n, before, { timeout: 8000 });
    const marks = await page.evaluate(() => [...document.querySelectorAll('#session-list .line .kind')]
      .map((el) => el.textContent).filter(Boolean));
    assert.ok(marks.includes('▸'), `no shell mark among the rows: ${JSON.stringify(marks)}`);
  });

  test('the working sweep is slow, goes both ways, and is not in step across tabs', async () => {
    // A fast one-way sweep with every tab in phase was a strip of decoration
    // flickering at the corner of the eye. The phase comes from the session name
    // so it survives a rebuild of the row instead of jumping.
    await stand.open();
    const { page } = stand;
    const before = await page.locator('#session-list li').count();
    await page.click('#new');
    await page.click('#new-menu button[data-preset="shell"]');
    await page.waitForFunction(
      (n) => document.querySelectorAll('#session-list li').length > n, before, { timeout: 8000 });
    await stand.attach('demo');
    await page.waitForFunction(() => document.querySelectorAll('#tabs button').length >= 2,
      null, { timeout: 8000 });

    const seen = await page.evaluate(() => {
      const tabs = [...document.querySelectorAll('#tabs button')];
      // The class is added by the state and taken away again; this asks the
      // stylesheet what it draws, which is what the report was about.
      tabs.forEach((b) => b.classList.add('working'));
      const out = tabs.map((b) => {
        const s = getComputedStyle(b);
        return { duration: s.animationDuration, direction: s.animationDirection, delay: s.animationDelay };
      });
      tabs.forEach((b) => b.classList.remove('working'));
      return out;
    });
    for (const s of seen) {
      assert.equal(s.duration, '4.2s', `the sweep is ${s.duration}`);
      assert.equal(s.direction, 'alternate', `the sweep runs ${s.direction}`);
    }
    assert.notEqual(seen[0].delay, seen[1].delay, 'every tab starts the sweep at the same instant');
  });
});

describe('the answer buttons and the pane they are read from', () => {
  let stand;
  before(async () => {
    stand = await startStand({ sessions: ['demo'] });
    // For the one case below that needs a keyboard that composes. Desktop
    // Chromium never does; the events are dispatched at xterm's own field.
    await stand.page.addInitScript(FAKE_IME);
  });
  after(async () => { await stand.stop(); });

  test('showing them takes no rows away from the pane', async () => {
    // Reported from the phone as the buttons blinking. The row sat in the terminal
    // screen's own column, so drawing it shrank the terminal: measured here, nine
    // rows of thirty-five. tmux redrew the pane that much shorter and the top of
    // the menu scrolled out of the grid — so the row removed the reason for its own
    // existence, went away, let the pane grow back, and round again. A row whose
    // presence decides whether it should be there cannot be in the flow.
    //
    // The same shrinking is why a waiting session read as finished on the strip:
    // the watcher reads the very same pane.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    const height = () => Number(stand.tmux(['display-message', '-p', '-t', 'demo', '#{pane_height}']).trim());
    const before = height();
    assert.ok(before > 12, `the pane is ${before} rows, too short to tell anything`);

    for (const l of ['Куда положить файл?', '❯ 1. в корень', '  2. в docs/']) {
      stand.tmux(['send-keys', '-t', 'demo', l, 'Enter']);
    }
    await page.waitForFunction(
      () => document.querySelectorAll('#answers button').length >= 2, null, { timeout: 15000 });

    assert.equal(height(), before, 'the row took rows from the pane it is detected from');
    // Over the terminal, not beside it — the geometry says which.
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('answers')).position),
      'absolute', 'the row is back in the flow');
    // And it stays put across several scans, which is what blinking was.
    for (let i = 0; i < 5; i++) {
      await page.waitForTimeout(400);
      assert.ok(await page.locator('#answers button').count() >= 2, `the row blinked out on scan ${i}`);
      assert.equal(height(), before, `the pane changed height on scan ${i}`);
    }
  });

  // What the row puts on the wire, which is where this defect lived: an
  // arrow-driven menu is answered by walking to the option and pressing Enter,
  // and sent as one write the Enter is applied against the position the menu had
  // *before* the arrows. Measured on a real AskUserQuestion at 51 columns — three
  // arrows alone move the pointer to the fourth option, the same three with the
  // Enter attached answer the first, and so does a single ↓ with one. Every
  // button but the first was quietly answering the first, which is this defect's
  // second visit: it was the digits the first time.
  //
  // The frames are read from the page rather than from the pty because the stand's
  // pane runs `cat` — it echoes what it is sent and moves no pointer, which is
  // exactly what makes the waiting half testable: the menu only "moves" when the
  // test redraws it.
  // Once per page, however many tests ask for it: init scripts accumulate on the
  // context, so a second wrapper would sit on top of the first and record every
  // frame twice — which read as an extra arrow on the wire and cost an hour.
  const recordFrames = () => stand.page.addInitScript(() => {
    if (window.__sentHooked) return;
    window.__sentHooked = true;
    window.__sent = [];
    const native = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      // Keystrokes are binary; resize and visible are JSON strings.
      if (typeof data !== 'string') window.__sent.push(new TextDecoder().decode(data));
      return native.call(this, data);
    };
  });
  // Two options and no more: the stand's pane echoes every line twice — once from
  // the terminal, once from `cat` — so a third would land after a repeated "1."
  // and break the run. Two is all the rule needs.
  const drawMenu = (on) => {
    for (const l of [
      'Что делать?',
      `${on === 0 ? '❯' : ' '} 1. Раз`,
      `${on === 1 ? '❯' : ' '} 2. Два`,
      'Enter to select · ↑/↓ to navigate · Esc to cancel',
    ]) stand.tmux(['send-keys', '-t', 'demo', l, 'Enter']);
  };
  // The row and the footer that says how the menu is answered: a menu is painted
  // a line at a time, and a row drawn before `↑/↓ to navigate` arrived is a row
  // that thinks digits will do. The page re-reads the screen when a button is
  // pressed for exactly that reason; here the test waits so it is measuring the
  // arrow path rather than that race.
  const answersUp = async () => {
    await stand.page.waitForFunction(
      () => document.querySelectorAll('#answers button:not(.esc)').length >= 2,
      null, { timeout: 20000 });
    await stand.page.waitForFunction(
      () => (document.querySelector('.xterm-rows')?.textContent || '').includes('to navigate'),
      null, { timeout: 20000 });
    await stand.page.waitForTimeout(300);
  };
  const sent = () => stand.page.evaluate(() => window.__sent.join(''));
  // The same drawing, with the numbers given rather than assumed: a menu that has
  // scrolled its own list shows a run that does not begin at 1.
  const drawRun = (opts, on) => {
    for (const l of [
      'Что делать?',
      ...opts.map((o, i) => `${on === i ? '❯' : ' '} ${o}`),
      'Enter to select · ↑/↓ to navigate · Esc to cancel',
    ]) stand.tmux(['send-keys', '-t', 'demo', l, 'Enter']);
  };

  test('an answer walks to the option and presses only once the pointer is there', async () => {
    await recordFrames();
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    drawMenu(0);
    await answersUp();

    await page.evaluate(() => { window.__sent.length = 0; });
    await page.locator('#answers button:not(.esc)').nth(1).click();
    await page.waitForTimeout(250);
    assert.equal(await sent(), '\x1b[B', `the walk was not sent alone: ${JSON.stringify(await sent())}`);

    // The pane answers as a real menu would: the pointer one row further down.
    drawMenu(1);
    await page.waitForFunction(() => window.__sent.join('').includes('\r'), null, { timeout: 5000 });
    assert.equal(await sent(), '\x1b[B\r', `the Enter is not a write of its own: ${JSON.stringify(await sent())}`);
  });

  test('a pointer that never arrives is never answered', async () => {
    await recordFrames();
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    drawMenu(0);
    await answersUp();

    await page.evaluate(() => { window.__sent.length = 0; });
    await page.locator('#answers button:not(.esc)').nth(1).click();
    // Nothing redraws the menu, so the pointer stays where it was. The page gives
    // up rather than pressing Enter on whatever is highlighted: a wrong answer is
    // indistinguishable from the right one until you read what it did.
    await page.waitForTimeout(1600);
    assert.equal(await sent(), '\x1b[B', `an Enter went out blind: ${JSON.stringify(await sent())}`);
    assert.match(await page.textContent('#toast'), /did not move/,
      'nothing said that the answer had not gone');
  });

  test('a menu that has scrolled past its own first options is still answered', async () => {
    // AskUserQuestion keeps its pointer in view by scrolling its list, so walking
    // down a long menu on a phone-width pane pushes the options above the target
    // off the top of it. Both halves of a press used to read an option by its
    // place: a run had to begin at "1." to be a menu at all, and the wait after
    // the walk compared the cursor's index with the index the button was drawn
    // with. Neither survives the list moving, and together they were reported
    // from the phone as the two options at the bottom of a long menu doing
    // nothing — the row went away as it was tapped, and the press then had
    // nothing to verify against and refused. The real screen is in the shared
    // fixtures; this is the other half, that the press still lands.
    await recordFrames();
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    drawRun(['2. Два', '3. Три'], 0);
    await answersUp();

    await page.evaluate(() => { window.__sent.length = 0; });
    await page.locator('#answers button:not(.esc)').nth(1).click();
    await page.waitForTimeout(250);
    assert.equal(await sent(), '\x1b[B', `the walk was not sent alone: ${JSON.stringify(await sent())}`);

    // And the list scrolls under the walk: what was the second option is now the
    // first, and the only thing about it that did not change is its number. That
    // is what the page watches, which is why the Enter goes out at all.
    drawRun(['3. Три', '4. Четыре'], 0);
    await page.waitForFunction(() => window.__sent.join('').includes('\r'), null, { timeout: 5000 });
    assert.equal(await sent(), '\x1b[B\r', `the Enter never went: ${JSON.stringify(await sent())}`);
  });

  test("the menu's own text field is walked to and never pressed", async () => {
    // Reported from the phone 2026-08-17: the "Type something." button came back
    // as "User declined to answer questions". The line is not an option at all —
    // it is the placeholder of a text input the widget draws in its list — and an
    // Enter over the empty field submits nothing, which the agent is told is a
    // refusal. So the press walks the pointer onto the field and stops there, and
    // what answers the question is what gets typed next.
    //
    // Read off the wire like the rest of this block, because the defect is one
    // byte: the `\r` that must not follow the walk.
    await recordFrames();
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    drawRun(['1. Раз', '2. Type something.'], 0);
    await answersUp();
    assert.equal(await page.locator('#answers button.typing').count(), 1,
      'the field is drawn as an answer like the others');

    await page.evaluate(() => { window.__sent.length = 0; });
    await page.locator('#answers button:not(.esc)').nth(1).click();
    await page.waitForTimeout(250);
    assert.equal(await sent(), '\x1b[B', `the walk was not sent alone: ${JSON.stringify(await sent())}`);

    // The pane answers as a real menu would: the pointer on the field. That is
    // exactly the moment an answer would have its Enter sent, and this one must
    // not — the wait is longer than POINTER_WAIT, so a press that never comes is
    // a press that will not come.
    drawRun(['1. Раз', '2. Type something.'], 1);
    await page.waitForTimeout(1600);
    assert.equal(await sent(), '\x1b[B',
      `an Enter went out over the empty field: ${JSON.stringify(await sent())}`);
    // And it says what to do instead, there being nothing on screen that would
    // otherwise distinguish "the field is ready" from "the tap did nothing".
    assert.match(await page.textContent('#toast'), /type the answer/,
      'nothing said the field was open');
  });

  // A question that takes several answers, with the widget's own submit row under
  // the list. Two options for the reason drawMenu has two: the stand's pane echoes
  // every line twice.
  const drawChecked = (on) => {
    for (const l of [
      'Что делаем?',
      `${on === 0 ? '❯' : ' '} 1. [ ] Раз`,
      `${on === 1 ? '❯' : ' '} 2. [ ] Два`,
      `${on === 'submit' ? '❯' : ' '}    Submit`,
      'Enter to select · ↑/↓ to navigate · Esc to cancel',
    ]) stand.tmux(['send-keys', '-t', 'demo', l, 'Enter']);
  };

  test('Submit is drawn, reached a step at a time and pressed only once reached', async () => {
    // Reported from the phone as the Submit button not being drawn. It was not: the
    // options of a question that takes several answers are toggled, so the row
    // could set an answer and never give it, and the way to finish was `↓` and `⏎`
    // on the key bar.
    //
    // The walk steps rather than counting, because the page sees a window and not a
    // list — the widget scrolls its options to keep the pointer in view. Both ways
    // of being wrong are on the wire here: falling short leaves the pointer on an
    // option, where an Enter *toggles* it, and overshooting lands on `Chat about
    // this` under the rule, where an Enter answers something else entirely.
    await recordFrames();
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    drawChecked(0);
    await answersUp();
    assert.equal(await page.locator('#answers button.submit').count(), 1,
      'nothing in the row ends the question');
    assert.match(await page.textContent('#answers button.submit'), /Submit/,
      'the button does not carry the word the menu uses for it');

    await page.evaluate(() => { window.__sent.length = 0; });
    await page.locator('#answers button.submit').click();
    await page.waitForTimeout(250);
    assert.equal(await sent(), '\x1b[B',
      `the walk went out as a batch: ${JSON.stringify(await sent())}`);

    // The pane answers as the widget would: the pointer one row further down. Still
    // an option, so still no Enter.
    drawChecked(1);
    await page.waitForFunction(
      () => window.__sent.join('') === '\x1b[B\x1b[B', null, { timeout: 5000 });

    // And now it is on the row itself, which is the only screen an Enter may go out
    // on. With every option's pointer gone this pane carries no chrome but that one
    // — which is why the run is kept on it.
    drawChecked('submit');
    await page.waitForFunction(() => window.__sent.join('').includes('\r'), null, { timeout: 5000 });
    assert.equal(await sent(), '\x1b[B\x1b[B\r',
      `the Enter is not a write of its own: ${JSON.stringify(await sent())}`);
  });

  test('a submit row the pointer never reaches is never pressed', async () => {
    await recordFrames();
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    drawChecked(0);
    await answersUp();

    await page.evaluate(() => { window.__sent.length = 0; });
    await page.locator('#answers button.submit').click();
    // Nothing redraws, so the pointer stays on option 1. An Enter there would tick
    // the box and report the question answered, which is the same shape of defect
    // as answering the wrong option: silence is the cheaper failure.
    await page.waitForTimeout(1600);
    assert.equal(await sent(), '\x1b[B', `an Enter went out blind: ${JSON.stringify(await sent())}`);
    assert.match(await page.textContent('#toast'), /did not move/,
      'nothing said that Submit had not been pressed');
  });

  test('only the menu\'s field asks for a keyboard; the answers leave it alone', async () => {
    // Reported from the phone: a tap on any button of the row brought the keyboard
    // up over the menu it was answering. Two paths did it and each was enough on
    // its own — the handler called term.focus() after every press, and the row is
    // drawn inside #term, whose own click handler hands the focus back to the
    // terminal for anything that is not named as a control drawn over it.
    //
    // The stand has no soft keyboard, so what is asserted is the lever: whether
    // the terminal's field ends up holding the focus. That is the same measurement
    // the ⇩ and the tab strip are covered by.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    drawRun(['1. Раз', '2. Type something.'], 0);
    await answersUp();
    const focused = () => page.evaluate(() => document.activeElement && document.activeElement.tagName);

    // Nobody is typing: an answer must leave it that way.
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.locator('#answers button:not(.esc):not(.typing)').first().click();
    await page.waitForTimeout(300);
    assert.notEqual(await focused(), 'TEXTAREA', 'an answer grabbed focus and would raise the keyboard');

    // And the one option that is answered by typing does open it — from inside the
    // tap, because a focus taken after the walk is out of the gesture and raises
    // nothing on the device this is for.
    await page.evaluate(() => {
      window.__ptFocus = 0;
      document.querySelector('.xterm-helper-textarea')
        .addEventListener('focus', () => { window.__ptFocus += 1; });
    });
    const asked = () => page.evaluate(() => window.__ptFocus | 0);
    await page.locator('#answers button.typing').click();
    await page.waitForTimeout(300);
    assert.equal(await focused(), 'TEXTAREA', 'the field button opened nothing to type into');
    assert.equal(await asked(), 1, 'the field was never focused');

    // Asked again with the field already holding the focus, which is the ordinary
    // state on a phone: it keeps the focus from whenever it was last typed into.
    // A focus that is already there raises no keyboard on Android, so the button
    // has to give it up and take it again inside the same touch.
    await page.locator('#answers button.typing').click();
    await page.waitForTimeout(300);
    assert.equal(await asked(), 2, 'the second tap asked for a keyboard that was already focused');

    // Esc is not an answer either, and it was the other button calling focus().
    // A real tap, which is also what proves it is reachable at all — the pager's
    // ⇞ is a 44px circle in the very corner this button aligns itself to, and
    // until it was lifted this click timed out on the circle intercepting it.
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.locator('#answers button.esc').click();
    await page.waitForTimeout(300);
    assert.notEqual(await focused(), 'TEXTAREA', 'Esc grabbed focus and would raise the keyboard');
  });

  test('answering gives the focus up, it is not enough to leave it alone', async () => {
    // Reported from the phone against the release that stopped the row *taking*
    // the focus, which was only half of it. On Android the terminal's field keeps
    // the focus from whenever it was last typed into — dismissing a keyboard does
    // not take it away — and the system raises one for whatever holds the focus as
    // soon as the layout moves under it. Answering a menu moves it by definition.
    // The same answer the ⇩ and a session switch already give.
    //
    // The keyboard is played by the viewport, because that is how the page
    // measures one, and it is waited for on the page's own `data-kb`: the viewport
    // reads short the instant it is resized, while the page learns of it when the
    // event arrives, and a page that never saw a keyboard is outside this rule.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    drawRun(['1. Раз', '2. Два'], 0);
    await answersUp();

    const holdsFocus = () => page.evaluate(
      () => document.activeElement === document.querySelector('.xterm-helper-textarea'));
    await page.click('#term');
    await page.setViewportSize({ width: 390, height: 420 });
    await page.waitForFunction(() => document.documentElement.dataset.kb === '1', null, { timeout: 5000 });
    await page.setViewportSize({ width: 390, height: 780 });
    await page.waitForFunction(() => document.documentElement.dataset.kb === '0', null, { timeout: 5000 });
    await page.waitForFunction(
      () => document.querySelectorAll('#answers button:not(.esc)').length >= 2, null, { timeout: 15000 });
    assert.equal(await holdsFocus(), true,
      'the field had already lost the focus, so this proves nothing');

    await page.locator('#answers button:not(.esc):not(.typing)').first().click();
    await page.waitForTimeout(300);
    assert.equal(await holdsFocus(), false,
      'the terminal kept the focus, which on Android is the keyboard coming back');
  });

  test('hiding the bars gives the focus up, or the keyboard comes back over the screen', async () => {
    // Reported from the phone as our own buttons opening the keyboard. ▾ is the one
    // whose mechanism is not in doubt: it is a `refit`, so the layout moves, and on
    // Android the system puts a keyboard back for whatever holds the focus the
    // moment that happens — and the terminal's field holds it from whenever it was
    // last typed into. The same answer the ⇩ and a session switch give.
    //
    // The keyboard is played by the viewport and waited for on `data-kb`, for the
    // reason the answer-row test states: a page that never saw a keyboard is
    // outside this rule altogether.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    const holdsFocus = () => page.evaluate(
      () => document.activeElement === document.querySelector('.xterm-helper-textarea'));

    await page.click('#term');
    await page.setViewportSize({ width: 390, height: 420 });
    await page.waitForFunction(() => document.documentElement.dataset.kb === '1', null, { timeout: 5000 });
    await page.setViewportSize({ width: 390, height: 780 });
    await page.waitForFunction(() => document.documentElement.dataset.kb === '0', null, { timeout: 5000 });
    assert.equal(await holdsFocus(), true, 'the field had already lost the focus, so this proves nothing');

    // Both halves are watched, because either one alone raises a keyboard: the
    // button must not take the focus (it is hidden with its bar a moment later, and
    // a focused element that goes hands the focus back to the field), and the field
    // must not still be holding it when the layout moves.
    await page.evaluate(() => {
      window.__focusLog = [];
      const name = (el) => (el ? `${el.tagName}${el.id ? `#${el.id}` : ''}` : 'none');
      document.addEventListener('focusin', (e) => window.__focusLog.push(`in:${name(e.target)}`), true);
      document.addEventListener('focusout', (e) => window.__focusLog.push(`out:${name(e.target)}`), true);
    });
    await page.click('#hide');
    await page.waitForTimeout(200);
    const log = await page.evaluate(() => window.__focusLog);
    assert.ok(!log.some((l) => l === 'in:BUTTON#hide'), `▾ took the focus: ${JSON.stringify(log)}`);
    assert.ok(log.some((l) => l.startsWith('out:TEXTAREA')), `the field never let go: ${JSON.stringify(log)}`);
    assert.equal(await holdsFocus(), false,
      'the terminal kept the focus while the bars went, which on Android is the keyboard coming up');

    // And the bars come back, or the next test inherits a screen with no bars on it.
    await page.click('#show-bars');
    await page.waitForSelector('#keybar:not([hidden])', { timeout: 5000 });
  });

  test('a question that takes several answers is drawn as the boxes it toggles', async () => {
    // Reported from the phone 2026-08-17 as the buttons having disappeared, and
    // the pane behind it was this: an AskUserQuestion with several answers draws
    // a checkbox after every number and sets its descriptions at the very column
    // the numbers sit in — captured off a real one, and in the shared fixtures.
    // The indentation rule then broke the run at the first option, so there was no
    // menu at all: no buttons, no blue tab, no notification.
    //
    // Here through the real page rather than the parser, because the page reads
    // its lines out of xterm and a terminal that folded those columns differently
    // would leave the fix true in the unit tests and absent on the phone.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    for (const l of [
      'Что делаем?',
      '❯ 1. [ ] Раз',
      '  Описание первого пункта, у той же колонки.',
      '  2. [✔] Два',
      'Enter to select · ↑/↓ to navigate · Esc to cancel',
    ]) stand.tmux(['send-keys', '-t', 'demo', l, 'Enter']);
    await answersUp();

    // And the box is on the button, because pressing it toggles rather than
    // answers: measured on a real menu, Enter turns `[ ]` into `[✔]` and the list
    // stays up. A row of buttons that all looked like answers would say the tap
    // had answered the question.
    assert.deepEqual(
      await page.locator('#answers button:not(.esc) .label').allTextContents(),
      ['1 · ☐ Раз', '2 · ☑ Два'],
    );
    // And what an option says under itself is on its button, whole. The row is
    // drawn over the very lines the descriptions are on, so a button with the
    // label alone sent the owner scrolling back until the row went away, to read
    // and come down again (reported 2026-12-01).
    //
    // Twice over, because the pane is `cat` behind a terminal that echoes: every
    // line sent is on screen once as typed and once as read back, so the menu
    // found is the run from the second `1.` and both copies of the line under it
    // are its description.
    const once = 'Описание первого пункта, у той же колонки.';
    assert.deepEqual(
      await page.locator('#answers button:not(.esc)').evaluateAll(
        (bs) => bs.map((b) => b.querySelector('.desc')?.textContent ?? null)),
      [`${once} ${once}`, null],
    );
    const desc = page.locator('#answers button .desc').first();
    const fits = await desc.evaluate((e) => e.scrollWidth <= e.clientWidth);
    assert.ok(fits, 'the description is cut rather than wrapped');
  });

  test('Antigravity keeps its wrapped answers whole and takes arrows', async () => {
    // The host read this question at 211 columns and raised the tab's `!`; the
    // phone's continuations broke the browser's run, and its footer was read as
    // digits. Draw the shared fixture through the real terminal rather than only
    // asking the parser: the labels on the buttons and the bytes on the socket are
    // the two things the owner needed from it.
    await recordFrames();
    await stand.open();
    const { page } = stand;
    const fixture = JSON.parse(readFileSync(
      new URL('../fixtures/menus.json', import.meta.url), 'utf8'))
      .cases.find((c) => c.name === "Antigravity wraps its answers at a phone's width");
    const tty = stand.tmux(['display-message', '-p', '-t', 'demo', '#{pane_tty}']).trim();
    const draw = (on) => {
      const lines = fixture.lines.map((line) => {
        const m = /^[ >] (\d)\. /.exec(line);
        return m ? line.replace(/^[ >]/, Number(m[1]) === on + 1 ? '>' : ' ') : line;
      });
      // Straight to the pane's tty: the stand runs `cat`, whose echo would put
      // every option on screen twice and turn this into a different menu.
      writeFileSync(tty, `${lines.join('\n')}\n`);
    };
    try {
      // Room for the fixture's own 51-column wrap: a narrower terminal would wrap
      // it a second time at column zero, which is not how the agent draws it.
      await page.setViewportSize({ width: 500, height: 780 });
      await stand.attach('demo');
      draw(0);
      await page.waitForFunction(
        () => document.querySelectorAll('#answers button:not(.esc)').length >= 2,
        null, { timeout: 15000 });
      await page.waitForFunction(
        () => (document.querySelector('.xterm-rows')?.textContent || '').includes('↑/↓ Navigate'),
        null, { timeout: 15000 });
      await page.waitForTimeout(300);
      assert.deepEqual(
        await page.locator('#answers button:not(.esc) .label').allTextContents(),
        fixture.expect.options.map((o) => `${o.key} · ${o.label}`),
      );

      await page.evaluate(() => { window.__sent.length = 0; });
      await page.locator('#answers button:not(.esc)').nth(1).click();
      await page.waitForFunction(() => window.__sent.join('') === '\x1b[B', null, { timeout: 5000 });
      draw(1);
      await page.waitForFunction(() => window.__sent.join('') === '\x1b[B\r', null, { timeout: 5000 });
      assert.equal(await sent(), '\x1b[B\r');
    } finally {
      await page.setViewportSize({ width: 390, height: 780 });
    }
  });

  test('the pager stands clear of the row instead of sitting on it', async () => {
    // Both live inside #term — the pager so that it stays above the bars whatever
    // the bars are doing, the row so that drawing it takes no rows from the pane —
    // and they were given the same corner. The row's Esc aligns itself to the
    // right edge and ⇞ is a 44px circle 10px above the bottom, so the circle sat
    // on it: a button nothing can reach, which is the defect three earlier tests
    // in this file were written for.
    //
    // The geometry is the assertion rather than the offset, because the row is as
    // tall as the menu it was drawn from and a fixed number is the guess that put
    // the pager on the key bar's ▾ once already.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    drawRun(['1. Раз', '2. Два'], 0);
    await answersUp();
    const row = await page.locator('#answers').boundingBox();
    const up = await page.locator('#page-up').boundingBox();
    assert.ok(up.y + up.height <= row.y + 1,
      `⇞ overlaps the answer row: ${JSON.stringify({ pager: up, row })}`);
  });

  test('the row steps out from under the word being typed', async () => {
    // Reported from the phone 2026-08-17, typing into the field the button above
    // opens: the word came out over three of the buttons. xterm draws what is
    // being composed at the cursor, inside the pane — and when a menu's own text
    // field has the keyboard, the cursor is in the rows the answer row covers.
    //
    // So the row is off screen while a word is being written there, and back when
    // it is over. Both halves are asserted, because a row that never came back
    // would read from the phone as the buttons having gone away for good.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    drawRun(['1. Раз', '2. Два'], 0);
    await page.waitForFunction(
      () => document.querySelectorAll('#answers button').length >= 2, null, { timeout: 15000 });
    assert.equal(await page.locator('#answers').isVisible(), true, 'the row was not there to begin with');

    const was = await page.evaluate(() => window.__compose('получится'));
    assert.equal(was, '', `the field held ${JSON.stringify(was)} before the word`);
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#answers').isVisible(), false,
      'the buttons stayed under the word being composed');

    // The word ends the way a browser ends one — the focus moving — and the row
    // is a row of answers to a question still on screen.
    await page.evaluate(() => document.querySelector('.xterm-helper-textarea').blur());
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#answers').isVisible(), true,
      'the row did not come back when the word was over');
  });

  test('a list being typed into the input box draws no answer buttons', async () => {
    // Reported from the phone with the message still in the box: a reply that
    // began "1. …" newline "2. …" grew two answer buttons, and pressing one would
    // have sent the half-written message with a digit on the end.
    //
    // The input box carries the same ❯ a menu points with; what separates them is
    // the non-breaking space the box draws after it. This test is here rather than
    // only in the shared fixtures because the page reads its lines out of xterm,
    // and a terminal that folded that space into an ordinary one would leave the
    // fix true in the unit tests and absent on the phone.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    // The stand is shared and the test above leaves a real menu on the pane. The
    // detector answers with the lowest run on screen, so without this what gets
    // measured is that menu's row — the first version of this test failed for
    // exactly that reason, which is the good failure: the row is drawn from what
    // is on the pane, not from what was typed last.
    for (let i = 0; i < 50; i++) stand.tmux(['send-keys', '-t', 'demo', 'Enter']);
    await page.waitForFunction(
      () => document.querySelectorAll('#answers button').length === 0, null, { timeout: 15000 });

    const box = [
      '❯\u00a01. Надо разнести иконки изображения шела и',
      '  монитора на табах  и в меню.',
      '  2. Сейчас я пишу а таб поктерма мигает',
    ];
    for (const l of box) stand.tmux(['send-keys', '-t', 'demo', l, 'Enter']);
    // Several scans, because the row is drawn on a throttled timer: one look
    // straight after the last line would pass against the defect.
    for (let i = 0; i < 5; i++) {
      await page.waitForTimeout(400);
      assert.equal(await page.locator('#answers button').count(), 0,
        `the input box was read as a menu on scan ${i}`);
    }
    // And the same shape with an ordinary space is a menu, which is what keeps
    // the check above from passing for the wrong reason — a page that had stopped
    // detecting anything would satisfy it too.
    stand.tmux(['send-keys', '-t', 'demo', '❯ 1. Yes', 'Enter']);
    stand.tmux(['send-keys', '-t', 'demo', '  2. No', 'Enter']);
    await page.waitForFunction(
      () => document.querySelectorAll('#answers button').length >= 2, null, { timeout: 15000 });
  });
});

// The console pad and the pane it is drawn over.
//
// What the pad sends is measured on the wire in bytes.test.mjs, against a session
// with no agent in it — one tap, one command, and that case is what keeps this one
// from passing for the wrong reason. Here is the other half: the pane where the
// same tap would not be a command at all.
describe('the console pad over an agent', () => {
  let stand;
  before(async () => { stand = await startStand({ sessions: ['demo'] }); });
  after(async () => { await stand.stop(); });

  const screen = (page) =>
    page.evaluate(() => document.querySelector('.xterm-rows')?.textContent || '');

  async function openPad(page) {
    // The opener fades after the last touch and is untouchable while faded, so it
    // is woken the way a thumb wakes it.
    await page.click('#term');
    await page.click('#cmds');
    await page.waitForSelector('#cmdpad', { state: 'visible' });
  }

  test('the pad takes no rows from the pane it is drawn over', async () => {
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    const height = () => Number(stand.tmux(['display-message', '-p', '-t', 'demo', '#{pane_height}']).trim());
    const before = height();
    assert.ok(before > 12, `the pane is ${before} rows, too short to tell anything`);

    await openPad(page);
    await page.waitForTimeout(600);
    assert.equal(height(), before, 'the pad took rows from the pane');
    await page.click('#cmd-hide');
    await page.waitForSelector('#cmdpad', { state: 'hidden' });
    assert.equal(height(), before, 'closing it moved the pane');
  });

  test('the keyboard takes no rows from the pane', async () => {
    // Reported 2026-10-15 as the agent's history going missing once a turn ended:
    // the screen, then fragments. Claude Code on the normal screen answers every
    // change of height by erasing what is on screen and repainting only its own
    // frame, so the lines tmux pulled back out of the history on the way up are
    // wiped — measured on a private stand at 57x45, five lines above the prompt
    // gone on each shrink and each grow. The keyboard was a resize each way, and
    // it comes up exactly when the turn is over and there is something to answer.
    await stand.open();
    await stand.attach('demo');
    const { page } = stand;
    await page.setViewportSize({ width: 390, height: 780 });
    await page.click('#term');
    const height = () => Number(stand.tmux(['display-message', '-p', '-t', 'demo', '#{pane_height}']).trim());
    await page.waitForTimeout(400);
    const before = height();
    assert.ok(before > 20, `the pane is ${before} rows, too short to tell anything`);
    stand.tmux(['send-keys', '-t', 'demo', 'kb-hold-mark', 'Enter']);
    await page.waitForFunction(
      () => (document.querySelector('.xterm-rows')?.textContent || '').includes('kb-hold-mark'),
      null, { timeout: 5000 });
    // Where the cursor row sits in the box it is drawn in: what is typed next lands
    // there, so it is the row a keyboard must not cover. `cat` echoes the line and
    // prints it back, and the cursor is on the row under the second copy.
    const cursorRow = () => page.evaluate(() => {
      const rows = [...document.querySelectorAll('.xterm-rows > div')];
      let y = rows.length - 1;
      while (y > 0 && !rows[y - 1].textContent.includes('kb-hold-mark')) y--;
      const box = document.getElementById('term').getBoundingClientRect();
      const r = rows[y].getBoundingClientRect();
      return { y, top: r.top - box.top, bottom: box.bottom - r.bottom };
    });

    const firstRowTop = () => page.evaluate(() => {
      const box = document.getElementById('term').getBoundingClientRect();
      return document.querySelector('.xterm-rows > div').getBoundingClientRect().top - box.top;
    });
    const keyboard = async (up) => {
      await page.setViewportSize({ width: 390, height: up ? 420 : 780 });
      await page.waitForFunction((v) => document.documentElement.dataset.kb === v,
        up ? '1' : '0', { timeout: 5000 });
      await page.waitForTimeout(600);
    };

    // A pane with a few lines in it: the prompt is near the top, and a grid simply
    // pinned to the bottom of the box took it out of sight — which is how the first
    // version of this failed, the row being typed on 320px above the box.
    await keyboard(true);
    assert.equal(height(), before, 'the keyboard took rows from the pane');
    let at = await cursorRow();
    assert.ok(at.top >= 0 && at.bottom >= 0, `the row being typed on is off the box: ${JSON.stringify(at)}`);
    assert.ok(Math.abs(await firstRowTop()) < 1, 'a near-empty pane was lifted for nothing');
    await keyboard(false);
    assert.equal(height(), before, 'the keyboard going down moved the pane');

    // A full pane, which is the agent's: then it is the top rows that go under the
    // edge, and it is the output arriving with the keyboard up that has to move it.
    await keyboard(true);
    for (let i = 0; i < before; i++) stand.tmux(['send-keys', '-t', 'demo', `kb-hold-mark ${i}`, 'Enter']);
    await page.waitForFunction((n) => (document.querySelector('.xterm-rows')?.textContent || '')
      .includes(`kb-hold-mark ${n}`), before - 1, { timeout: 5000 });
    await page.waitForTimeout(300);
    assert.equal(height(), before, 'the keyboard took rows from the pane');
    at = await cursorRow();
    assert.ok(at.top >= 0 && at.bottom >= 0, `the row being typed on is off the box: ${JSON.stringify(at)}`);
    assert.ok(await firstRowTop() < -1, 'a full pane was not lifted, so its bottom is under the keyboard');

    await keyboard(false);
    assert.equal(height(), before, 'the keyboard going down moved the pane');
    assert.ok(Math.abs(await firstRowTop()) < 1, 'the first row did not come back to the top');
  });

  test('with the agent\'s own box on screen the first tap only asks', async () => {
    // `clear` typed into that box is not a command run anywhere: it is a turn sent
    // to Claude, paid for in tokens and answered in prose. The box is what the page
    // already reads to decide whether a digit may be typed (hasInputBox), and here
    // it decides whether a line may be sent without asking.
    //
    // The non-breaking space after the ❯ is the whole of the reading — a menu
    // pointer draws an ordinary one — so it goes out as an escape rather than as
    // the character: invisible in the source is exactly what it must not be here.
    const { page } = stand;
    stand.tmux(['send-keys', '-t', 'demo', '\u276f\u00a0', 'Enter']);
    await page.waitForFunction(
      () => (document.querySelector('.xterm-rows')?.textContent || '').includes('\u276f'),
      null, { timeout: 15000 });

    await openPad(page);
    const pwd = page.locator('#cmdpad [data-cmd="pwd"]');
    await pwd.click();
    await page.waitForTimeout(500);
    assert.ok(!(await screen(page)).includes('pwd'), 'the line went to the agent on the first tap');
    assert.equal(await pwd.evaluate((el) => el.classList.contains('armed')), true,
      'nothing on the button said it was asking');
    // And the pad stays up: the second tap has to be on the same button.
    assert.equal(await page.locator('#cmdpad').isVisible(), true, 'the pad closed on the question');

    await pwd.click();
    await page.waitForFunction(
      () => (document.querySelector('.xterm-rows')?.textContent || '').includes('pwd'),
      null, { timeout: 15000 });
    await page.waitForSelector('#cmdpad', { state: 'hidden' });
  });
});

describe('links in the pane', () => {
  // Asked for as «нужны кликабельные ссылки». Two kinds reach the page: OSC 8,
  // which is how Claude Code prints every URL and which tmux wrote out to this
  // client only once it declared `hyperlinks` — before that the page never saw
  // one — and plain text, found by looking. On a phone a tap opens either, and
  // must not raise the keyboard on its way out: xterm focuses its field on every
  // press, before it knows the press is on a link.
  let stand;
  let dir;
  before(async () => {
    stand = await startStand();
    dir = mkdtempSync(join(tmpdir(), 'pockterm-links-'));
    const script = join(dir, 'show.sh');
    writeFileSync(script, [
      '#!/bin/sh',
      "printf '\\033]8;;https://example.com/osc\\033\\\\OSCLINK\\033]8;;\\033\\\\\\n'",
      "printf '\\033]8;;file:///etc/hostname\\033\\\\FILELINK\\033]8;;\\033\\\\\\n'",
      `printf 'wrap https://example.org/${'a'.repeat(60)}/end tail\\n'`,
      'exec sleep 600',
      '',
    ].join('\n'));
    chmodSync(script, 0o755);
    await stand.page.addInitScript(() => {
      window.__opened = [];
      window.open = (u) => { window.__opened.push(u); return null; };
    });
    await stand.open();
    await stand.attach('demo');
    stand.tmux(['respawn-pane', '-k', '-t', 'demo', script]);
    await stand.page.waitForFunction(
      () => (document.querySelector('.xterm-rows')?.textContent || '').includes('end tail'),
      null, { timeout: 15000 });
  });
  after(async () => {
    await stand.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  // Tap the middle of a cell, counted on the grid the page draws.
  async function tapCell(col, row) {
    const { page } = stand;
    const box = await page.locator('.xterm-screen').boundingBox();
    const [cols, rows] = stand.tmux(['list-clients', '-F', '#{client_width} #{client_height}'])
      .trim().split('\n')[0].split(' ').map(Number);
    await page.evaluate(() => { document.activeElement?.blur(); window.__opened = []; });
    await page.touchscreen.tap(box.x + (col + 0.5) * box.width / cols, box.y + (row + 0.5) * box.height / rows);
    await page.waitForTimeout(400);
    return page.evaluate(() => ({
      opened: window.__opened.slice(),
      focused: !!document.activeElement?.classList.contains('xterm-helper-textarea'),
    }));
  }
  async function rowOf(text) {
    return stand.page.evaluate((t) => [...document.querySelectorAll('.xterm-rows > div')]
      .findIndex((r) => r.textContent.startsWith(t)), text);
  }

  test('a tap on a link the agent printed opens it, and raises no keyboard', async () => {
    const got = await tapCell(2, await rowOf('OSCLINK'));
    assert.deepEqual(got, { opened: ['https://example.com/osc'], focused: false });
    assert.match(stand.serverLog(), /client: \{"event":"link","kind":"osc8","opened":true,"host":"example.com"/);
  });

  test('a plain URL wrapped over two rows opens whole from either', async () => {
    const url = `https://example.org/${'a'.repeat(60)}/end`;
    const row = await rowOf('wrap https');
    assert.deepEqual(await tapCell(8, row), { opened: [url], focused: false });
    assert.deepEqual(await tapCell(3, row + 1), { opened: [url], focused: false });
  });

  test('a link to a file on the host is no link at all', async () => {
    // Claude Code links file paths as well, and they name a file on the host.
    // xterm leaves a non-web OSC 8 link unmade, so the tap is a tap on the text.
    assert.deepEqual(await tapCell(2, await rowOf('FILELINK')), { opened: [], focused: true });
  });

  test('a tap beside a link is still a tap on the terminal', async () => {
    // The word in front of the wrapped link, on its own row, and an empty row
    // under it: the keyboard comes up as it always did, and nothing is opened.
    const row = await rowOf('wrap https');
    for (const [col, r] of [[1, row], [6, row + 5]]) {
      assert.deepEqual(await tapCell(col, r), { opened: [], focused: true }, `tap at ${col},${r}`);
    }
  });
});

describe('the rotation lock in the settings', () => {
  // Asked for as «кнопку блокировки поворота экрана в настройках». The first
  // version locked straight away and the owner's phone refused it — installed
  // app, `standalone: true`, Chrome 155 — with SecurityError: Chromium locks only
  // in fullscreen. The fake below is that browser: a lock outside fullscreen is
  // refused with the same name, and fullscreen is refused without a touch
  // (navigator.userActivation), which is what decides when the lock can be put
  // back. `refuse` in sessionStorage makes the lock refuse even in fullscreen.
  let stand;
  before(async () => {
    stand = await startStand();
    await stand.page.addInitScript(() => {
      window.__orient = [];
      let full = false;
      Object.defineProperty(document, 'fullscreenElement', {
        get: () => (full ? document.documentElement : null), configurable: true,
      });
      const change = () => document.dispatchEvent(new Event('fullscreenchange'));
      Element.prototype.requestFullscreen = () => {
        if (!navigator.userActivation.isActive) {
          window.__orient.push('fullscreen refused');
          return Promise.reject(new TypeError('Permissions check failed'));
        }
        window.__orient.push('fullscreen');
        full = true;
        setTimeout(change, 0);
        return Promise.resolve();
      };
      document.exitFullscreen = () => {
        window.__orient.push('exit');
        full = false;
        setTimeout(change, 0);
        return Promise.resolve();
      };
      // What a back gesture does: fullscreen goes, and Chrome's lock with it.
      window.__backGesture = () => { full = false; change(); };
      const fake = {
        type: 'portrait-primary',
        lock(o) {
          window.__orient.push(`lock ${o}`);
          const refuse = sessionStorage.getItem('refuse');
          if (refuse) return Promise.reject(new DOMException('no', refuse));
          if (!full) return Promise.reject(new DOMException('fullscreen required', 'SecurityError'));
          return Promise.resolve();
        },
        unlock() { window.__orient.push('unlock'); },
        addEventListener() {},
      };
      Object.defineProperty(screen, 'orientation', { value: fake, configurable: true });
    });
  });
  after(async () => { await stand.stop(); });

  const state = () => stand.page.evaluate(() => ({
    label: document.getElementById('rotation').textContent,
    on: document.getElementById('rotation').classList.contains('on'),
    note: document.getElementById('rotation-note').hidden ? '' : document.getElementById('rotation-note').textContent,
    stored: localStorage.getItem('pt-rotation'),
    calls: window.__orient.slice(),
  }));
  const calls = async () => (await state()).calls;
  // A touch on the terminal, away from the drawer.
  async function touchTerminal() {
    await stand.shutDrawer();
    const box = await stand.page.locator('#term').boundingBox();
    await stand.page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 3);
    await stand.page.waitForTimeout(200);
  }

  test('a tap takes fullscreen and locks in it', async () => {
    const { page } = stand;
    await stand.open();
    await stand.openSettings();
    assert.deepEqual(await state(), { label: '⟳ Поворот', on: false, note: '', stored: null, calls: [] });

    await page.click('#rotation');
    await page.waitForTimeout(200);
    assert.deepEqual(await state(), {
      label: '🔒 Портрет', on: true, note: '', stored: 'portrait', calls: ['fullscreen', 'lock portrait'],
    });
    assert.match(stand.serverLog(), /client: \{"event":"rotation","lock":"portrait","ok":true,"why":"tap"/);
  });

  test('a lock Chrome let go is put back at the next touch, not before', async () => {
    const { page } = stand;
    // The app reopened: no fullscreen, and none can be had without a touch.
    await stand.open();
    await page.waitForTimeout(200);
    assert.deepEqual(await calls(), [], 'fullscreen asked for without a touch');
    assert.equal((await state()).label, '🔒 Портрет');
    await stand.attach();
    await touchTerminal();
    assert.deepEqual(await calls(), ['fullscreen', 'lock portrait']);

    // A back gesture out of fullscreen: the same, and only once per touch.
    await page.evaluate(() => { window.__orient = []; window.__backGesture(); });
    await page.waitForTimeout(100);
    assert.deepEqual(await calls(), []);
    await touchTerminal();
    await touchTerminal();
    assert.deepEqual(await calls(), ['fullscreen', 'lock portrait']);
  });

  test('a tap unlocks, and fullscreen goes with the lock', async () => {
    const { page } = stand;
    await page.evaluate(() => { window.__orient = []; });
    await stand.openSettings();
    await page.click('#rotation');
    await page.waitForTimeout(200);
    assert.deepEqual(await state(),
      { label: '⟳ Поворот', on: false, note: '', stored: null, calls: ['unlock', 'exit'] });
    await stand.open();
    await stand.attach();
    await touchTerminal();
    assert.deepEqual(await calls(), [], 'an unlocked setting took fullscreen');
  });

  test('a refusal is said under the switch, and the switch goes back off', async () => {
    const { page } = stand;
    await stand.open();
    await page.evaluate(() => sessionStorage.setItem('refuse', 'NotSupportedError'));
    await stand.openSettings();
    await page.click('#rotation');
    await page.waitForFunction(() => !document.getElementById('rotation-note').hidden);
    const got = await state();
    assert.deepEqual({ ...got, note: !!got.note }, {
      label: '⟳ Поворот', on: false, note: true, stored: null, calls: ['fullscreen', 'lock portrait', 'exit'],
    });
    assert.match(got.note, /здесь поворот не блокируется/);
    assert.match(stand.serverLog(),
      /"event":"rotation","lock":"portrait","ok":false,"why":"tap","step":"lock","error":"NotSupportedError"/);
    // The second tap tries again rather than unlocking a lock nobody holds.
    await page.evaluate(() => sessionStorage.removeItem('refuse'));
    await page.click('#rotation');
    await page.waitForTimeout(200);
    const again = await state();
    assert.deepEqual([again.label, again.note, again.calls.slice(-2)],
      ['🔒 Портрет', '', ['fullscreen', 'lock portrait']]);
  });
});
