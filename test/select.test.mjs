// Run with: node --test test/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  snapshotText, chunks, pickedText, picksInOrder, samePara, dropScrollbar,
  pickedRows, markdownFrom, tablesFrom, rulesFrom, headingsFrom, unwrapFrom,
  mapTextOffset, stitchProgramScreen,
} from '../web/js/select.js';

test('rows become lines', () => {
  assert.equal(snapshotText(['one', 'two']), 'one\ntwo');
});

test('the padding every row carries is dropped', () => {
  assert.equal(snapshotText(['ls -la      ', 'total 8   ']), 'ls -la\ntotal 8');
});

test('the empty screen below the last line is not part of the copy', () => {
  assert.equal(snapshotText(['$ echo hi', 'hi', '', '   ', '']), '$ echo hi\nhi');
});

test('blank rows inside the screen stay — they are part of the output', () => {
  assert.equal(snapshotText(['first', '', 'third']), 'first\n\nthird');
});

test('an empty screen gives empty text, not a pile of newlines', () => {
  assert.equal(snapshotText(['', '', '']), '');
  assert.equal(snapshotText([]), '');
  assert.equal(snapshotText(null), '');
});

test('a row that is missing does not break the snapshot', () => {
  assert.equal(snapshotText(['ok', null, 'still ok']), 'ok\n\nstill ok');
});

test('a paragraph is a run of lines with no blank line in it', () => {
  const cut = chunks('one\ntwo\n\nthree');
  assert.deepEqual(cut.map((c) => c.para), [true, false, true]);
  assert.deepEqual(cut.map((c) => c.text), ['one\ntwo\n', '\n', 'three']);
});

test('the chunks put back together are the text they came from', () => {
  // The copy window is laid out from these, so a selection dragged across it
  // reads as it looks only while this holds.
  for (const text of [
    'one\ntwo\n\nthree',
    '\n\nleading blanks\n',
    'trailing blank\n\n',
    'no blanks at all',
    '   \nspaces are blank\n \n',
  ]) assert.equal(chunks(text).map((c) => c.text).join(''), text);
});

test('a line of spaces is blank, and belongs to no paragraph', () => {
  const cut = chunks('above\n   \nbelow');
  assert.deepEqual(cut.map((c) => c.para), [true, false, true]);
});

test('nothing on screen offers nothing to pick', () => {
  assert.deepEqual(chunks(''), []);
  assert.deepEqual(chunks(null), []);
});

test('picked paragraphs come out separated by the blank line that separated them', () => {
  assert.equal(pickedText(['one\ntwo\n', 'four\n']), 'one\ntwo\n\nfour');
});

test('one paragraph comes out without a trailing newline', () => {
  // It is pasted into a shell as often as into a message, and a newline there
  // is a command nobody typed.
  assert.equal(pickedText(['make check\n']), 'make check');
});

test('nothing picked is empty text, not a blank line', () => {
  assert.equal(pickedText([]), '');
  assert.equal(pickedText(null), '');
  assert.equal(pickedText(['\n', '  \n']), '');
});

// Picks made on several screens of a program's own view (the copy window over the
// alternate screen, 2026-10-31): the screen further back is earlier in the
// conversation, and on one screen the order is the screen's.
test('picks from screens further back come first', () => {
  assert.deepEqual(picksInOrder([
    { text: 'now b', depth: 0, index: 1 },
    { text: 'back a', depth: 12, index: 0 },
    { text: 'now a', depth: 0, index: 0 },
    { text: 'back b', depth: 12, index: 3 },
  ]), ['back a', 'back b', 'now a', 'now b']);
});

test('a paragraph picked on two screens is copied once', () => {
  assert.deepEqual(picksInOrder([
    { text: 'same', depth: 4, index: 5 },
    { text: 'same', depth: 0, index: 1 },
  ]), ['same']);
  assert.deepEqual(picksInOrder([]), []);
  assert.deepEqual(picksInOrder(null), []);
});

// One paragraph seen on two screens of a program's own view (2026-10-31): the
// screen's edge cuts it at a row, so one screen holds its head and the next its
// tail or the whole of it. Reported as the marks coming and going with the scroll
// while the paragraph matched only when it was whole on both.
test('a paragraph cut by the screen edge is the paragraph it is part of', () => {
  const whole = 'First line of the answer\nsecond line goes on\nthird line ends it';
  assert.equal(samePara(whole, whole), whole);
  // cut at the bottom edge: the head
  assert.equal(samePara('First line of the answer\nsecond line goes on', whole), whole);
  // cut at the top edge: the tail
  assert.equal(samePara(whole, 'second line goes on\nthird line ends it'), whole);
});

test('a head and a tail seen on two screens join into the paragraph', () => {
  const head = 'First line of the answer\nsecond line goes on';
  const tail = 'second line goes on\nthird line ends it';
  const whole = 'First line of the answer\nsecond line goes on\nthird line ends it';
  assert.equal(samePara(head, tail), whole);
  assert.equal(samePara(tail, head), whole);
});

test('a paragraph the copy window joined is cut mid-line, not at a row', () => {
  // What the program wrapped is joined back into one line, so the head of a
  // paragraph cut by the screen's edge ends mid-sentence.
  const whole = 'A long sentence that the program wrapped over three rows of the pane';
  const head = 'A long sentence that the program wrapped';
  const tail = 'program wrapped over three rows of the pane';
  assert.equal(samePara(head, whole), whole);
  assert.equal(samePara(whole, tail), whole);
  assert.equal(samePara(head, tail), whole);
  assert.equal(samePara(tail, head), whole);
});

test('trailing newlines are not a difference', () => {
  assert.equal(samePara('one line here, long enough\n', 'one line here, long enough'), 'one line here, long enough');
});

test('a short line in common is not the same paragraph', () => {
  // `}` closes half the code blocks on a screen; taking it for a match would mark
  // a paragraph nobody picked and copy it.
  assert.equal(samePara('if (x) {\n  run()\n}', '}\nelse branch follows'), null);
  assert.equal(samePara('ok', 'ok\nand more text after it'), null);
  assert.equal(samePara('alpha paragraph here', 'beta paragraph there'), null);
});

// Measured 2026-10-31 off a resumed Gemini CLI session at 57 columns: its own
// scrollbar is a grey block in the last column, on whatever row the thumb is at.
test("a program's own scrollbar is not text", () => {
  const row = `  Wield 4 + 3 с шансом) в 0333 §6 как отложенные до${' '.repeat(5)}\x1b[38;5;244m█`;
  assert.equal(dropScrollbar(row, 57), `  Wield 4 + 3 с шансом) в 0333 §6 как отложенные до${' '.repeat(5)}\x1b[38;5;244m`);
  const boxed = `       \x1b[38;5;244m│\x1b[39m    \x1b[38;5;248m█`;
  const full = `${' '.repeat(44)}${boxed}`;
  assert.ok(!dropScrollbar(full, 57).includes('█'), 'the thumb beside a box border stayed');
});

// While a swipe scrolls the program, the live pane is what shows, and the picks
// are marked on its rows (2026-10-31, reported as the marks going out on every
// swipe).
test('the rows of the live pane that show a pick', () => {
  const cols = 30;
  const bar = (s) => `${s.padEnd(cols - 1)}█`;
  const lines = [
    'wrapped over two rows of',
    'the pane, cut at the top',
    '',
    'not picked at all, this one',
    '',
    bar('First line of the answer'),
    'second line goes on',
    '',
    '}',
  ];
  const picks = [
    { text: 'A paragraph **wrapped** over two rows of the pane, cut at the top' },
    { text: 'First line of the answer second line goes on third line ends it' },
    { text: 'return the answer;\n}' }, // `}` alone is too little in common
  ];
  assert.deepEqual(pickedRows(lines, picks, cols), [{ from: 0, to: 2 }, { from: 5, to: 7 }]);
  assert.deepEqual(pickedRows(lines, [], cols), []);
});

test('a block that is text stays', () => {
  // Not in the last column, or glued to the text before it.
  assert.equal(dropScrollbar('progress ███   ', 57), 'progress ███   ');
  const glued = `${'x'.repeat(56)}█`;
  assert.equal(dropScrollbar(glued, 57), glued);
});

test('bold closed at the screen edge is still the paragraph', () => {
  // The cut row's bold is closed where the screen ends and opened again at the
  // top of the next one: neither is in the whole.
  const whole = '  **2. Каскад атак с шансом прока (4 атаки правой + 3\n  атаки левой на 130 %!)**';
  assert.equal(samePara('  **2. Каскад атак с шансом прока (4 атаки правой + 3**', whole), whole);
  assert.equal(samePara('       **атак левой рукой)!**\n   * На слабой прокачке у тебя',
    '  проверка (3 **атак левой рукой)!**\n   * На слабой прокачке у тебя'),
  '  проверка (3 **атак левой рукой)!**\n   * На слабой прокачке у тебя');
});

test('a pick inside another is copied once', () => {
  assert.deepEqual(picksInOrder([
    { text: 'the whole of a paragraph that was cut', depth: 0, index: 0 },
    { text: 'the whole of a paragraph', depth: 3, index: 5 },
  ]), ['the whole of a paragraph that was cut']);
});

// --- the Markdown the pane drew --------------------------------------------
// The shapes below were measured off four live panes (Claude Code 2.1.x) rather
// than invented: bold is set per word, an inline code span is the light blue
// `38;5;153` and is split per word too, and the pink beside it is chrome.
const B = (s) => `\x1b[1m${s}\x1b[0m`;
const C = (s) => `\x1b[38;5;153m${s}\x1b[39m`;

test('bold comes back as bold, word by word or not', () => {
  assert.equal(markdownFrom(`${B('Важная')} ${B('поправка,')} ${B('без')} неё нет`),
    '**Важная поправка, без** неё нет');
  assert.equal(markdownFrom(`${B('одно')} слово`), '**одно** слово');
});

test('the light blue is a backtick, and two of them side by side are one span', () => {
  assert.equal(markdownFrom(`Прогон ${C('make')} ${C('check')} прошёл`), 'Прогон `make check` прошёл');
  assert.equal(markdownFrom(`в ${C('scripts/x.py')}.`), 'в `scripts/x.py`.');
});

test('a run the pane wrapped is one run, and a paragraph break is not', () => {
  // The renderer closes the attribute at the end of a line and opens it again on
  // the next: one newline is the wrap, two is another paragraph.
  assert.equal(markdownFrom(`${B('Важная')}\n  ${B('поправка')}`), '**Важная\n  поправка**');
  assert.equal(markdownFrom(`${B('Первый')}\n\n${B('Второй')}`), '**Первый**\n\n**Второй**');
});

test('the marks never wrap the space beside the word', () => {
  // `** foo**` is two asterisks and a word to every Markdown reader there is.
  assert.equal(markdownFrom(`\x1b[1m слово \x1b[0mдальше`), ' **слово** дальше');
});

test('chrome keeps its colours and gets no marks', () => {
  assert.equal(markdownFrom('\x1b[38;5;211m⏵⏵ bypass permissions on\x1b[39m'),
    '⏵⏵ bypass permissions on');
  assert.equal(markdownFrom('\x1b[2mctx 22%\x1b[0m | Opus 4.8'), 'ctx 22% | Opus 4.8');
});

test('an extended colour is one parameter list, not a pile of them', () => {
  // Read parameter by parameter, the `5` of `38;5;153` is a colour of its own and
  // the `153` sets a code span that nobody asked for.
  assert.equal(markdownFrom('\x1b[38;5;244mgrey\x1b[39m'), 'grey');
  assert.equal(markdownFrom('\x1b[38;2;10;20;30mtruecolor\x1b[39m'), 'truecolor');
});

test('bold inside a code span carries both marks, code first', () => {
  assert.equal(markdownFrom('\x1b[1m\x1b[38;5;153mmake\x1b[39m\x1b[0m'), '**`make`**');
});

test('text with no escapes in it gets no marks — and its paragraph is still joined', () => {
  // The inline pass has nothing to read without attributes; the block passes still
  // run, and two lines at one indent are a paragraph the pane broke.
  assert.equal(markdownFrom('plain text\nsecond line'), 'plain text second line');
  assert.equal(markdownFrom('plain text\n\nsecond paragraph'), 'plain text\n\nsecond paragraph');
  assert.equal(markdownFrom(''), '');
  assert.equal(markdownFrom(null), '');
});

test('an escape that is not SGR is dropped rather than shown', () => {
  assert.equal(markdownFrom('a\x1b[2Kb\x1b[Hc'), 'abc');
});

// --- the table the pane drew -----------------------------------------------
// The block below is the real one measured off a live pane (Claude Code 2.1.x):
// three columns, an inner rule between every logical row, and cells that wrap
// down two physical rows.
const TABLE = [
  '  ┌──────────────────────┬──────────┬──────────┐',
  '  │      Приложение      │  Время   │ Открытий │',
  '  ├──────────────────────┼──────────┼──────────┤',
  '  │ Советские            │ 8.5 мин  │ 98       │',
  '  │ мультфильмы          │          │          │',
  '  ├──────────────────────┼──────────┼──────────┤',
  '  │ BSPlayer             │ 0.8 мин  │ 24       │',
  '  └──────────────────────┴──────────┴──────────┘',
].join('\n');

test('a box table becomes a Markdown table, header first', () => {
  assert.equal(tablesFrom(TABLE), [
    '| Приложение | Время | Открытий |',
    '| --- | --- | --- |',
    '| Советские мультфильмы | 8.5 мин | 98 |',
    '| BSPlayer | 0.8 мин | 24 |',
  ].join('\n'));
});

test('a wrapped cell is joined by the space the wrap ate', () => {
  const md = tablesFrom(TABLE).split('\n');
  assert.ok(md.some((l) => l.includes('Советские мультфильмы')), md.join('\n'));
});

test('the text around a table is left exactly as it was', () => {
  const doc = `before\n\n${TABLE}\n\nafter`;
  const md = tablesFrom(doc);
  assert.ok(md.startsWith('before\n\n'), md);
  assert.ok(md.endsWith('\n\nafter'), md);
});

test('a box round prose is not a table — no column junction, left alone', () => {
  // The agent's own input box, and any note/callout: `╭────╮` has no `┬`.
  const box = ['  ╭────────────╮', '  │ > type here │', '  ╰────────────╯'].join('\n');
  assert.equal(tablesFrom(box), box);
});

test('a numbered list in prose is not a table', () => {
  const prose = '1. первый\n2. второй\n\nобычный текст без рамок';
  assert.equal(tablesFrom(prose), prose);
});

test('a pipe inside a cell is escaped, not left to end the cell', () => {
  const t = [
    '┌──────┬──────┐',
    '│ a|b  │ c    │',
    '├──────┼──────┤',
    '│ d    │ e    │',
    '└──────┴──────┘',
  ].join('\n');
  const md = tablesFrom(t).split('\n');
  assert.equal(md[0], '| a\\|b | c |');
});

test('bold and code inside a cell survive the table pass', () => {
  // markdownFrom runs the inline pass first, so a cell can already hold `**`.
  const styled = [
    '┌──────────────┬──────┐',
    `│ \x1b[1m63\x1b[0m \x1b[38;5;153mиз\x1b[39m 63 │ да   │`,
    '├──────────────┼──────┤',
    '│ прочерк      │ нет  │',
    '└──────────────┴──────┘',
  ].join('\n');
  const md = markdownFrom(styled).split('\n');
  assert.equal(md[0], '| **63** `из` 63 | да |');
});

test('a table with no inner rules keeps each line as its own row', () => {
  const t = [
    '┌──────┬──────┐',
    '│ a    │ b    │',
    '│ c    │ d    │',
    '└──────┴──────┘',
  ].join('\n');
  assert.equal(tablesFrom(t), [
    '| a | b |',
    '| --- | --- |',
    '| c | d |',
  ].join('\n'));
});

// --- where the text sits in its cell ---------------------------------------
const mk = (...rows) => rows.join('\n');

test('the padding is read off the data rows, and a centred header decides nothing', () => {
  // The measured table: Claude Code centres every header (`│      Приложение      │`
  // over `│ Советские            │`), and its data cells are padded on the right —
  // left-aligned, which Markdown writes as plain `---`. Three columns, so three.
  assert.equal(tablesFrom(TABLE).split('\n')[1], '| --- | --- | --- |');
});

test('a column with the room in front of the text is right-aligned', () => {
  const t = mk(
    '┌────────────┬────────┐',
    '│    Товар   │  Штук  │',
    '├────────────┼────────┤',
    '│ Болты      │    12  │',
    '├────────────┼────────┤',
    '│ Гайки      │   240  │',
    '└────────────┴────────┘',
  );
  assert.equal(tablesFrom(t).split('\n')[1], '| --- | ---: |');
});

test('a column padded on both sides is centred', () => {
  const t = mk(
    '┌────────────┬────────────┐',
    '│ Файл       │   Статус   │',
    '├────────────┼────────────┤',
    '│ app.js     │    есть    │',
    '├────────────┼────────────┤',
    '│ sw.js      │    нет     │',
    '└────────────┴────────────┘',
  );
  assert.equal(tablesFrom(t).split('\n')[1], '| --- | :---: |');
});

test('a cell filled to its width says nothing, and nothing is claimed', () => {
  // No padding to read: `---` rather than a guess.
  const t = mk(
    '┌──────┬──────┐',
    '│ abcd │ efgh │',
    '├──────┼──────┤',
    '│ ijkl │ mnop │',
    '└──────┴──────┘',
  );
  assert.equal(tablesFrom(t).split('\n')[1], '| --- | --- |');
});

test('one space on each side is not evidence of centring', () => {
  // That is what a cell gets when it fills the column, and it happens on every
  // left-aligned table with a value as wide as its column.
  const t = mk(
    '┌────────┬────────┐',
    '│ Ключ   │ Знач   │',
    '├────────┼────────┤',
    '│ раз    │ 1      │',
    '└────────┴────────┘',
  );
  assert.equal(tablesFrom(t).split('\n')[1], '| --- | --- |');
});

test('padding that disagrees between rows is not an alignment', () => {
  const t = mk(
    '┌──────────┬──────────┐',
    '│ Строка   │ Числа    │',
    '├──────────┼──────────┤',
    '│ первая   │     12   │',
    '├──────────┼──────────┤',
    '│ вторая   │ 240      │',
    '└──────────┴──────────┘',
  );
  assert.equal(tablesFrom(t).split('\n')[1], '| --- | --- |');
});

test('a header without data rows leaves every column plain', () => {
  const t = mk(
    '┌────────────┬────────────┐',
    '│   Только   │   шапка    │',
    '└────────────┴────────────┘',
  );
  assert.equal(tablesFrom(t).split('\n')[1], '| --- | --- |');
});

test('a wrapped cell contributes each of its fragments to the reading', () => {
  const t = mk(
    '┌────────────┬────────┐',
    '│  Что       │  Штук  │',
    '├────────────┼────────┤',
    '│ длинное    │    12  │',
    '│ название   │        │',
    '└────────────┴────────┘',
  );
  const md = tablesFrom(t).split('\n');
  assert.equal(md[1], '| --- | ---: |');
  assert.equal(md[2], '| длинное название | 12 |');
});

// --- the link the terminal made clickable ----------------------------------
// Measured off the owner's own panes: 72 escape bytes survived a screenful of
// scrollback before this, every one of them OSC 8.
const link = (uri, text) => `\x1b]8;id=42;${uri}\x1b\\${text}\x1b]8;;\x1b\\`;

test('a bare URL made clickable keeps its text and loses the sequences', () => {
  assert.equal(markdownFrom(`см. ${link('https://ya.ru/x', 'https://ya.ru/x')} там`),
    'см. https://ya.ru/x там');
});

test('a path an agent printed is not turned into a file:// link', () => {
  // `[STATE.md](file:///home/…/STATE.md)` is worse to paste than `STATE.md`.
  assert.equal(markdownFrom(link('file:///home/dms/work/yarr/STATE.md', 'STATE.md')), 'STATE.md');
});

test('text that is not its own address comes back as a Markdown link', () => {
  assert.equal(markdownFrom(link('https://example.org/doc', 'документация')),
    '[документация](https://example.org/doc)');
});

test('an address with a paren in it takes the angle-bracket form', () => {
  assert.equal(markdownFrom(link('https://ru.wikipedia.org/wiki/Ключ_(замок)', 'ключ')),
    '[ключ](<https://ru.wikipedia.org/wiki/Ключ_(замок)>)');
});

test('a label the pane broke over two spans keeps its text and makes no link', () => {
  // The pane re-opens the hyperlink on every physical line it covers, so a wrapped
  // label arrives as two spans of one address. A link labelled half a sentence is
  // worse than the sentence.
  const uri = 'https://example.org/doc';
  assert.equal(markdownFrom(`${link(uri, 'первая')}\n  ${link(uri, 'вторая')}`), 'первая\n  вторая');
  assert.equal(markdownFrom(link(uri, 'первая\n  вторая')), 'первая\n  вторая');
});

test('a bare URL the pane wrapped comes out whole and once', () => {
  // Measured on three of the owner's four panes: `…/yarr.g` and `it` on the next
  // line, which the first version turned into two links, one labelled `it`.
  const uri = 'http://127.0.0.1:3030/hitromudr/yarr.git';
  const wrapped = `${link(uri, 'http://127.0.0.1:3030/hitromudr/yarr.g')}\n  ${link(uri, 'it')}`;
  assert.equal(markdownFrom(wrapped), uri);
});

test('a URL whose link covers its first row only is still one URL', () => {
  // The login screen of Claude Code 2.1.308, captured off a private stand at 51
  // columns: the OSC 8 span holds the whole address but only the first row of its
  // text, and the rows under it are bare. Read as prose they were joined with a
  // space at every row — reported from a pane 252 wide, where the one space split
  // the URL in two.
  const uri = 'https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a'
    + '&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth'
    + '&scope=user%3Aprofile&state=6bzYijykrdjDCZf1vi-l8WAxdFE4P80WcvBbLfDwgow';
  for (const cols of [51, 120]) {
    const rows = uri.match(new RegExp(`.{1,${cols}}`, 'g'));
    const pane = ` Browser didn't open? Use the url below to sign in\n\n${link(uri, rows[0])}\n`
      + `${rows.slice(1).join('\n')}\n\n\x1b[39m Paste code here if prompted >`;
    assert.equal(markdownFrom(pane, cols),
      ` Browser didn't open? Use the url below to sign in\n\n${uri}\n\n Paste code here if prompted >`);
  }
});

test('bare rows under a link that do not spell the rest of it stay as they are', () => {
  // Only the address itself, letter for letter, is evidence enough to take rows the
  // link does not cover.
  const uri = 'https://example.org/aaa/bbb/ccc';
  const pane = `${link(uri, 'https://example.org/aaa')}\n     /bbb/xxx`;
  assert.equal(markdownFrom(pane), 'https://example.org/aaa\n     /bbb/xxx');
});

test('a word that happens to sit inside its address is left as the word', () => {
  // `yarr` under `…/yarr.git` cannot be told from half a wrapped URL, and rewriting
  // what is on screen into a longer address is the guess that reads as right.
  assert.equal(markdownFrom(link('http://127.0.0.1:3030/hitromudr/yarr.git', 'yarr')), 'yarr');
});

test('a link whose closer never came back is still not left raw', () => {
  // The capture window cuts a sequence in half often enough — 2000 lines end
  // wherever they end.
  assert.equal(markdownFrom('\x1b]8;id=7;https://ya.ru\x1b\\хвост'), 'хвост');
});

test('bold inside a link text survives the link', () => {
  assert.equal(markdownFrom(link('https://example.org/d', `\x1b[1mтут\x1b[0m`)),
    '[**тут**](https://example.org/d)');
});

test('a bell-terminated OSC is read too, not only ESC-backslash', () => {
  assert.equal(markdownFrom('\x1b]8;;https://ya.ru\x07текст\x1b]8;;\x07'),
    '[текст](https://ya.ru)');
});

test('a code span holding a backtick gets a longer fence', () => {
  // Otherwise the span ends at the content's own mark, which reads as the right
  // answer and is not one. No live pane carried this; an agent quoting a backtick
  // would.
  assert.equal(markdownFrom('\x1b[38;5;153ma`b\x1b[39m'), '`` a`b ``');
  assert.equal(markdownFrom('\x1b[38;5;153ma``b\x1b[39m'), '``` a``b ```');
});

test('a URL wrapped with a colour change between its halves is still one URL', () => {
  // Measured on the elect pane: between two spans of one address sits
  // `\n     \x1b[94m` — the pane closes the colour at the end of a line and opens it
  // again on the next, and a gap tested for whitespace with the escapes still in it
  // is never whitespace.
  const uri = 'http://duma.gov.ru/duma/deputies/?letter=&fraction=&district=202';
  const wrapped = `${link(uri, 'http://duma.gov.ru/duma/deputies/?letter=')}\n     \x1b[94m`
    + `${link(uri, '&fraction=&district=202')} -> 404`;
  assert.equal(markdownFrom(wrapped), `${uri} -> 404`);
});

test('the colour reset inside a rejoined URL is not thrown away with it', () => {
  // Dropping a reset leaves the colour on, and one of those colours is what a code
  // span is read from a line later.
  const uri = 'https://example.org/aaa/bbb';
  const wrapped = `${link(uri, 'https://example.org/aaa')}\n  ${link(uri, '/bbb')}`
    + `\x1b[38;5;153mmake\x1b[39m`;
  assert.equal(markdownFrom(wrapped), `${uri}\`make\``);
});

// --- the rule between paragraphs -------------------------------------------
// Measured over four live panes: a lone line of `─` comes in exactly two lengths —
// 40, twenty-four times on one pane and always between two paragraphs, and the
// pane's own width, exactly twice per pane, above and below the `❯`.
test('a rule between paragraphs is the thematic break it was written as', () => {
  assert.equal(rulesFrom('текст\n  ────────────────────\nещё', 163), 'текст\n---\nещё');
});

test("the input box's own frame is left alone, and the width is what says so", () => {
  const frame = '─'.repeat(51);
  assert.equal(rulesFrom(`${frame}\n❯ \n${frame}`, 51), `${frame}\n❯ \n${frame}`);
  // A rule one column short of the pane is still the frame: tmux pads, thumbs
  // resize, and a break of exactly that width has never been seen.
  assert.equal(rulesFrom('─'.repeat(50), 51), '─'.repeat(50));
});

test('with no width given every lone rule reads as a break', () => {
  assert.equal(rulesFrom('─'.repeat(51)), '---');
});

test('a rule with anything else on its line is not a break', () => {
  // A table border carries junctions, a tool line carries text: `tablesFrom` has
  // had its go by now, and what is left with company on the line stays as it is.
  assert.equal(rulesFrom('  ─── и текст\n├────┼────┤', 163), '  ─── и текст\n├────┼────┤');
});

test('a table is still a table, and its borders are not turned into breaks', () => {
  // Order matters: the tables pass runs first and eats its own borders.
  const t = ['┌──────┬──────┐', '│ a    │ b    │', '├──────┼──────┤', '│ c    │ d    │', '└──────┴──────┘'].join('\n');
  assert.equal(markdownFrom(t, 163), ['| a | b |', '| --- | --- |', '| c | d |'].join('\n'));
});

// --- the one header level the pane carries ---------------------------------
// Measured off this program's own pane, Claude Code 2.1.234: a tape of
// `capture-pane -e` while an agent printed all three levels.
//   `# один`  → `\x1b[1;3;4mодин\x1b[0m`   bold + italic + underline
//   `## два`  → `\x1b[1mдва\x1b[0m`        bold, one span
//   `### три` → `\x1b[1mтри\x1b[0m …`      bold, per word
const H1 = (s) => `\x1b[1;3;4m${s}\x1b[0m`;

test('an underlined line is the first-level header it was written as', () => {
  assert.equal(markdownFrom(`  ${H1('Уровень один')}`), '  # Уровень один');
});

test('the levels the pane draws as bold stay bold', () => {
  // `##` comes as one span, `###` per word, and reading that difference as a level
  // would be reading a line-breaking decision.
  assert.equal(markdownFrom(`  \x1b[1mУровень два\x1b[0m`), '  **Уровень два**');
  assert.equal(markdownFrom(`  \x1b[1mУровень\x1b[0m \x1b[1mтри\x1b[0m`), '  **Уровень три**');
});

test('a header the pane wrapped is one header, not two', () => {
  assert.equal(headingsFrom(`  ${H1('Очень длинный')}\n  ${H1('заголовок')}`),
    '  # Очень длинный заголовок');
});

test('a blank line ends the header, so the next one is its own', () => {
  assert.equal(headingsFrom(`  ${H1('Первый')}\n\n  ${H1('Второй')}`),
    '  # Первый\n\n  # Второй');
});

test('a line only partly underlined is no header', () => {
  // An underline inside prose — nothing on the owner's panes carries one, and a
  // header is the whole line or it is not a header.
  assert.equal(headingsFrom(`  \x1b[4mслово\x1b[24m в строке`), '  \x1b[4mслово\x1b[24m в строке');
});

test('the underline that opens on one line and closes on the next is followed', () => {
  // The pane closes a region at the end of a line and opens it again on the next,
  // and this has to read the state across the break rather than per line.
  assert.equal(headingsFrom(`\x1b[4mПервая\nВторая\x1b[24m`), '# Первая Вторая');
});

test('the spaces of an underlined line do not decide it', () => {
  // A pad of underlined trailing spaces is what tmux gives a full-width row.
  assert.equal(headingsFrom(`  \x1b[1;3;4mЗаголовок    \x1b[0m`), '  # Заголовок');
});

test('text with no escapes has no headers to find', () => {
  assert.equal(headingsFrom('# уже написано так\nи текст'), '# уже написано так\nи текст');
});

test('a wrapped header reopens the underline per line, and the reset lands on the next', () => {
  // The exact shape off the tape (Claude Code 2.1.234, pane 47 columns): every
  // physical line carries `1;3;4` of its own, the trailing space sits inside the
  // region, and the reset of the third line arrives at the start of the fourth,
  // ahead of its indent. Four lines, one header.
  const taped = '  \x1b[1;3;4mОчень длинный заголовок первого уровня, \x1b[0m\n'
    + '  \x1b[1;3;4mкоторый заведомо не влезает в сорок семь \x1b[0m\n'
    + '  \x1b[1;3;4mстолбцов и потому будет перенесён панелью на\n'
    + '\x1b[0m  \x1b[1;3;4mдве или три строки подряд\x1b[0m';
  assert.equal(markdownFrom(taped, 47),
    '  # Очень длинный заголовок первого уровня, который заведомо не влезает'
    + ' в сорок семь столбцов и потому будет перенесён панелью на две или три строки подряд');
});

test('every level below the first is the same bold, down to the sixth', () => {
  // `####`, `#####` and `######` are drawn `\x1b[1m` — the same as `##` and `###`.
  // Measured on the same tape: there is no seventh shape to look for.
  for (const word of ['четыре', 'пять', 'шесть']) {
    assert.equal(markdownFrom(`  \x1b[1mУровень ${word}\x1b[0m`), `  **Уровень ${word}**`);
  }
});

// --- the paragraph the pane broke at its own width -------------------------
// The shapes are the measured ones: at 47 columns the renderer wraps at word
// boundaries and keeps no space, a paragraph's lines all sit at the agent's own
// two-column margin, and a `●` line's continuation sits at the column after the
// marker.
test('a paragraph broken by the pane comes back as one line', () => {
  const pane = [
    '  За пять лет изменились не позиции партий, а',
    '  то, что палата пишет законы. Единогласие',
    '  осталось прежним; сместился поток.',
  ].join('\n');
  assert.equal(unwrapFrom(pane),
    '  За пять лет изменились не позиции партий, а то, что палата пишет законы.'
    + ' Единогласие осталось прежним; сместился поток.');
});

test('a blank line is where one paragraph ends and the next begins', () => {
  const pane = '  первый абзац\n  и его хвост\n\n  второй абзац\n  и его хвост';
  assert.equal(unwrapFrom(pane), '  первый абзац и его хвост\n\n  второй абзац и его хвост');
});

test("the sentence after the agent's own marker joins at the column after it", () => {
  // `●` at 0, its continuation at 2 — 941 times in the tape.
  assert.equal(unwrapFrom('● Начало фразы, которая\n  продолжается ниже'),
    '● Начало фразы, которая продолжается ниже');
  // And a second marker is a second sentence, not a continuation.
  assert.equal(unwrapFrom('● Первая\n● Вторая'), '● Первая\n● Вторая');
});

test("a tool's output keeps every break it has", () => {
  // `⎿` at 2 with its output at 5: those breaks are the output, not a wrap.
  const pane = '  ⎿  rc=0\n     первая строка вывода\n     вторая строка вывода';
  assert.equal(unwrapFrom(pane), pane);
});

test('a code block keeps its breaks, being deeper than the margin', () => {
  const pane = '    const a = 1;\n    const b = 2;';
  assert.equal(unwrapFrom(pane), pane);
});

// --- the script that could not be copied -----------------------------------
// A fenced block is drawn at the agent's own two-column margin, not deeper —
// measured on this program's own pane at 56 columns, printing a shell script
// through the same renderer that draws everything else here. So the paragraph
// rule met it as prose and the copy came out unusable in both directions at
// once: the lines it wrote were glued together, and the line the pane wrapped
// stayed in two pieces.
test("a script's own lines are not glued into one", () => {
  const pane = '  #!/bin/sh\n  set -eu\n  for f in *.md; do echo "$f"; done';
  assert.equal(unwrapFrom(pane, 56), pane);
});

test('a code line the pane wrapped comes back whole, though its tail is shallower', () => {
  // The two rows verbatim off that pane: the line sits at six, its continuation at
  // the block's own margin of two, and the row stops 54 columns into 56 because
  // `панели,` needed seven more.
  const pane = "      printf 'эта строка внутри блока намеренно длиннее"
    + "\n  панели, чтобы рисовальщик обязан был её перенести\\n'";
  assert.equal(unwrapFrom(pane, 56),
    "      printf 'эта строка внутри блока намеренно длиннее панели,"
    + " чтобы рисовальщик обязан был её перенести\\n'");
});

test('a dedent is not a wrap', () => {
  // `ok=1` at six and `fi` at two: shallower, like a continuation, and the width
  // is what tells them apart — `fi` would have fitted with room to spare.
  const pane = '      ok=1\n  fi';
  assert.equal(unwrapFrom(pane, 56), pane);
});

// --- the line tmux wrapped -------------------------------------------------
// Reported as a copied line coming out in pieces, a newline or a space at the end
// of each. The capture was taken without `-J`, so every row tmux wrapped came back
// as a row of its own and this pass guessed: a space where it read prose, a break
// where it did not, and both in the middle of an address. Measured on a shell at 51
// columns — `185.250.4` / `7.112` — and on the agent's own history after a resize,
// where tmux re-cuts what was drawn wider: `Если н` / `ужен`. Now tmux joins its own
// wraps, and what reaches this pass is wider than the pane.
test('a line tmux joined stays one line, and the line after it stays its own', () => {
  // Verbatim off the shell at 51 columns, captured with `-J`.
  const pane = [
    "bash-5.2$ echo 'git clone ssh://gitmirror@185.250.47.112/srv/git-mirror/pockterm.git"
      + " && cd pockterm && make check && echo a very long sentence here with many words in it"
      + " that goes on'; echo next line; printf '%s\\n' '  - item one' '1. numbered'",
    'git clone ssh://gitmirror@185.250.47.112/srv/git-mirror/pockterm.git && cd pockterm'
      + ' && make check && echo a very long sentence here with many words in it that goes on',
    'next line',
    '  - item one',
    '1. numbered',
    'bash-5.2$',
  ].join('\n');
  assert.equal(markdownFrom(pane, 51), pane);
});

test('the room is measured on the row the line ends with, not on what was joined', () => {
  // The first two rows are a wrap, and the second stops with room for `Дальше`:
  // the third is a line of its own. Measured on the joined text, the room had
  // always run out after the first join, and the whole block became one line.
  const pane = '  первая строка абзаца, которая\n  кончается тут.\n  Дальше своё';
  assert.equal(unwrapFrom(pane, 33), '  первая строка абзаца, которая кончается тут.\n  Дальше своё');
});

test('a list is a list, and its items are not glued into a sentence', () => {
  const pane = '  - первый пункт\n  - второй пункт\n  1. и нумерованный\n  2. второй';
  assert.equal(unwrapFrom(pane), pane);
});

test('a table, a rule and a header are each their own line', () => {
  const pane = '| a | b |\n| --- | --- |\n| c | d |\n---\n  # Заголовок\n  и абзац под ним';
  assert.equal(unwrapFrom(pane), '| a | b |\n| --- | --- |\n| c | d |\n---\n  # Заголовок\n  и абзац под ним');
});

test('the whole of it together: a pane paragraph with marks and a wrapped header', () => {
  // 33 columns rather than a round number: the first row is 28 wide and `цифры`
  // needs six more, so this is a pane the renderer really would have broken.
  const src = `  ${H1('Очень длинный')}\n  ${H1('заголовок')}\n\n`
    + '  \x1b[1mВажная\x1b[0m \x1b[1mправка,\x1b[0m без которой\n  цифры читаются неверно.';
  assert.equal(markdownFrom(src, 33),
    '  # Очень длинный заголовок\n\n  **Важная правка,** без которой цифры читаются неверно.');
});

test('a token the pane cut at its edge is joined with nothing between', () => {
  // Measured on the elect pane at 47 columns: `. Всё на чистом Python — в песочнице
  // нет numpy/` filled the row to the edge and `sklearn:` began the next, so the
  // first version of the join wrote `numpy/ sklearn:`.
  const a = '  Всё на чистом Python — в песочнице нет numpy/';
  assert.equal(unwrapFrom(`${a}\n  sklearn:`, a.length + 1),
    '  Всё на чистом Python — в песочнице нет numpy/sklearn:');
});

// Reported 2026-12-11 as long links pasting with breaks in them: an OAuth URL the
// agent put in a code block reached the browser with a space inside `scope`, and
// Google answered `invalid=[https://www.googleapis, .com/auth/youtube]`. A code
// block's renderer cuts a token wider than the row exactly at the edge, inside the
// token, and a word-wrapping renderer never ends a row there otherwise.
// Verbatim off Claude Code 2.1.345 fullscreen at 51 columns (`capture-pane -e -J`).
const CODE_BLOCK_51 = [
  "  \x1b[38;5;153mcurl -s 'https://accounts.google.com/o/oauth2/aut",
  '\x1b[39m  \x1b[38;5;153mh?client_id=772394309428-1taeeftibjsolbd1ndhblt9a',
  '\x1b[39m  \x1b[38;5;153mcn4h4dvn.apps.googleusercontent.com&redirect_uri=',
  "\x1b[39m  \x1b[38;5;153mhttp%3A%2F%2Flocalhost'\x1b[39m                          ",
  '      \x1b[38;5;153mhttps://accounts.google.com/o/oauth2/auth?cli',
  '\x1b[39m  \x1b[38;5;153ment_id=772394309428-1taeeftibjsolbd1ndhblt9acn4h4',
  '\x1b[39m  \x1b[38;5;153mdvn.apps.googleusercontent.com\x1b[39m                   ',
  '  \x1b[38;5;153mgit clone https://github.com/example/project.git ',
  '\x1b[39m  \x1b[38;5;153m&& cd project && make build && make test && make ',
  '\x1b[39m  \x1b[38;5;153minstall PREFIX=/usr/local\x1b[39m                        ',
  '  \x1b[38;5;153mecho ok\x1b[39m                                          ',
].join('\n');

test('a token wider than the row is put back whole, without a space or a break', () => {
  // The window drops each row's padding (`snapshotText`), as it does here.
  assert.equal(snapshotText(markdownFrom(CODE_BLOCK_51, 51).split('\n')), [
    "  `curl -s 'https://accounts.google.com/o/oauth2/auth?client_id=772394309428-1taeeftibjsolbd1ndhblt9acn4h4dvn"
      + ".apps.googleusercontent.com&redirect_uri=http%3A%2F%2Flocalhost'",
    '      https://accounts.google.com/o/oauth2/auth?client_id=772394309428-1taeeftibjsolbd1ndhblt9acn4h4dvn'
      + '.apps.googleusercontent.com',
    // Wrapped between words, 50 of 51 columns: the space goes back.
    '  git clone https://github.com/example/project.git && cd project && make build && make test'
      + ' && make install PREFIX=/usr/local',
    '  echo ok`',
  ].join('\n'));
});

test('a URL cut across three full rows at 120 columns comes back as the URL', () => {
  // The owner's own case at the width of a laptop: 457 characters copied as 459.
  const url = 'https://accounts.google.com/o/oauth2/auth?client_id=772394309428-1taeeftibjsolbd1ndhblt9acn4h4dvn'
    + '.apps.googleusercontent.com&redirect_uri=http%3A%2F%2Flocalhost&response_type=code&scope=https%3A%2F%2F'
    + 'www.googleapis.com%2Fauth%2Fyoutube%20https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fyoutube.upload'
    + '&access_type=offline&prompt=consent';
  const rows = [];
  for (let i = 0; i < url.length; i += 118) rows.push(`  ${url.slice(i, i + 118)}`);
  assert.equal(rows.length, 3);
  assert.equal(unwrapFrom(rows.join('\n'), 120), `  ${url}`);
});

test('a row that ends at the edge with a word is still a wrap between words', () => {
  // The next row is one token, but it stops short: nothing says it was cut.
  const a = '  слово слово слово слово';
  assert.equal(unwrapFrom(`${a}\n  дальше`, a.length), `${a} дальше`);
  // A short row before a long token: the token went to a fresh row, and the space
  // it ate goes back.
  assert.equal(unwrapFrom(`  curl -s\n  ${'x'.repeat(20)}`, 22), `  curl -s ${'x'.repeat(20)}`);
});

test('a line ending in a slash well short of the edge is a line of its own text', () => {
  // Two paths listed one per line. Neither half of the join applies: the row ends
  // seven columns into a pane forty-seven wide, so the renderer never broke here
  // and there is nothing to put back — gluing them would invent a path.
  assert.equal(unwrapFrom('  data/\n  scripts/', 47), '  data/\n  scripts/');
});

test('a sentence that ends exactly at the edge still gets its space', () => {
  // `.` and `:` end clauses, so they are not in the set — `в самой` + `проверке.` at
  // the edge is a wrap between words and reads as one.
  const a = '  Проверка на живых данных нашла ошибку в самой';
  assert.equal(unwrapFrom(`${a}\n  проверке.`, a.length),
    '  Проверка на живых данных нашла ошибку в самой проверке.');
});

test('the marks this file adds do not count towards the edge', () => {
  // They were never on screen; counting them would fire the guard on a row that
  // never reached the edge and glue two words together.
  // 36 columns: the row is 30 wide as it was drawn and 36 with the marks, so the
  // guard is off where it should be and would have fired if they counted.
  const a = '  **жирное** и `код` в конце строки/';
  assert.equal(unwrapFrom(`${a}\n  дальше`, 36), '  **жирное** и `код` в конце строки/ дальше');
});

// --- stitching a program's scrolled view (2026-11-05) -----------------------
// Reported on the web as "у джемини половина выделенного копируется, половина -
// нет": in selection mode over Gemini CLI (`programCopy`), scrolling the mouse
// wheel down from the top half of a two-screen response to the bottom half
// replaced `#snapshot` with only the new screen and reset the mouse drag anchor
// via `replaceChildren`, so only the second half (~2033 chars) was copied.
test('scrolling down through a Gemini response stitches both screens without the footer in between', () => {
  const cols = 60;
  const bar = (s, thumb = ' ') => `${s.padEnd(cols - 1)}${thumb}`;
  const rule = '─'.repeat(cols);
  const chrome = [
    '',
    '',
    '',
    rule,
    ' YOLO Ctrl+Y',
    rule,
    ' *   продолжай',
    rule,
    ' ctx 20% | gemini-4-argon',
  ];
  const screen1 = [
    bar(`✦ Ниже — концепт развития ${C('contellect')} от сегодняшней точки.`, '█'),
    '',
    bar(`  1. ${B('Где')} ${B('мы')} ${B('сейчас:')}`),
    bar('  Первая длинная строка ответа, которая начинается на первом'),
    ...chrome,
  ].join('\n');
  const screen2 = [
    '  1. **Где мы сейчас:**'.replace(/\*\*/g, ''),
    '  Первая длинная строка ответа, которая начинается на первом',
    '  экране и продолжается уже после прокрутки вниз.',
    bar('  16:37 UTC', '█'),
    ...chrome,
  ].join('\n');

  let st = stitchProgramScreen(null, screen1, cols, 0);
  // Intermediate render without ANSI escapes keeps the ANSI marks from screen 1
  // and appends the newly scrolled rows.
  st = stitchProgramScreen(st, screen2, cols, -1);

  assert.equal(st.viewStart, 2);
  assert.ok(st.text.includes('✦ Ниже — концепт развития `contellect` от сегодняшней точки.'));
  assert.ok(st.text.includes('1. **Где мы сейчас:**'));
  assert.ok(st.text.includes(
    'Первая длинная строка ответа, которая начинается на первом экране и продолжается уже после прокрутки вниз.',
  ));
  assert.ok(st.text.includes('16:37 UTC'));
  // The composer chrome appears only once at the very end, never between the two screens.
  assert.equal(st.text.split('YOLO Ctrl+Y').length - 1, 1);
  // And viewOffset points at the start of screen 2 inside the stitched text.
  assert.ok(st.text.slice(st.viewOffset).startsWith('1. **Где мы сейчас:**'));
});

test('scrolling up prepends earlier rows and mapTextOffset shifts the selection anchor with them', () => {
  const cols = 50;
  const rule = '─'.repeat(cols);
  const chrome = ['', '', '', rule, ' *   prompt', rule];
  const lower = [
    '  Второй абзац ответа после заголовка.',
    '  Третий абзац в самом низу экрана.',
    ...chrome,
  ].join('\n');
  const upper = [
    '✦ Первый абзац в самом верху ответа.',
    '  Второй абзац ответа после заголовка.',
    ...chrome,
  ].join('\n');

  const st1 = stitchProgramScreen(null, lower, cols, 0);
  const anchorInLower = st1.text.indexOf('Третий абзац');
  assert.ok(anchorInLower >= 0);

  const st2 = stitchProgramScreen(st1, upper, cols, 1);
  assert.equal(st2.viewStart, 0);
  const mapped = mapTextOffset(st1.text, st2.text, anchorInLower);
  assert.equal(st2.text.slice(mapped, mapped + 12), 'Третий абзац');
});

