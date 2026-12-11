// The text selection mode shows: a frozen copy of the visible screen.
//
// Kept apart from the DOM so the shaping is testable — what ends up in the
// clipboard is the whole point of the mode, and "why is there a wall of
// blank lines after what I selected" is the complaint it has to avoid.
import { programContentEnd } from './detect.js';

// snapshotText joins the terminal's visible rows into selectable text.
// Right-hand padding and the empty rows below the last line are dropped:
// the terminal pads every row to its full width, and selecting to the
// bottom of the screen would otherwise copy that padding too.
export function snapshotText(lines) {
  const rows = (lines || []).map((l) => String(l == null ? '' : l).replace(/[ \t]+$/, ''));
  while (rows.length && rows[rows.length - 1] === '') rows.pop();
  return rows.join('\n');
}

// The pane is Markdown that has already been drawn, and a copy of the drawing is
// where the Markdown went: `**слово**` reaches the screen as an attribute and
// leaves the clipboard as a bare word. tmux hands those attributes back when asked
// (`capture-pane -e`), and markdownFrom puts the two that carry meaning back into
// the text.
//
// **Bold is `**`** — headers included, an agent's `##` being drawn bold and nothing
// else, so bold is as much as can honestly be recovered of it. **And the light blue
// is a backtick**: that one is a colour rather than a shape, which this repository
// otherwise refuses to read a TUI by, and there is no shape to read instead — an
// inline code span is drawn as coloured text and nothing more. So it is measured
// rather than assumed. Off four live panes, Claude Code 2.1.x: `38;5;153` wrapped
// `apps.cikrf.ru`, `SUMMARY.md`, `scripts/deputy_family_card.py`, `python3`,
// `e4cf208`, `min-width:`, `280px`, `origin/main`, `com.vkontakte.android` — every
// one of them backticked in what the agent wrote. The pink beside it (`38;5;211`,
// `⏵⏵ bypass permissions on`) is chrome, and gets no marks.
const CODE_FG = '153';

// A run is marked word by word, because the renderer sets the attribute per word:
// `\x1b[1mВажная\x1b[0m \x1b[1mпоправка,\x1b[0m` is one `**…**` in the source, and
// `\x1b[38;5;153mmake\x1b[39m \x1b[38;5;153mcheck\x1b[39m` is one `` `make check` ``.
// So neighbours of one style are joined across the space between them — and across
// a single newline, which is where the pane wrapped a sentence. Not across a blank
// line: that is two paragraphs, and joining them would put one pair of marks around
// both.
export function markdownFrom(text, cols = 0) {
  const src = String(text == null ? '' : text);
  // Two passes, inline then block. The inline one turns attributes into `**`/
  // backticks and runs only when there is an attribute to read; the block one
  // turns box tables into Markdown tables and the rules between paragraphs back
  // into `---`, and runs always — an unstyled pane draws both with no colour in
  // them at all.
  const inline = src.includes('\x1b') ? convertInline(headingsFrom(linksFrom(src))) : src;
  return unwrapFrom(rulesFrom(tablesFrom(inline), cols), cols);
}

// A paragraph is one line in the message and several on the pane, and the copy kept
// the pane's. Reported by pasting one into a chat: every break the pane made at its
// own width came out as a break in the message, each continuation carrying the two
// spaces of the pane's own margin — a lesson in a lesson, since the width the lines
// were broken at is the width of a phone and means nothing in a clipboard.
//
// What tells a break the pane made from one the agent wrote is **the shape of the
// block**, and three measurements went into it. At 47 columns the renderer wraps at
// word boundaries and **keeps no space** at the end of the line, so a join has to put
// one back — checked against 42 distinct breaks at the pane's own edge in a tape of
// this session's pane, every one of them between whole words and not one inside a
// token. A paragraph's lines all sit at **one indent** (the agent's own margin, two
// columns), while what is deeper belongs to somebody else: a `⎿` block's output at
// five, a code block further still, and those breaks are real. And a sentence that
// follows the `●` the agent's own speech is marked with continues at **the column
// after the marker** — `●` at 0, its continuation at 2, 941 times in that tape.
//
// **A token wider than the room left on the line is cut, and then the space belongs
// nowhere.** The tape carried none of those, so this shipped without a guard and the
// live panes produced one within the hour: `в песочнице нет numpy/` ended a row at
// the pane's own edge and `sklearn:` began the next, so the join wrote `numpy/
// sklearn:`. The renderer breaks after a `/` as well as at a space — that is a
// break opportunity in anybody's line-breaking algorithm — so where a row ends at
// the edge on one of those characters and the next begins with a letter, the two
// halves are joined with **nothing** between them (`cutToken`).
//
// The edge is measured on the row as the pane drew it, which means the marks this
// file adds have to come off the count first: `**` and backticks and a link's
// brackets are all longer than what was on screen, and only an underestimate is
// safe — it leaves the guard unfired, which is the old behaviour rather than a glued
// pair of words.
//
// What is still not recoverable is a cut through the middle of a plain word: at the
// edge, `в самой` + `проверке.` and `InterestParserTe` + `st.kt` look exactly alike,
// and the pane keeps no evidence of which it was. Measured, not assumed — 42 edge
// breaks in the tape were all between whole words.
const MARKER = /^( {0,1})● /;
// What begins something of its own rather than continuing a sentence.
const STARTS_BLOCK = /^(#{1,6} |> |\||---|[-*+] |\d+[.)] |[●⎿✻✢✽·⏵◯] |\[[ xX✔]\] )/;
const OWN_LINE = /^(#{1,6} |---$|\|)/;

export function unwrapFrom(text, cols = 0) {
  const lines = String(text == null ? '' : text).split('\n');
  const out = [];
  // The row the pane drew last. Whether the next word would have fitted is a
  // question about that row, not about the text already joined: measured on the
  // join, the room had always run out after the first one, and a short last row of
  // a paragraph took the line written under it along.
  let row = null;
  for (const line of lines) {
    const prev = out.length ? out[out.length - 1] : null;
    if (prev !== null && joins(prev, line, cols, row)) {
      const glue = cutToken(row, line, cols) || wideToken(row, line, cols) ? '' : ' ';
      out[out.length - 1] = `${prev.replace(/\s+$/, '')}${glue}${line.trim()}`;
    } else {
      out.push(line);
    }
    row = line;
  }
  return out.join('\n');
}

// Where the pane cut a token rather than wrapping between words. The marks come off
// the count because they were never on screen, and an underestimate only leaves the
// guard unfired.
const CUT_TAIL = /[/_=&]$/;
const drawnLen = (s) => s
  .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
  .replace(/\*\*/g, '')
  .replace(/`/g, '')
  .replace(/^(\s*)#+ /, '$1')
  .replace(/\s+$/, '')
  .length;

// A line wider than the pane is one tmux wrapped and gave back whole (`-J` on the
// capture), and only its last row was drawn beside the break that follows it —
// a shell line is cut at the width, so that row is what is left over. A line the
// agent drew wider and tmux re-cut after a resize was drawn at a width nobody
// knows any more; the remainder answers "not a wrap" more often than not there,
// and a break left standing is the cheap failure.
function lastRow(line, cols) {
  const n = drawnLen(line);
  if (!cols || n <= cols) return n;
  return n - Math.floor((n - 1) / cols) * cols;
}

function cutToken(prev, line, cols) {
  if (!cols) return false;
  if (lastRow(prev, cols) < cols - 1) return false; // the break was chosen, not forced
  if (!CUT_TAIL.test(prev.replace(/\s+$/, ''))) return false;
  return /^[\p{L}\p{N}]/u.test(line.trim());
}

// A token wider than a row, cut by the renderer at the edge. Reported 2026-12-11 as
// long links pasting with breaks in them: an OAuth URL in a code block reached the
// browser with a space inside `scope`. A code block carries no OSC 8 link to rejoin
// it by, and its renderer cuts a token too wide for the row exactly at the edge —
// starting it on the row it is on rather than a fresh one. Measured off Claude Code
// 2.1.345 at 51 and 120 columns: every cut row is exactly `cols` wide, while a row
// broken between words stopped short of it (`project.git` at 50 of 51).
//
// A row that reaches the edge and is one token from margin to edge had no space to
// break at, so the break is a cut. So is a row reaching the edge before a row that
// is itself one token to the edge: that token is wider than a row, and the renderer
// began it where the row before it left off. Two words meeting flush at the edge
// with a long token on the next row look the same and are rare enough to lose.
// A token holds a letter or a digit: a frame drawn to the edge (the input box's
// `─` row above `❯`) is not one, and stays as the old answer left it.
const oneToken = (s) => {
  const t = s.trim().replace(/^● /, '');
  return !/\s/.test(t) && /[\p{L}\p{N}]/u.test(t);
};

function wideToken(row, line, cols) {
  if (!cols || lastRow(row, cols) < cols) return false;
  if (!line.trim()) return false;
  return oneToken(row) || (oneToken(line) && lastRow(line, cols) >= cols);
}

function indentOf(line) { return /^[ \t]*/.exec(line)[0].length; }

// Whether the renderer had to break where it broke — the one question that
// separates a wrap from a line somebody wrote.
//
// It wraps at word boundaries and keeps no space, so its own decision can be
// replayed: the next row's first word goes on this row unless the row plus a
// space plus that word runs past the pane. If it would have fitted, the renderer
// would not have broken there, and the break is the author's.
//
// This is what a copied script was missing. Read by indent alone, `#!/bin/sh`
// and `set -eu` are two lines at the same margin and were joined into one — the
// same rule that puts a wrapped sentence back together destroyed every newline in
// the block. Measured on this program's own pane at 56 columns: rows reach the
// full width, so the edge is `cols` and not one less.
//
// What it cannot answer is two long lines in a row: if the author's line ends
// near the edge and the next begins with a word that would not have fitted, this
// says wrap and is wrong. The signal costs nothing where it is silent — with no
// width to measure against (`cols` 0) the old answer stands.
function roomRanOut(prev, line, cols) {
  if (!cols) return true;
  const word = /^\S+/.exec(line.trim());
  return lastRow(prev, cols) + 1 + drawnLen(word ? word[0] : '') > cols;
}

function joins(prev, line, cols, row = prev) {
  if (!prev.trim() || !line.trim()) return false;
  const bare = prev.trimStart();
  const next = line.trimStart();
  const pi = indentOf(prev);
  const ni = indentOf(line);
  // Deeper than the agent's own margin is something of its own — a tool's output
  // or an indented line of code — and its breaks are the thing itself.
  if (ni > 3) return false;
  if (pi > 3 && ni > 3) return false;
  if (OWN_LINE.test(bare) || /^⎿/.test(bare)) return false;
  if (STARTS_BLOCK.test(next)) return false;
  if (!roomRanOut(row, line, cols)) return false;
  const marker = MARKER.exec(prev);
  if (marker) return ni === pi + 2;
  // A row shallower than the one before it is the other half of the same defect.
  // A code line carrying its own indent wraps back to **the block's margin**, not
  // to its own column — measured on this pane at 56 columns:
  //
  //   6|      printf 'эта строка внутри блока намеренно длиннее
  //   2|  панели, чтобы рисовальщик обязан был её перенести\n'
  //
  // so a rule that wanted the indents equal left that break where it was, and a
  // command came out of the clipboard in two pieces. A dedent that is not a wrap
  // (`ok=1` at six, `fi` at two) is refused by the width above, which is what
  // makes reading this shape safe at all.
  //
  // **Only a row that stopped short of the edge**, though, and that bound was
  // measured too — by running this over the owner's own panes, where the first
  // version glued `printf "%-5` to `s USER=…` and `cat > fa` to `kebin/sudo`,
  // both with a space in the middle of a token. Every such row was **exactly 56
  // columns**: where a command echo runs past the width it is cut where it lands,
  // and a cut is a break with nothing eaten. A row that stopped short lost a
  // space to a word that did not fit, and putting one back is right. On a full
  // row the two are indistinguishable — the sentence ending flush with the edge
  // and the token sliced through look identical — so what is deep keeps its
  // break, where a wrong space is a broken command rather than a missing one.
  // A token wider than the row is the exception: it was cut, not broken, and the
  // continuation of a deep line goes back to the margin all the same (`wideToken`).
  if (pi > 3) return ni <= 2 && !!cols && (lastRow(row, cols) < cols || wideToken(row, line, cols));
  return ni === pi;
}

// `#` is the one header level the pane carries, and it carries it as an underline.
//
// Measured on this program's own pane rather than on somebody's report: a tape of
// `capture-pane -e` sampled every two seconds while an agent printed all three
// levels, 37800 lines of it, Claude Code 2.1.234.
//
//   `# один`     →  `\x1b[1;3;4mодин\x1b[0m`   bold + italic + underline, one span
//   `## два`     →  `\x1b[1mдва\x1b[0m`        bold, one span for the whole line
//   `### три`    →  `\x1b[1mтри\x1b[0m …`      bold, and set per word
//
// The underline is the whole of the signal and it belongs to `#` alone: `1;3;4` is
// the only sequence in that tape that turns underlining on, and four live panes
// carry none at all. So a line whose every visible character is underlined is a
// first-level header and comes back as one; `##` and `###` are bold and stay
// `**bold**`, because telling those two from each other — one span against one per
// word — would be reading a line-breaking decision as a level, and telling either
// from a bold sentence on a line of its own is not possible at all.
//
// Consecutive underlined lines are **one** header: that is a header the pane wrapped,
// and an agent does not write two `#` lines with no blank line between them. The pane
// puts a blank line after a header either way, which is what makes the run safe to
// join.
export function headingsFrom(text) {
  const src = String(text == null ? '' : text);
  if (!src.includes('\x1b')) return src;
  const lines = src.split('\n');
  const st = { under: false };
  const out = [];
  let run = null; // the header being collected, if the line before was one
  for (const line of lines) {
    const marked = underlinedWhole(line, st);
    if (!marked) {
      if (run) { out.push(run); run = null; }
      out.push(line);
      continue;
    }
    if (run) run += ` ${marked.text}`;
    else run = `${marked.indent}# ${marked.text}`;
  }
  if (run) out.push(run);
  return out.join('\n');
}

// Whether every visible character of the line was underlined, and the line without
// its escapes. The state carries across lines: a region opens on one and the pane
// closes it on the next.
function underlinedWhole(line, st) {
  let seen = 0;
  let under = 0;
  let at = 0;
  let m;
  const re = new RegExp(ESC_ANY.source, 'g');
  while ((m = re.exec(line)) !== null) {
    seen += count(line.slice(at, m.index), st, () => { under += 1; });
    at = m.index + m[0].length;
    const sgr = /^\x1b\[([0-9;]*)m$/.exec(m[0]);
    if (sgr) applyUnderline(sgr[1], st);
  }
  seen += count(line.slice(at), st, () => { under += 1; });
  if (!seen || under !== seen) return null;
  const bare = stripEscapes(line);
  return { indent: /^[ \t]*/.exec(bare)[0], text: bare.trim() };
}

// Count the visible, non-space characters of a piece and say how many of them were
// underlined — the spaces of an underlined line are drawn underlined too, and a
// trailing pad of them would otherwise decide the answer.
function count(piece, st, onUnder) {
  let n = 0;
  for (const ch of piece) {
    if (/\s/.test(ch)) continue;
    n += 1;
    if (st.under) onUnder();
  }
  return n;
}

function applyUnderline(params, st) {
  for (const p of (params === '' ? ['0'] : params.split(';'))) {
    if (p === '0' || p === '') st.under = false;
    else if (p === '4') st.under = true;
    else if (p === '24') st.under = false;
  }
}

// A thematic break is drawn as a rule, and a copy of the rule is box glyphs.
//
// Measured over four live panes: a lone line of `─` comes in exactly two lengths.
// **40**, twenty-four times on one pane, always between two paragraphs — that is
// the `---` an agent wrote, and 40 rather than anything relative, on a pane 163
// columns wide. And **the pane's own width**, exactly twice per pane, above and
// below the `❯`: the input box's frame, which is chrome and stays as it is.
//
// So the width is what tells them apart, and it is passed in rather than guessed:
// the page knows its own `cols`, the capture being of its own client's pane. With
// no width given every lone rule reads as a break, which is what an old page or a
// test asking for less would get.
const RULE_ONLY = /^[ \t]*[─━═]{3,}[ \t]*$/;

export function rulesFrom(text, cols = 0) {
  return String(text == null ? '' : text).split('\n').map((line) => {
    if (!RULE_ONLY.test(line)) return line;
    const drawn = line.trim().length;
    if (cols > 0 && drawn >= cols - 1) return line; // the input box's own frame
    return '---';
  }).join('\n');
}

// A link is an escape sequence too, and the one the SGR reader was blind to.
// Found by running this converter over the owner's own live panes: 72 escape bytes
// survived a screenful of scrollback, all of them OSC — `\x1b]8;id=…;<uri>\x1b\`
// around the text, `\x1b]8;;\x1b\` after it. Left in, the copy window shows the
// target twice and the sequences raw.
//
// What is done with the target was measured too. In those panes it is almost
// always the visible text itself — a bare URL the terminal made clickable, or a
// `file:///` path an agent printed — and `[STATE.md](file:///home/…/STATE.md)`
// is worse to paste than `STATE.md`. So the wrapper is dropped and the text kept,
// **except** where the target is an http(s) URL that the text is not: that is the
// `[текст](адрес)` an agent actually wrote, and it goes back as one. Not across a
// line break either — the pane wrapped the text there, and reassembling it is a
// guess this does not need to make.
const OSC8 = /\x1b\]8;[^;\x1b\x07]*;([^\x1b\x07]*)(?:\x1b\\|\x07)([\s\S]*?)\x1b\]8;;(?:\x1b\\|\x07)/g;
// Anything else OSC, and the string terminator a cut-off sequence leaves behind.
const OSC_ANY = /\x1b\][^\x1b\x07]*(?:\x1b\\|\x07)?/g;

// A wrapped link is several spans, and each of them looked like a label. The pane
// re-opens the hyperlink on every physical line it covers, so a bare URL too long
// for the width arrives as `…/yarr.g` and `it` — and the first version made two
// Markdown links out of that, one of them labelled `it`. Caught on the owner's own
// panes, where three of four carried it.
//
// So the spans of one run are joined first, and what is claimed then follows from
// **whether the visible text is part of the address**. It is the address itself,
// drawn as its own label and possibly wrapped: the address goes out once, whole,
// which is the one form a paste can use. It is not: that is the `[текст](адрес)` an
// agent wrote, and it goes back as one — unless the run was wrapped, a label broken
// across lines being worse as a link than as the text it already is.
//
// A single span whose text is a piece of its address stays text and nothing else:
// half a URL, or a short word (`yarr` under `…/yarr.git`) that this has no way to
// tell from one — and rewriting what is on screen into a longer address is the kind
// of guess that reads as the right answer.
//
// **Unless the rows under it spell the rest of the address.** Claude Code's login
// screen (2.1.308, captured at 51 columns) wraps its URL itself and puts the link on
// the first row only: the span carries the whole target, the rows below are bare
// text at column 0. Left to `unwrapFrom` they were joined as prose, a space at every
// row — a URL that does not open. So a span that is the start of its address takes
// the following rows when, escapes and margins off, they are the rest of it letter
// for letter and end exactly where it ends. Anything short of that is the old answer.
const stripSGR = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
// Every escape, whatever kind: what is left is what a person sees.
const ESC_ANY = /\x1b(?:\[[0-9;?]*[A-Za-z]|\][^\x1b\x07]*(?:\x1b\\|\x07)?|[()][A-Za-z0-9]|\\)/g;
const stripEscapes = (s) => s.replace(ESC_ANY, '');

// The bare rows after a link span that spell `rest`, the part of its address the span
// did not draw: where they end in `text`, and the escapes they carried. Null unless
// every row taken is address and nothing else, and the address ends with a row.
function restOf(text, rest) {
  let at = 0;
  let escapes = '';
  while (rest) {
    const nl = text.indexOf('\n', at);
    if (nl < 0) return null;
    const tail = text.slice(at, nl);
    if (stripEscapes(tail).trim()) return null;
    const end = text.indexOf('\n', nl + 1);
    const row = text.slice(nl + 1, end < 0 ? text.length : end);
    const seen = stripEscapes(row).trim();
    if (!seen || !rest.startsWith(seen)) return null;
    escapes += [tail, row].map((s) => (s.match(ESC_ANY) || []).join('')).join('');
    rest = rest.slice(seen.length);
    at = end < 0 ? text.length : end;
  }
  return { at, escapes };
}

function linksFrom(src) {
  if (!src.includes('\x1b]')) return src;
  // Tokenise: link spans, and the text between them.
  const parts = [];
  let at = 0;
  OSC8.lastIndex = 0;
  let m;
  while ((m = OSC8.exec(src)) !== null) {
    if (m.index > at) parts.push({ text: src.slice(at, m.index) });
    parts.push({ uri: m[1], body: m[2] });
    at = m.index + m[0].length;
  }
  if (at < src.length) parts.push({ text: src.slice(at) });

  let out = '';
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.uri === undefined) { out += p.text; continue; }
    // The run: spans of the same address, separated by nothing but the whitespace
    // the wrap left behind.
    const run = [p];
    let j = i + 1;
    while (j < parts.length) {
      const gap = parts[j];
      const next = parts[j + 1];
      if (gap.uri !== undefined && gap.uri === p.uri) { run.push(gap); j += 1; continue; }
      // The gap is whitespace **once the escapes are out of it**: the pane closes
      // the colour at the end of a line and opens it again on the next, so between
      // two spans of one address sits `\n     \x1b[94m`. Measured on the elect pane,
      // where a URL stayed split because of exactly that.
      if (gap.uri === undefined && /^\s*$/.test(stripEscapes(gap.text))
        && (gap.text.match(/\n/g) || []).length <= 1
        && next && next.uri === p.uri) { run.push(gap, next); j += 2; continue; }
      break;
    }
    i = j - 1;
    const spans = run.filter((r) => r.uri !== undefined);
    const bodies = spans.map((r) => r.body).join('');
    const visible = stripSGR(bodies).replace(/\s+/g, '');
    const uri = p.uri.trim();
    const http = /^https?:\/\//i.test(uri);
    const asText = () => run.map((r) => (r.uri === undefined ? r.text : r.body)).join('');
    if (!http || visible === '') { out += asText(); continue; }
    if (uri.includes(visible)) {
      // The address as its own label. Whole and once, wrapped or not — and the
      // escapes of everything it replaces are kept, in order: a colour reset thrown
      // away here would leave the colour on, and one of those colours is what a code
      // span is read from a line later.
      const escapes = () => run
        .map((r) => (((r.uri === undefined ? r.text : r.body).match(ESC_ANY)) || []).join(''))
        .join('');
      const after = parts[j];
      const rest = spans.length === 1 && uri.startsWith(visible) && after && after.uri === undefined
        ? restOf(after.text, uri.slice(visible.length)) : null;
      if (spans.length > 1 || visible === uri) {
        out += uri + escapes();
      } else if (rest) {
        out += uri + escapes() + rest.escapes;
        after.text = after.text.slice(rest.at);
      } else out += asText();
      continue;
    }
    // A label the pane broke — as two spans of one address, or as one span with the
    // break inside it. Either way a link labelled half a sentence is worse than the
    // sentence, and putting it back together is a guess this does not need.
    if (spans.length > 1 || /\n/.test(bodies)) { out += asText(); continue; }
    // A target with a paren or a space in it needs the angle-bracket form, or the
    // first `)` ends the link.
    const target = /[()\s]/.test(uri) ? `<${uri}>` : uri;
    out += `[${bodies}](${target})`;
  }
  return out.replace(OSC_ANY, '');
}

function convertInline(src) {
  const segs = [];
  const st = { bold: false, code: false };
  let at = 0;
  // SGR is read; every other escape sequence is dropped rather than shown.
  const re = /\x1b\[([0-9;]*)m|\x1b\[[0-9;?]*[A-Za-z]|\x1b[()][A-Za-z0-9]/g;
  let m;
  const push = (s) => { if (s) segs.push({ text: s, bold: st.bold, code: st.code }); };
  while ((m = re.exec(src)) !== null) {
    push(src.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[1] !== undefined) applySGR(m[1], st);
  }
  push(src.slice(at));
  return emit(bridge(merge(segs)));
}

function applySGR(params, st) {
  const ps = params === '' ? ['0'] : params.split(';');
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    if (p === '0' || p === '') { st.bold = false; st.code = false; continue; }
    if (p === '1') { st.bold = true; continue; }
    if (p === '22') { st.bold = false; continue; }
    if (p === '39') { st.code = false; continue; }
    // An extended colour is three or five parameters, and the ones after it are
    // not colours of their own: read as such, `38;5;153` would set the code style
    // from a stray `5`.
    if (p === '38') {
      if (ps[i + 1] === '5') { st.code = ps[i + 2] === CODE_FG; i += 2; continue; }
      if (ps[i + 1] === '2') { st.code = false; i += 4; continue; }
      continue;
    }
    // Any other foreground replaces the one a code span was drawn in.
    if (/^(3[0-7]|9[0-7])$/.test(p)) { st.code = false; }
  }
}

function same(a, b) { return a.bold === b.bold && a.code === b.code; }
const blank = (s) => /^\s*$/.test(s);

function merge(segs) {
  const out = [];
  for (const s of segs) {
    const last = out[out.length - 1];
    if (last && same(last, s)) last.text += s.text;
    else out.push({ ...s });
  }
  return out;
}

// Whitespace between two runs of one style belongs to the run: see the note above
// about words. One newline is the pane's own wrap; two is a paragraph break.
function bridge(segs) {
  const out = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const last = out[out.length - 1];
    const next = segs[i + 1];
    if (last && next && blank(s.text) && (s.text.match(/\n/g) || []).length <= 1
      && same(last, next) && (last.bold || last.code)) {
      last.text += s.text + next.text;
      i++;
      continue;
    }
    if (last && same(last, s)) last.text += s.text;
    else out.push({ ...s });
  }
  return out;
}

// The marks go around the words, never around the space beside them: Markdown reads
// `** foo**` as two asterisks and a word.
function emit(segs) {
  let out = '';
  for (const s of segs) {
    if ((!s.bold && !s.code) || blank(s.text)) { out += s.text; continue; }
    const [, head, core, tail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(s.text);
    let body = core;
    // A code span holding a backtick of its own needs a longer fence and the
    // padding that goes with it, or the span ends at the content's own mark. None
    // of the owner's live panes carried one, and an agent quoting a backtick is
    // exactly the case where a broken span would look like the right answer.
    if (s.code) {
      const runs = core.match(/`+/g);
      if (!runs) body = `\`${body}\``;
      else {
        const fence = '`'.repeat(Math.max(...runs.map((r) => r.length)) + 1);
        body = `${fence} ${body} ${fence}`;
      }
    }
    if (s.bold) body = `**${body}**`;
    out += head + body + tail;
  }
  return out;
}

// A table is drawn too, and a copy of the drawing is a wall of box glyphs.
// tablesFrom finds those boxes and writes the Markdown table they were rendered
// from — the same job as the inline pass, one level up: what the agent wrote as a
// pipe table reached the pane as `┌┬┐ │ ├┼┤ └┴┘`, and this puts the pipes back.
//
// Read by shape, not by vocabulary — the rule this file keeps: the box glyphs are
// the whole signal. A block begins at a **top border that carries a column
// junction** (`┬`/`┳`/`╦`) and ends at a bottom border (`└`/`╰`/`┗`/`╚`); every
// line between is a row (`│…│`) or an inner rule (`├┼┤`). The column junction is
// what tells a table from a box drawn round a note or the agent's own input box —
// those have no `┬`, so they are left exactly as they are.
//
// Measured off a live pane (Claude Code 2.1.x): a three-column table with an inner
// rule between every row and cells that wrap down two physical rows
// (`Советские` / `мультфильмы`). So a logical row is the run of `│…│` lines between
// two rules, and a wrapped cell is its fragments joined by a space. The first
// logical row is the header, which is what Markdown needs and what the box draws
// above its first inner rule.
const H_RULE = '─━═'; // ─ ━ ═
const V_BAR = '│┃║'; // │ ┃ ║
const COL_TEE = '┬┳╦'; // ┬ ┳ ╦ — a top border's column junction
const TOP_CORNER = '┌╭┏╔'; // ┌ ╭ ┏ ╔
const BOT_CORNER = '└╰┗╚'; // └ ╰ ┗ ╚
// A border line is made only of glyphs from the Box Drawing block (U+2500–257F)
// and spaces.
const BORDER_RE = /^[─-╿ ]+$/;

const hasAny = (s, set) => [...s].some((ch) => set.includes(ch));

function borderLine(s) {
  const t = s.trim();
  // All box glyphs, and a horizontal run in it — a lone `│` is a row, not a rule.
  return t !== '' && BORDER_RE.test(t) && hasAny(t, H_RULE);
}
function rowLine(s) {
  const t = s.trim();
  if (!t || !V_BAR.includes(t[0])) return false;
  let n = 0;
  for (const ch of t) if (V_BAR.includes(ch)) n++;
  return n >= 2; // an opening bar and a closing one at the very least
}

// Split a `│ a │ b │` row into its cells, dropping the empty ends the outer bars
// leave behind.
function splitCells(line) {
  const fields = line.trim().split(new RegExp(`[${V_BAR}]`));
  return fields.slice(1, -1);
}

// One logical row out of the physical `│…│` lines it spans: each column is its
// fragments, trimmed, the empty ones dropped, joined by the space a wrap ate.
function collapseRow(physical) {
  const parts = physical.map(splitCells);
  const cols = Math.max(0, ...parts.map((p) => p.length));
  const cells = [];
  for (let k = 0; k < cols; k++) {
    cells.push(parts.map((p) => (p[k] || '').trim()).filter((x) => x !== '').join(' '));
  }
  return cells;
}

// Where the text sits in its cell is the only trace left of `:---:` and `---:`:
// the renderer padded to the column width, so a left cell carries its spaces on
// the right, a right cell on the left, and a centred one splits them.
//
// **Read off the data rows and never off the header.** Claude Code centres a
// header whatever the column is (`│      Приложение      │` over
// `│ Советские            │`), so a header taken as evidence would call every
// column centred. Other renderers align the header with its column, which costs
// this nothing — it only ever has less to read.
//
// **And claimed only when the padding is unambiguous**, `---` otherwise: a cell
// filled to its width has no padding to read, a column of equal-width values says
// nothing about intent, and inventing an alignment nobody wrote is the wrong kind
// of failure here. One space on each side is what a cell gets when it fills the
// column, so it is not evidence of centring either.
function padOf(raw) {
  const left = raw.length - raw.replace(/^ +/, '').length;
  const right = raw.length - raw.replace(/ +$/, '').length;
  return { left, right };
}

function alignOf(groups, cols) {
  const out = [];
  for (let k = 0; k < cols; k++) {
    const pads = [];
    // Data rows only — groups[0] is the header.
    for (let g = 1; g < groups.length; g++) {
      for (const line of groups[g]) {
        const raw = splitCells(line)[k];
        if (raw === undefined || raw.trim() === '') continue;
        pads.push(padOf(raw));
      }
    }
    out.push(decideAlign(pads));
  }
  return out;
}

function decideAlign(pads) {
  if (!pads.length) return null;
  // Centred: the two sides match on every fragment, give or take the odd space
  // an uneven remainder leaves, and at least one of them has room to show it.
  const centred = pads.every((p) => Math.abs(p.left - p.right) <= 1)
    && pads.some((p) => p.left >= 2 && p.right >= 2);
  if (centred) return 'center';
  // Right: the gap after the text is the same on every fragment and the room is
  // all in front of it.
  const right = pads[0].right;
  const flushRight = pads.every((p) => p.right === right) && pads.some((p) => p.left > p.right + 1);
  if (flushRight) return 'right';
  return null; // left, or nothing the padding can honestly say
}

function renderTable(block) {
  const rules = block.filter(borderLine).length;
  // With inner rules, a logical row is what sits between two of them; with only
  // the top and bottom border, each `│…│` line is its own row — there is nothing
  // then to tell a wrap from a new row, and a guess that merged them would be
  // worse than one that does not.
  const groups = [];
  let cur = [];
  for (const line of block) {
    if (borderLine(line)) { if (cur.length) { groups.push(cur); cur = []; } continue; }
    if (!rowLine(line)) continue;
    if (rules > 2) cur.push(line);
    else groups.push([line]);
  }
  if (cur.length) groups.push(cur);
  if (!groups.length) return null;

  const rows = groups.map(collapseRow);
  const cols = Math.max(0, ...rows.map((r) => r.length));
  if (cols < 2) return null; // a single column is a box round prose, not a table

  // A pipe inside a cell would end the cell; a Markdown table escapes it.
  const cell = (r, k) => (r[k] || '').replace(/\|/g, '\\|');
  const line = (r) => `| ${Array.from({ length: cols }, (_, k) => cell(r, k)).join(' | ')} |`;
  const align = alignOf(groups, cols);
  const rule = (a) => (a === 'center' ? ':---:' : a === 'right' ? '---:' : '---');
  const out = [line(rows[0]), `| ${align.map(rule).join(' | ')} |`];
  for (let r = 1; r < rows.length; r++) out.push(line(rows[r]));
  return out;
}

export function tablesFrom(text) {
  const lines = String(text == null ? '' : text).split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const top = lines[i];
    if (borderLine(top) && hasAny(top, TOP_CORNER) && hasAny(top, COL_TEE)) {
      let j = i + 1;
      let closed = false;
      while (j < lines.length) {
        if (borderLine(lines[j]) && hasAny(lines[j], BOT_CORNER)) { closed = true; break; }
        // A line that is neither a row nor a rule means this was not a clean table
        // after all; leave the block untouched rather than guess at it.
        if (!rowLine(lines[j]) && !borderLine(lines[j])) break;
        j++;
      }
      if (closed) {
        const md = renderTable(lines.slice(i, j + 1));
        if (md) { out.push(...md); i = j + 1; continue; }
      }
    }
    out.push(top);
    i++;
  }
  return out.join('\n');
}

// chunks cuts the frozen text into what a long press can pick: a paragraph is a
// run of lines with no blank line in it, and the blank runs between them belong
// to nothing.
//
// A paragraph rather than a line, because what is worth copying off this screen
// comes in blocks — an agent's answer, a command with its output, a wrapped
// sentence that a 51-column pane drew as four rows. And a run of non-blank lines
// rather than anything cleverer: the shape is read off the text alone, so it
// cannot go wrong in a way that needs a release to explain.
//
// Every chunk carries the newlines that end its lines, so the chunks put back
// together are the text they came from — the copy window is laid out from these
// and a selection dragged across it has to read as it looks.
export function chunks(text) {
  const whole = String(text == null ? '' : text);
  if (whole === '') return [];
  const lines = whole.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const para = lines[i].trim() !== '';
    const piece = lines[i] + (i < lines.length - 1 ? '\n' : '');
    const last = out[out.length - 1];
    if (last && last.para === para) last.text += piece;
    else out.push({ para, text: piece });
  }
  return out;
}

// pickedText joins the paragraphs a finger picked, in the order they are on
// screen rather than the order they were tapped: what comes out has to read like
// the screen it came from.
//
// A blank line between them, which is what separated them there — two
// paragraphs cannot be adjacent, a paragraph being a maximal run. No trailing
// newline: this text is pasted into a shell as often as into a message, and a
// newline at the end of that is a command nobody typed.
export function pickedText(texts) {
  return (texts || [])
    .map((t) => String(t == null ? '' : t).replace(/\n+$/, ''))
    .filter((t) => t.trim() !== '')
    .join('\n\n');
}

// picksInOrder orders paragraphs picked on several screens of a program that
// scrolls its own view — the copy window over the alternate screen, where every
// swipe is a new screen and the picks have to outlive it. Each pick is
// `{text, depth, index}`: depth is how many wheel notches the view stood back
// when it was picked, so a deeper screen is earlier in the conversation, and
// index is its place on that screen. A paragraph picked again on a second screen
// that still shows it is the same paragraph, and is copied once.
export function picksInOrder(picks) {
  const all = [...(picks || [])];
  return all
    .filter((p, i) => !all.some((q, k) => k !== i && inside(p.text, q.text)
      && (!inside(q.text, p.text) || k < i)))
    .sort((a, b) => b.depth - a.depth || a.index - b.index)
    .map((p) => p.text);
}

// samePara answers whether two texts are one paragraph seen on two screens of a
// program that scrolls its own view, and if so gives it back as whole as the two
// show it — or null. The screen's edge cuts a paragraph, so one screen may hold
// only its head and the next only its tail: the two match where one contains the
// other, or where the end of one is the start of the other.
//
// Compared as text, not as the drawing of it (measured 2026-10-31 off a resumed
// Gemini session, 41 screens five rows apart). By the characters and not by the
// rows: the copy window joins what the program wrapped (unwrapFrom), so a
// paragraph cut at a row is the head of one long line, and that row stands alone
// on the screen that cuts it. And without the Markdown read back off the
// attributes: the bold a cut row is in is closed at the screen's edge and opened
// again at the top (`… + 3**`, `**атак …`), which neither half of the whole has.
//
// A match on too little is a paragraph nobody picked marked and copied, so what the
// two have in common has to carry some text: `}` or `ok` closes half the blocks on
// a screen.
const SAME_MIN = 12; // non-space characters in common

function plainPara(t) {
  return String(t).replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();
}

// Where in `text` its plain form reaches `n` characters: the place to cut the
// original at once the overlap has been found in the plain forms.
function plainCut(text, n) {
  if (n <= 0) return 0;
  let count = 0;
  let inSpace = true;
  let pendingSpace = false;
  for (let i = 0; i < text.length;) {
    if (text[i] === '`') { i++; continue; }
    if (text[i] === '*' && text[i + 1] === '*') { i += 2; continue; }
    if (/\s/.test(text[i])) {
      if (!inSpace) pendingSpace = true;
      i++;
      continue;
    }
    if (pendingSpace) {
      count++;
      pendingSpace = false;
    }
    inSpace = false;
    count++;
    i++;
    if (count >= n) return i;
  }
  return text.length;
}

export function samePara(a, b) {
  const A = String(a).replace(/\n+$/, '');
  const B = String(b).replace(/\n+$/, '');
  const pa = plainPara(A);
  const pb = plainPara(B);
  if (pa === pb) return A.length >= B.length ? A : B;
  const enough = (t) => t.replace(/\s/g, '').length >= SAME_MIN;
  if (enough(pb) && pa.includes(pb)) return A;
  if (enough(pa) && pb.includes(pa)) return B;
  // The longest overlap either way round; a shorter one is less text in common.
  const joined = (x, px, y, py) => {
    for (let n = Math.min(px.length, py.length) - 1; n > 0; n--) {
      const head = py.slice(0, n);
      if (!px.endsWith(head)) continue;
      if (!enough(head)) return null;
      // What follows the overlap in the original, its own newline or space with it.
      return x + y.slice(plainCut(y, n));
    }
    return null;
  };
  return joined(A, pa, B, pb) ?? joined(B, pb, A, pa);
}

// Whether a pick is already inside another: the same paragraph picked again on a
// screen that showed less of it, which a copy must not take twice.
export function inside(small, big) {
  const ps = plainPara(small);
  return ps === '' || plainPara(big).includes(ps);
}

// dropScrollbar takes a program's own scrollbar off a capture of its view. A
// program that scrolls its own view on the alternate screen may draw where that
// view stands down the pane's last column — Gemini CLI does, a grey `█` that moves
// a row with every few notches — and the copy window took it for text: it hung on
// the end of whatever paragraph reached that row, copied with it, and made the
// paragraph a different text on every screen, so a pick could not be found again
// (measured 2026-10-31 off a resumed Gemini session at 57 columns). By its shape:
// a block glyph in the last column, a space before it.
const SGR_ANY = /\x1b\[[0-9;:]*m/g;
const BAR_GLYPHS = '█▉▊▋▌▍▎▏▐▀▄▇▆▅▃▂▁';

export function dropScrollbar(text, cols) {
  return String(text).split('\n').map((line) => {
    const plain = [...line.replace(SGR_ANY, '')];
    if (plain.length !== cols) return line;
    const glyph = plain[cols - 1];
    if (!BAR_GLYPHS.includes(glyph) || plain[cols - 2] !== ' ') return line;
    const at = line.lastIndexOf(glyph);
    return line.slice(0, at) + line.slice(at + glyph.length);
  }).join('\n');
}

// pickedRows says which rows of the live pane show a pick, as runs `{from, to}`
// (`to` past the last row). Over a program's own view the copy window steps aside
// while the program scrolls (seeThroughCopy in js/app.js), and the live pane under
// it has no marks of its own — reported as the marks going out with every swipe
// and coming back once it stopped. So the rows are read the way the copy window
// reads them: a paragraph is a run of non-blank rows, the program's scrollbar is
// not text, and a pick is found in a run by samePara, which is what marks it again
// once the copy window comes back.
export function pickedRows(lines, picks, cols) {
  const rows = dropScrollbar((lines || []).join('\n'), cols).split('\n');
  const out = [];
  let from = -1;
  const close = (to) => {
    const text = rows.slice(from, to).join('\n');
    if ((picks || []).some((p) => samePara(p.text, text) !== null)) out.push({ from, to });
    from = -1;
  };
  rows.forEach((row, i) => {
    if (row.trim() === '') {
      if (from >= 0) close(i);
    } else if (from < 0) {
      from = i;
    }
  });
  if (from >= 0) close(rows.length);
  return out;
}

// Where a character offset `off` in `oldText` lands in `newText` after the copy
// window has been updated (e.g. when a scrolled screen is stitched in, or when
// the host's Markdown replaces the bare screen).
export function mapTextOffset(oldText, newText, off) {
  const A = String(oldText == null ? '' : oldText);
  const B = String(newText == null ? '' : newText);
  const clamped = Math.max(0, Math.min(A.length, off | 0));
  if (A === B) return clamped;
  if (clamped > 0 && B.slice(0, clamped) === A.slice(0, clamped)) return clamped;
  const after = A.slice(clamped, clamped + 64);
  if (after.replace(/\s/g, '').length >= 8) {
    const at = B.indexOf(after);
    if (at >= 0) return at;
  }
  const before = A.slice(Math.max(0, clamped - 64), clamped);
  if (before.replace(/\s/g, '').length >= 8) {
    const at = B.indexOf(before);
    if (at >= 0) return at + before.length;
  }
  const pa = plainPara(A);
  const pb = plainPara(B);
  const plainOff = plainPara(A.slice(0, clamped)).length;
  const paAfter = pa.slice(plainOff, plainOff + 32);
  if (paAfter.replace(/\s/g, '').length >= 8) {
    const pAt = pb.indexOf(paAfter);
    if (pAt >= 0) return plainCut(B, pAt);
  }
  const paBefore = pa.slice(Math.max(0, plainOff - 32), plainOff);
  if (paBefore.replace(/\s/g, '').length >= 8) {
    const pAt = pb.indexOf(paBefore);
    if (pAt >= 0) return plainCut(B, pAt + paBefore.length);
  }
  return plainCut(B, plainOff);
}

const ANSI_ANY = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const BOX_ROW = /[╭╮╰╯│├┤─]/;

function plainRow(line) {
  return String(line == null ? '' : line).replace(ANSI_ANY, '').replace(/[ \t]+$/, '');
}

function pickRow(oldRow, newRow) {
  if (plainRow(oldRow) === plainRow(newRow) && oldRow.includes('\x1b[') && !newRow.includes('\x1b[')) {
    return oldRow;
  }
  return newRow;
}

function findProgramOverlap(plainPrev, plainNext, prevStart) {
  const M = plainPrev.length;
  const N = plainNext.length;
  const totalPrevChars = plainPrev.join('').replace(/\s/g, '').length;
  const minChars = Math.min(SAME_MIN, Math.max(1, totalPrevChars));
  let best = null;
  for (let pos = -(N - 1); pos < M; pos++) {
    const jFrom = Math.max(0, -pos);
    const jTo = Math.min(N, M - pos);
    if (jTo <= jFrom) continue;
    let s = 0;
    while (s < 4 && jFrom + s < jTo
           && plainNext[jFrom + s] !== plainPrev[pos + jFrom + s]
           && (BOX_ROW.test(plainNext[jFrom + s]) || BOX_ROW.test(plainPrev[pos + jFrom + s]))) {
      s++;
    }
    let ok = jFrom + s < jTo;
    let chars = 0;
    for (let j = jFrom + s; j < jTo; j++) {
      const a = plainPrev[pos + j];
      const b = plainNext[j];
      const same = a === b || (pos + j === M - 1 && a !== '' && b.startsWith(a));
      if (!same) { ok = false; break; }
      chars += a.replace(/\s/g, '').length;
    }
    if (!ok || chars < minChars) continue;
    if (!best
        || chars > best.chars
        || (chars === best.chars && Math.abs(pos - prevStart) < Math.abs(best.pos - prevStart))) {
      best = { pos, s, chars };
    }
  }
  return best;
}

function formatProgramState(state, cols) {
  const raw = [...state.body, ...state.chrome].join('\n');
  const text = snapshotText(markdownFrom(raw, cols).split('\n'));
  if (state.viewStart <= 0) {
    return { ...state, text, viewOffset: 0, blankLead: 0 };
  }
  let blankLead = 0;
  while (state.viewStart + blankLead < state.body.length
         && plainRow(state.body[state.viewStart + blankLead]) === '') {
    blankLead++;
  }
  const headPlainLen = plainPara(markdownFrom(state.body.slice(0, state.viewStart).join('\n'), cols)).length;
  let viewOffset = plainCut(text, headPlainLen);
  while (viewOffset < text.length && (text[viewOffset] === '\n' || text[viewOffset] === ' ')) viewOffset++;
  return { ...state, text, viewOffset, blankLead };
}

// Stitch consecutive captures of an alternate-screen program (`programCopy`) into
// one continuous transcript so a mouse selection dragged and scrolled across
// multiple screens keeps every screen it crossed.
export function stitchProgramScreen(prev, rawText, cols, dir = 0) {
  const clean = dropScrollbar(rawText, cols);
  const lines = clean.split('\n');
  const end = programContentEnd(lines);
  let nextBody;
  let chrome;
  if (end < lines.length) {
    nextBody = lines.slice(0, end);
    chrome = lines.slice(end);
  } else {
    let last = lines.length;
    while (last > 0 && plainRow(lines[last - 1]) === '') last--;
    nextBody = lines.slice(0, last);
    chrome = [];
  }
  if (!prev || !prev.body || !prev.body.length || !nextBody.length) {
    return formatProgramState({
      body: nextBody,
      chrome,
      viewStart: 0,
      viewRows: nextBody.length,
    }, cols);
  }
  const plainPrev = prev.body.map(plainRow);
  const plainNext = nextBody.map(plainRow);
  const best = findProgramOverlap(plainPrev, plainNext, prev.viewStart || 0);
  let body;
  let viewStart;
  if (best) {
    if (best.pos >= 0) {
      const merged = [...prev.body];
      for (let j = 0; j < nextBody.length; j++) {
        const at = best.pos + j;
        if (at < merged.length) {
          if (j < best.s && BOX_ROW.test(plainNext[j]) && !BOX_ROW.test(plainPrev[at])) continue;
          merged[at] = pickRow(merged[at], nextBody[j]);
        } else {
          merged.push(nextBody[j]);
        }
      }
      body = merged;
      viewStart = best.pos;
    } else {
      const k = -best.pos;
      const merged = [...nextBody.slice(0, k), ...prev.body];
      for (let j = k; j < nextBody.length; j++) {
        if (j < merged.length) merged[j] = pickRow(merged[j], nextBody[j]);
      }
      body = merged;
      viewStart = 0;
    }
  } else if (dir < 0) {
    body = [...prev.body, ...nextBody];
    viewStart = prev.body.length;
  } else if (dir > 0) {
    body = [...nextBody, ...prev.body];
    viewStart = 0;
  } else {
    body = nextBody;
    viewStart = 0;
  }
  const useChrome = chrome.length
    ? chrome.map((r, i) => (prev.chrome && i < prev.chrome.length ? pickRow(prev.chrome[i], r) : r))
    : (prev.chrome || []);
  return formatProgramState({
    body,
    chrome: useChrome,
    viewStart,
    viewRows: nextBody.length,
  }, cols);
}

