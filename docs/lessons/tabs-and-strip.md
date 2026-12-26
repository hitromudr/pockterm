# The tab strip: state, order and kind

A tab answers four questions at once, and none of them is the others. These sections were moved out of `CLAUDE.md`, which keeps the
rule and a pointer; the derivation, the measurements and the dates are here. Read the
ones your change touches before making it — every one of them was paid for at least
twice.

## The strip is the bottom edge of the screen

Asked for on 2026-10-15 as "верхнюю панель с меню, вкладками и плюсом опустить в самый
низ экрана, под пейст, копи": ☰, the tabs and + are the last bar of `#screen-term`, under
the row with ✂ and 📥 (on a touch screen ☰ and the tabs alone since 2026-10-17 — + and ⊞
went to the drawer, see the-grid.md). The top edge of a phone is the one place a thumb does not reach,
and the keys the owner switches sessions from were a hand's width below it. What moved
with it, each for a reason of its own:

- **It pays the bottom inset**, being last in the column; `#modebar` no longer does. With
  the keyboard up it is the bar that sits on the keyboard.
- **The presets hang off it** (`#new-menu-term` inside the header, `bottom: 100%`) rather
  than off `top: 52px`, a guess about the header's height that only held at the top.
- **The plates go over the tab** (`placePlate`): there is nothing under the strip to hang
  one on, and a thumb comes from below, so the carry plate is lifted rather than dropped.
- **▴ is inside `#term`** beside the pager: the strip stays when the bars are hidden, so a
  corner measured off the viewport put it on the tabs. Being in `#term` it is named in the
  click handler's skip list.
- **8px over the row and 8px under it**, twice the 4px between the keys above — asked for
  in those words the same day, the row having come out 14px under Paste (`#modebar`'s own
  6px on top of the header's 8).
- **The strip's scrollbar is over the tabs**, the mirror of where it was with the strip on
  top: "симметрично как он был под ними, когда они были наверху". A scrollbar is drawn at
  the bottom of its box, so `#tabs` is turned upside down (`scale: 1 -1`) and every tab
  turned back — `scale`, which composes with the carried tab's `transform` lift. A desktop
  lays the scrollbar out in the box; its thickness is measured into `--tabs-sb` on the
  header, which makes room for it over the row. 1.2.1 hung it into the bottom padding
  instead, without making room: the strip ran past the screen by the scrollbar, the page
  grew a vertical scrollbar of its own, and the strip's went off the edge.
- **Half way between the keys and the tabs, and thin.** 1.2.2 left it 2.5px under Paste
  and 8px over the tabs, the 2.5 being half of how much taller ☰ is than a tab — which
  the fonts decide, so the page measures it (`--tabs-pad`, app.js) and puts 8px each side
  of the bar. Thin like the pane's own bar: a 6px accent thumb through
  `::-webkit-scrollbar`, which the page-wide `scrollbar-width: thin` switches off, so the
  strip puts it back to `auto` — under `(pointer: fine)` and `@supports
  selector(::-webkit-scrollbar)`, since a phone overlays its scrollbar and Firefox would
  read `auto` as wide.
- **The desktop stand draws scrollbars.** Playwright launches with `--hide-scrollbars`,
  which hid every one of the above; `startStand({ desktop: true })` drops that flag, and
  `the tab strip on a desktop` measures the real bar. It failed on 1.2.2 with exactly
  the two things the owner reported: not thin, 2.5px over it.
- **The drawer's header stayed at the top.** It went down with the strip for an hour, so
  that ❮ stood exactly where ☰ is, and came back: "список сессий оставь как был, сверху".
  ❮ keeps ☰'s column and box. `the tab strip is the bottom edge of the screen` holds the
  rest of this section.

**Or at the top, by setting.** `#strip-pos` in the drawer's settings, per device in
`localStorage` (`pt-strip`), bottom by default — asked for the same day. One header moved
by `order: -1` under `#screen-term.strip-top`, and every point above mirrored there: not
turned, so the scrollbar is under the tabs; `--tabs-pad` under the row; the presets
hanging down; the plates under the tab; `#modebar` paying the bottom inset again. The
banners (`#status`, `#update-bar`, `#toast`) moved inside `#term` for it, so they hang
from the pane's top edge whichever side the strip is on — from `top: 52px` each of them
once covered the tabs. Tests: `the strip can stand at the top, as it did, and stays
there`, and its desktop twin for the scrollbar.

## A tab carries three answers, and none of them is the others

Which sessions exist is the row, which one you are in is a **frame**, and what
each is doing is the **fill**: nothing for a session the watcher has no claim
about, a moving purple while output arrives, green once it has gone quiet after
doing something. "Attached" used to be the fill, which left the session you were
sitting in as the only tab that could not tell you whether its agent was running.
The border is always present and only changes colour, or every switch would move
the row by two pixels.

The state is `watch.Activity`, read off the same bookkeeping the "finished"
notification is decided from, so the colour and the notice cannot disagree.
`ActivityUnknown` is deliberately not called idle: the honest claim is that
nothing has been seen.

**The end of a turn is read off the agent, not waited out.** `detect.Live` looks
for the counter an agent keeps on screen while a turn runs — `✶ Doing… (1m 13s ·
↓ 3.9k tokens)` — and its going away is the event: "done" once it has stayed away
for `liveGrace`, four seconds, instead of thirty seconds after the last change.
The silence rule remains for a pane with no counter (a shell running a build).

**One poll without the counter is not an answer.** It was, and the report was
"часто зеленеет на время и отправляет уведомление": a capture landing between the
footer being erased and painted again is one screen without a counter on a turn
still running. Two polls keep almost all of the advantage, and `Activity` waits
exactly as long as the notification does. Sampling the author's sessions at twice
the poll rate found no flicker in this release, so this is a guard rather than a
fix for something caught in the act.

**Every event is written down** (`Options.Log`) with the session and the rule that
raised it — `counter gone for 4s`, `quiet for 32s` — and, when nothing was sent,
why. Before that line "it goes green for no reason" could not be told from a real
finish an hour later, and what looked from the page's side like a burst of
notices was one event delivered to the several sockets a stalled reconnect had
left behind.

Four readings say a turn is running, and the first had to be widened after it
sent a "finished" notice mid-thought:

- **Brackets opening with a duration** — and nothing else in them is required.
  The first version also demanded `tokens`, which is gone while the agent only
  thinks: `✢ Crunching… (4m 23s · still thinking)` read as a turn that had ended.
  A 40-second sample missed it entirely, tokens happening to flow throughout.
- **`esc to interrupt`**, which older releases show instead of a counter.
- **One of a small set of stars followed by a word ending in an ellipsis** —
  `✻ Pondering…`, `✢ Crunching…`. The ellipsis is what makes it safe: a turn in
  flight is named with one, the line left behind when it ends is not. `●` is
  deliberately not in the set — that is the mark on the agent's own sentences,
  the thing a notification is *for*.

  **The set was observed, and observing it left a frame out.** Read out of Claude
  Code 2.1.234, the spinner cycles `["·", "✢", "*", "✶", "✻", "✽"]`, and `·`
  (U+00B7) was missing — one poll in six blind. Harmless while the brackets carry
  a duration, and not harmless on the shape a long think draws:
  `✻ Unravelling… (thinking with xhigh effort)`, captured off two live sessions
  on 2026-08-18, has no duration in it, so two polls landing on `·` inside the
  four seconds report a turn as finished mid-thought. The dot is also the one
  frame that can be prose, so it was measured first: no line in 2000 rows of
  scrollback from four working panes begins with one, and the cost if it happens
  is a tab that stays purple rather than a notice saying the opposite of what is
  true.

  **Antigravity draws another spinner and another ellipsis.** Its working line is
  `⣟ Running command...`, with frames such as `⣯` and sometimes an elapsed `1s`
  after the three ASCII dots (anabasis-meta@a6, 2026-12-18). Neither the star set
  nor the Unicode ellipsis sees it, so a visibly running command had no state in
  `/api/sessions` and a neutral tab. `liveBraille` reads braille plus either form
  of ellipsis separately instead of allowing ASCII dots after every star: a
  Markdown `*` bullet is ordinary prose, a braille animation frame is not. The
  regression test failed on both captured frames before the rule. Codex CLI
  0.155.1, measured in a private tmux session the same day, draws
  `◦ Working (5s • esc to interrupt)`: the counter and interrupt readings above
  already answer it, and its captured frame pins that down.

- **The retry line**, which is the fourth and the only one that names words:
  `✻ API error · Retrying in 0s · attempt 1/10`. While the agent retries a
  request it draws this **where the counter goes**, and the counter itself is
  absent — so the three readings above all answer "no turn" and a finish is
  announced with the request still in flight. The owner photographed it as
  hanging on that message with the work carrying on and freeing itself a minute
  later; the minute is one attempt, and `in 0s` is what the line says while it
  waits, which is also why the screen does not change during it.

  **The same event read two ways, and the width of the window decided which.**
  The long form spells the reason out and the pane truncates it —
  `✻ Connection refused — a firewall or proxy may be blocking it (Co… · Retrying
  in 11s · attempt 6/10` — and the ellipsis the truncation leaves made the star
  rule answer by accident. On a phone the retry therefore read as work, on a wide
  screen, where `API error` fits whole, as a finished turn.

  Words are the exception and are marked as one: `Retrying in` and `attempt N/M`
  were measured off 2.1.241 (2026-09-08, `ANTHROPIC_BASE_URL` pointed at a closed
  port). **Both halves are required together**, because `attempt 3/10` alone
  occurs in the agent's own prose, and prose stays in the transcript — where it
  would hold a tab at work until it scrolled away. The retry line cannot: it is
  drawn in the counter's place and goes with it. Measured by interrupting a retry
  (the line is not in the pane at all afterwards) and by letting the attempts run
  out, which leaves `● API Error: …` in the transcript and an ordinary
  `✻ Cooked for 2m 58s` — a turn that really has ended, and is reported as one.

  `detect.Retrying` answers the same shape separately, and **nothing decides by
  it**: the tab and the notice treat a retry as the turn it is. It exists so the
  journal can say which of the two a session was in (`watch: exante is retrying —
  the turn is waiting on the API, not finished`), because otherwise "hung for a
  minute" and "worked for a minute" are the same line, and telling them apart is
  where an evening went.

**A fifth reading is off the pane's title, not its screen** (`detect.TitleLive`,
2026-10-30). Gemini CLI keeps no counter: while a tool runs its screen is a box
with the command in it and nothing that moves, so the silence rule turned the tab
green thirty seconds into a build — the owner's screenshot showed `Working…` in
the tmux status line over a green tab. Gemini puts its state in the terminal
title instead, led by a glyph: `✦` working, `⏲` a tool running silently, `✋`
waiting for a confirmation, `◇` ready (Gemini CLI 0.66.0,
`packages/cli/src/utils/windowTitle.ts`, and `#{pane_title}` of a live pane).
Only `◇` ends a turn, and only the glyph is read — the words after `✦` are a
thought's subject. `✋` ended it for one deploy and sent "закончил" twice in forty
seconds over a running build: Gemini also raises it when a command has printed and
then gone quiet (`useShellInactivityStatus`), flipping back to `✦` after, and the
title cannot tell that from a real confirmation. Claude Code's own title (`✳ <topic>`) is not in the
set. The title survives the program in tmux; Gemini clears it on exit, so only a
process killed outright leaves a tab purple.

What is never matched is the verb — Pondering, Crunching, Cooked, Sautéed turn
over between releases, and the line left behind is the same words in the past
tense (`✻ Crunched for 4m 3s · 1 monitor still running`). The counter outranks
the silence threshold while it is there: a turn that thinks for a minute can
redraw to the same bytes. The search window is the last 20 non-blank lines, not
the footer's four, because what the agent draws under the counter is as tall as
it feels like.

**Once a session has been seen counting, the counter is the whole answer, and a
change on screen is not an answer at all.** Any change used to count as work
resuming, and the change a person makes most often is typing the next message
into the agent's input box: the tab went green when the turn ended and purple at
the first keystroke — "it does not detect the stop and jumps from green to
purple". It cost notifications too: every keystroke re-armed "finished", so a
turn already reported was reported again. The regression test types four
characters and demands one event; the old rule produced five. So `sawLive` is a
property of the session, and `Activity` answers `done` for any session that has
counted before and is not counting now.

**Attaching is not work either.** Tapping a green tab turned it purple for the
whole idle threshold: a page attaching makes tmux give the new client its own
size and the pane is redrawn, so the screen differs through nobody's effort.
Leaving cost more — the pane resizes back, nobody is looking, and thirty seconds
later the session was announced as *finished* for having been left.
`Watcher.Rebase` marks the next screen as ours; `Presence.Join`/`Leave` call it.
The immunity is a short window rather than one poll, because tmux redraws and the
agent redraws its own box a moment later — with the window removed the test shows
the first redraw forgiven and the second not.

**Typing into a session that has never counted is not work either.** `sawLive`
was written for a session whose agent had already run a turn; a session just
opened has not, so the only evidence of work was the screen changing, and it was
changing because the first message was being written into it. The tab swept
purple beside the one really running, and thirty seconds after the last keystroke
the watcher announced it as finished — four times in five minutes (`watch: done
pockterm (quiet for 30s)`). `detect.InputBox` answers it: the box and the counter
are drawn by the same TUI, so a pane showing the box and no counter has no turn
running, whether or not one has ever been seen. The tab is neutral and nothing is
announced. It is read fresh every poll: a session that ran an agent and dropped
back to a shell is a shell now.

**`ActivityAsking` outranks both and waits for nothing.** A menu on screen is the
only state about the person holding the phone, so it beats working and done, it
needs no change to the screen, and it survives the idle threshold. The tab goes
blue with a yellow `!` centred on its top edge, half of it above the tab — the
mark may break the row's outline because the question is the one thing here that
needs a person. Same keyframes as working, so speed and per-tab phase cannot
drift. It is the same detection the answer buttons are drawn from
(`detect.Question`), and those exist only for the session on screen while the
question you want to know about is usually in another.

**Every session is watched; only the ones a page has opened are announced.**
Those were one thing, so a session was not watched until a page attached — and
after a deploy every tab went neutral and stayed there, the watcher's state being
per process and CI installing a new binary several times a day. Found by reading
`/api/sessions` and seeing no `state` on a session that was visibly working.
`Options.Sessions` is the roster, swept every tick, and `observe` adds what it
finds; `Watch` — the attach path — is the only thing that sets `notify`. Sessions
leave the same way: a `capture-pane` that fails removes one.

**Green expires after ten minutes** (`doneFresh`). Green means gone quiet *after
doing something*, which is news while recent and nothing once old — a distinction
that used to come for free when a session was watched only from the moment a page
attached. Reading everything from the start turned every session that had ever
run green for good: "only now everything is green", a strip that has stopped
saying anything. Stale goes back to neutral, which already means "quiet for
hours". The badge does not fade with it: what is still running is a fact about
now.

The page polls every 3s, only while the terminal is on screen and the page is in
front, plus a `visibilitychange` refresh — coming back is when the answer is most
out of date. The purple sweeps over 4.2s and `alternate`, with a per-tab phase
from the session name (`workingPhase`); it was 1.4s one-way with every tab in
step, which read as one decoration flickering along the strip.

The state rides in the session list (`state` on each entry, filled from
`Presence.Activity`) rather than in an endpoint of its own: a name and its state
fetched separately can disagree, and the disagreement shows as the wrong tab lit
up. tmux never fills that field. The `!`'s upper half lives in `#tabs`'
`padding-top`, given back by an equal negative margin — the strip clips both
axes, and a taller strip would move `☰` down, the drawer's `❮` being measured
against it.

**The fill answers what the agent is saying; a fourth question is what it left
running.** `watch.Background` reads the shells and monitors off the agent's own
footer (`detect.ReadBackground`, on the same poll as the colour) and the tab
carries how many in its bottom-right corner — in the corner rather than after the
name because the row scrolls sideways and the names are what is worth reading
along it. A session at "done" with two monitors alive is not one with nothing
left, and the colour cannot say so.

**One plate per kind.** The sum answered "is anything still running" and refused
every follow-up: a shell is something started and forgotten, a monitor something
still watching for an answer, and `3` said neither. The argument for summing was
that two glyphs in a corner that size are a smudge; the owner, who reads the
strip, says otherwise. The plate carries a number, and shape and colour say which
kind: the monitor keeps the heraldic shield (`clip-path`: flat top, pointed
bottom), the shell is a triangle pointing right — the same `▸` the strip gives a
shell session; cyan for shells, green for monitors, green being the strip's own
"gone quiet after doing something". Both began with a glyph in front of the
number and neither kept it: two of them at 9px in a corner 20px wide were exactly
the smudge. A triangle is tallest down its left edge, so the room goes to the
digit.

**On a tab they hang off the edge, one above the other** — side by side they cost
the name twice the width. Each hangs a third of itself past the tab, out to the
right and over the top (triangle) or under the bottom (shield), because two
plates inside a tab 34px tall crowd each other and the name. The triangle is as
wide as it is tall: drawn longer, its point read as an arrow leaving. The room is
`#tabs`' own padding given back by a negative margin, the same trick as the `!`
above. The drawer's rows keep them side by side, a row being three times as tall.
They are pseudo-elements of a `.bg` span (`data-sh`, `data-mon`), the button's
own `::before` being the `!`; `data-bg` counts the plates rather than the
processes, which is what the corner reserves room for.

Only the footer counts, and only its lowest line with a number in it. The same
words appear in the line an agent prints when a turn ends ("Cogitated for 2m 23s
· 1 shell, 1 monitor still running"), which was true when printed and says
nothing about now — skipped by its wording, and output scrolled above the last
few lines is out of range by position.

**The pane's own width cuts the last word in half, so the word is not what is
matched.** The status line is clipped rather than wrapped, and a phone gives the
shared window 48 columns: `  ⏵⏵ bypass permissions on · 1 shell, 1 monitor · ←
for agents` arrives as `  ⏵⏵ bypass permissions on · 1 shell, 1 monito`, captured
off the owner's pane 08.09.2026. A pattern spelling out `monitors?` matched the
shell and not the monitor, so every session that had one of each drew one plate —
reported as the monitor's plate never appearing beside the shell's. `ReadBackground`
now matches any word after a number and asks `backgroundKind` which kind it names:
a whole word counts wherever it sits, a prefix only where nothing but an ellipsis
follows it, because the end of the line is the only place the width can cut. Three
letters is the floor (`backgroundStump`) — `1 mo…` is as much a month as a monitor,
and the plate is a claim, so a shorter stump is read as nothing. The looseness is
paid for by the check that follows it: `Read 1 file` has the shape and names
neither kind, and a footer line that names neither is not that line answering
"nothing running" — the search goes on up.

**Sometimes the width eats the word whole, and then the number is all there
is.** Same line, same 48 columns, one session further along: `  ⏵⏵ bypass
permissions on · 3 shells, 3 monitors · ← for agents` arrives as `  ⏵⏵ bypass
permissions on · 3 shells, 3` — captured off the owner's pane 13.09.2026, when
three monitors were invisible in either orientation of the phone and he asked for
them on the tab. The stump rule above has nothing to work with here: the cut
landed before `monitors` began, and the live server was answering
`{"name":"anabasis",…,"shells":3}` with the monitors simply absent. The detector
was right, the line was short.

**The comma is what names it, and it took two goes to see that.** The count after
it is the monitors, and the tab draws the monitors' shield for it. Read off the
binary 20.09.2026 (2.1.278): the agent writes one phrase per group of background
tasks and groups them by kind, so `, ` appears in that line exactly once — inside
`N shells, M monitors`, which is one group because a shell and a monitor are the
same kind of task to it, a command left running with a flag for the ones that
watch. Every other kind prints alone (`2 teams`, `1 MCP task`, `3 cloud
sessions`, `1 background dynamic workflow`), and a mixture of kinds collapses to
`N background tasks` with no comma at all.

The first answer was a third plate — a grey circle meaning "and this many more" —
on the argument that the footer counts ten kinds and a bare `3` after `3 shells,`
reads as monitors only by their order. That was the wrong reason to be careful:
the order of the words is not what is being read, the shape of the line is, and
in that shape a second count only ever exists inside the one pair. The owner said
so from the phone, the binary agreed, and the circle is gone — `backgroundCut`
now adds to `Monitors`. The plate that stood for a count with no kind stood for
one week.

What it rests on is that shape rather than any word, which is the risk worth
writing down: a release that counts another kind alongside the shells would make
the shield claim a kind the session never named, and nothing here would catch it.
The three-letter floor (`backgroundStump`) stays for the other case — a count
standing on its own, where position says nothing and the word is all there is:
`1 mo…` with no comma before it is as much a month as a monitor, and silence is
the answer.

**The top edge says who is running for it.** A subagent is not a background
process: it is another agent with its own turn, and the session is waiting on it.
Claude Code lists them under its status lines (`● main`, then a `◯` per subagent),
and the tab carries **one head per agent on its top edge**, right-aligned with the
name, the mirror of the plates below. No number — two heads are seen where a `2`
has to be read — and four is the cap. What they claim is what the agent's own list
claims: an agent that has finished but not been collected is still on that list.
`detect.ReadAgents` needs the block's own `● main` above the circles, so an answer
that happens to use `◯` grows no heads. **The block is footer**, and counting it as
content cost the plates their line: it sits below the status lines and is as tall
as the session has subagents, so with three of them "1 shell, 2 monitors" fell out
of the four-line window. `ReadBackground` steps over it.

**From five on, one head and a number** (07.10.2026, Claude Code 2.1.292). Capped
at four heads, the tab said four of eight, and past four a row of heads stops being
counted at a glance anyway. So from five the tab draws one 🤖 and a silver plate
with the count, made the way the shells' and monitors' plates are. The number is
only honest if the list's own overflow is counted: the agent shows **five rows at a
time** (`iV=5` in the binary) and says how many it leaves out — `↓ 3 more` on a line
under the window, and `↑ 2 more` at the right end of the `● main` line once the
window has moved down. Read by shape (an arrow, a number, one word), not by the word.
Before this, a moved window lost all heads: the trailing `↑ … more` and a pointer in
front of `● main` (`❯ ● main`, the main agent selected) both broke the anchor, and
the block without its anchor counts as nothing.

**A dynamic workflow gets a 🐝, not a head** (27.09.2026, Claude Code 2.1.283). It
is drawn in the same block, below the subagents: `◯ audit-wave-a  ▱▱▱▱▱▱  ↓ 678k`
— same circle, and where a subagent has its elapsed time, a bar of pills. Two
consequences, both seen on the owner's phone. With no subagents the block has **no
`● main`**, so a session waiting on two workflows grew nothing at all; with both,
the workflows' rows sat under the head and would have been counted as robots. So
the bar is the anchor: `detect.ReadAgents` counts a run of such rows from the very
bottom (`workflowLine`: `▰▱`, or `█░` on a terminal the agent thinks bleeds
geometric shapes; `⏸` in place of the circle for one paused on a rate limit), and
only above them looks for subagents under `● main`. Every width keeps the bar —
the agent sheds the counts beside it first — so the shape holds at 48 columns. A
bee rather than a head because one workflow is a swarm of agents run in phases;
three is the cap.

**The drawer says all of it too, in the strip's own colours** — the same three
states, keyframes, duration and per-session phase, the same CSS for the shapes and
glyphs, differing only in size and padding: the sweep runs the row's width, the `!`
straddles its top edge at the left, the plates stand in its bottom-right corner one
size larger. A row and a tab describing one session differently is worse than
either saying nothing. Two things keep it honest: the rows are painted, never
rebuilt (`paintRows`, which here also protects the armed `✕`), and **the poll runs
while the drawer is open** — with nothing attached the drawer is all there is.

**The mark is a cell of its own beside the name, never inside it.** `.name` is the
session's name and nothing else — the page reads it back to attach, rename and
close — and a glyph spliced into it produced a session called
`⭐pockterm-ui-oWck6x` that tmux had never heard of.

**Two things repaint the strip, and only one of them runs in the pocket.** The
poll (`pollTabs`, `TAB_POLL_MS` 3000) asks while the terminal is on screen *and*
the page is in front, so it stops the moment the phone is put down. The other is
the finish itself: `onControl` calls `renderTabs` on a `notify` frame. Without
that call a tab kept the colour it had when the page went behind something —
reported as the tab standing at "форматирует" after the agent had finished, with
scrolling the pager up and down as the way to get the strip redrawn.

The two halves fit because the server sends that frame to every page **except**
the ones with that very session on screen (`Notices.Send`, and the page reports
which it is with a `visible` frame). So the case where the poll is off is the
case where the frame arrives, and neither covers for the other: on screen the
poll does it, behind something the frame does. `a finish repaints the strip with
nothing else left to do it` pins exactly that — it puts the page behind something
through the page's own `visibilityState`, waits for the server's
`notify: done demo to 1 page(s), 0 showing it`, and then gives the strip five
seconds it cannot get from a poll that is not running. Checked against the defect:
with the `renderTabs` call removed the journal line still appears and the tab
never changes.

## The row is the owner's, and a held tab is carried

tmux orders sessions by name, which is the one order nobody chose: the strip is read
dozens of times a day, and the session you keep coming back to is not the one whose
name sorts first.

**The gesture is the press that already existed.** A hold picks the tab up — and
puts the plate under it, which is what the hold used to be for — travel then
rearranges the row, and a press that does not travel is still the question about the
mark. Not a plain drag: that scrolls the strip, which a row wider than the screen
needs. The one non-passive listener here is that `touchmove`, because while a tab is
carried the browser must not take the gesture as its own sideways scroll.

**Where the tab goes is the finger's x, and reading the y as well is what broke
it.** The first version asked `elementFromPoint` what was under the finger, which
needs the finger to stay inside a strip 34px tall at the edge of the screen; a
thumb travelling sideways arcs out of it within a centimetre, the point lands on the
terminal, and the row stops rearranging while the gesture is plainly still going.
`dropIndex` in `web/js/carry.js` counts how many of the other tabs the finger is past
the middle of, and there is no y to pass it — there is one row and no second place to
drop a tab.

**And the hand holding the tab covers it** — "под пальцем не видно". Two answers,
both about what sticks out around a thumb: the lift is a ring in the accent colour
rather than a shade (a shade is only readable on the part that is hidden), and the
plate stays — the same `#kind-help` that answers what a mark means, now saying which
session is in hand and following it along the row, dropped `CARRY_DROP` (44px) below
the strip rather than the 4px the question's plate uses. One element, two claims, so
it carries `carrying` while making the second and the question's timer is cleared: a
carry lasts as long as it lasts.

**A mouse carries a tab by a plain drag, and needs no hold.** Every listener here
was for touches, so on a laptop the row could not be rearranged at all. The hold is
not copied over — it buys the gesture back from the strip's sideways scroll, and a
mouse scrolls that with a wheel; five pixels of travel is what tells a drag from the
click that switches session. `carryTo` and `dropCarry` are shared, and
`mousemove`/`mouseup` are on the document for the same reason the y is not read.
A release ends in a click on whatever is under it, so the drag sets `helpHeld`, the
same thing that swallows the click at the end of a hold. **A touch leaves mouse
events behind it, and those are not a mouse**: they arrive after `touchend` and
would clear that suppression, turning "what is this tab" into a switch to it —
anything within 700ms of a touch on the strip is ignored.

**The order lives in tmux, on the sessions themselves** (`@pockterm-order`, beside
`@pockterm-kind`), for the three reasons the kind does: CI restarts this binary
several times a working day, a second phone must see the same row, and a closed
session takes its slot with it instead of leaving a hole. `SortByOrder` puts the
placed ones first and leaves everything else where tmux had it, so a session started
after the last drag lands at the end rather than in the middle of a row somebody
arranged. The sort is applied where the list is served, not in the page, or the
drawer and the strip would disagree.

The page sends **names, not indices** (`/api/sessions/order`) and the server stamps
each with its place: a session closed between the drag and the save is simply not
found, and the row is redrawn from tmux on the next poll anyway. Every name is
checked against the list the server just produced, the value reaching a tmux command
line. `saveTabOrder` writes the new signature itself, `renderTabs` refusing to
rebuild while a tab is carried.

**The check was the wrong one, and it was the rename field's.** `session.ValidName`
bounds what the owner may type into that field at 1-24 characters, which is about a
tab on a phone; `orderer` reused it as its gate, and a session another tool started
is not bound by it. The one named `ana-gate-window-authority` — 25 characters, a
worktree session of another project — was therefore dropped from every save without
a word: the tab was dragged out of the end of the row, the save answered success,
and the next poll put it back. Reported on 2026-09-09 as the tab jumping back
however often it was dragged, and the journal had said it all along — `tab order: 12
sessions` against a page reporting `count: 13`. The gate is now
`session.SafeName`, which asks what a command line cares about and nothing else: no
`.` or `:` (tmux addresses windows and panes with them), no leading `-` (a flag), no
control characters, and a length bounded only against the absurd. Length is not a
safety property, and the two gates are named apart so the next reader cannot mistake
one question for the other.

**A save that did not save says so.** The endpoint answered `204 No Content`
whatever happened, so the page reported `ok` and adopted the row it had drawn — the
one shape a defect must never have here. It now answers `{"skipped":[…]}`, normally
empty; a name in it means that tab kept its old place, so the page does not adopt
the row, says which tab in a toast, and lets the next poll draw what the server will
actually serve. The journal names it too, with the reason (`tab order: <name> keeps
its place — …`) and a count of what was placed against what was asked
(`tab order: 12 of 13 sessions`). The browser test carries the defect: a session
tmux itself named too long for the rename field is dragged, and what is asserted is
the stamp reaching tmux — with the old gate the option is never written and the row
travels back on its own.

**And a row three screens wide has to scroll itself to where you were sent.** Which
tab is current is said by a frame around it, and a frame off screen says nothing —
reported after following a notification, which is the one switch nobody's finger was
on the strip for: the page attached to the session the notice named and the row stayed
wherever it had been left. `showCurrentTab` centres it, and three things bound it. It
**yields to the finger** — never while a tab is carried, while a press is asking what
a mark means, or within 700ms of a touch on the strip, a flick being a scroll somebody
chose. It moves **only when the current tab changed** (`tabShown`) and only when the
tab is not already whole on screen, a strip that jumps when it did not have to being
worse than one that stays put. And the tap is asked **even when there is nothing to
switch to**: half the taps in the journal name the session already on screen, so the
switch that used to do the scrolling never happened.

## A tab also says what it is, and that is a different question

Colour says what a session is doing; **form says what it is**. A tab carries the
glyph of the button that started it, before the name — `▸` shell, `❄️` claude,
`⚡` yolo, `↻` continue, `★` for one the owner added — and the drawer names that
button in the row's meta line. The glyphs are the `+` menu's own, so there is
nothing to learn. One vocabulary (`web/js/kinds.js`), shared by the menu, the strip
and the drawer.

The question exists because **the name stopped being able to answer it**: sessions
are named after the folder they were started in, so `natal` and `natal-2` are one
project opened two different ways, and which is the yolo one was nowhere on screen.

The drawer's row carries two more facts, both replacing `1 window` — a constant, the
Makefile creating one window and the page having no window switcher. What is there
now varies: **where the pane actually is** (`pane_current_path` through
`session.ShortDir`; the name says where the session was *opened*, and one opened in
`~/work` spent an afternoon in `~/work/self` with nothing saying so) and **how long
it has been up** (`shortAge`, one coarse unit). The path is shortened on the server,
the paths it is measured against being the host's: `/api/dirs` tells the page what
the root is *called*, never where it is.

**tmux keeps the fact, and the Makefile writes it there.** The server passes `KIND=`
beside `DIR=` and `PREFIX=`, the Makefile stamps it as a user option
(`@pockterm-kind`), and the server reads it back in the same `list-sessions` that
fetches the row — so a name and its type cannot be fetched separately and disagree.
Through the Makefile for the same reason `PREFIX` goes that way: only it knows which
number came out free. Three things follow from where it is kept: it survives a
rename, it survives this binary's restarts, and there is no register of the server's
own to drift out of step with tmux.

`session.Kind` is the gate — the value reaches a make command line and then a tmux
command inside the recipe — and what may pass is a known preset's name or
`custom:<id>` of a button that exists, **by id and not by label**, so renaming keeps
the sessions it started; an id the store no longer has draws the shared `★` and no
name rather than guessing.

**Make's own variables do not travel into the session.** A variable given on a make
command line is exported to the recipe *and* carried in `MAKEFLAGS`, so every session
the page started held `PREFIX`, `DIR`, `KIND` and `CMD` in its environment, and a
`make` typed by hand inside it inherited them: `make custom CMD=qwen` came out named
after the folder of the session it was run from and stamped with the button that had
started *that* one. **The cleaning goes on the pane's command**, and the obvious
placement does nothing: `env -u … tmux new-session …` changes the environment of the
tmux *client*, while the pane is started by the *server*, running since the first
session. That version was written, shipped and then measured — the variables were
still there. What works is wrapping the command the pane runs (`clean="env -u …";
cmd=$(1)`, the pane getting `"$clean $cmd"`), tmux handing that string to `sh`, which
honours the quoting the callers already use. `-e VAR=` on `new-session` reaches the
pane but only empties the variables, and an empty `DIR` is worse than an inherited
one (`DIR ?= $(CURDIR)` keeps the empty value).
`TestExampleMakefileKeepsMakesVariablesOutOfTheSession` reads the `spawn` definition
rather than the file, a mention in a comment not being a variable unset, and the UI
test reads `/proc/<pane_pid>/environ` of a session the page started — which is what
caught the placement being wrong.

**No `=` before the name in `set-option`.** That prefix means "exact match" to the
commands that take a session (`rename-session`, `kill-session` use it here), and
`set-option` reads its `-t` as a pane instead: it answers `no such session: =claude`
and the stamp silently never lands. `TestExampleMakefileStampsTheKind` refuses the
form outright.

A session nobody stamped says nothing and the page draws nothing. The one exception
is coarse on purpose: `tmuxcmd.KindFromStart` reads `#{pane_start_command}` and
answers **"shell" or nothing** — which button ran `agent-run
--dangerously-skip-permissions` is the Makefile's knowledge and this program refuses
to hold it. It never overrules a stamp.

**The stamp says who raised the tab, not what runs in it** (2026-11-18). A tab is
raised by one agent for another: since 15.11 `claude-relay` starts its successor from
a script file (`exec bash …/claude-relay/<id>.sh`), so `#{pane_start_command}` names
no agent and the session keeps whatever stamp it had — on ser8 four `con-*` tabs ran
`claude-glm-safe` under a bare `custom` and were drawn as ★, and the owner read it as
"the mark depends on who raised the tab". `session.LiveKind` reads the pane instead:
`#{pane_pid}` (asked for just before the start command), then down through shells
only, to the first wrapper that names an agent (`claude-glm-safe`, `gemini-key-safe`,
`node …/gemini`), and `agent-run` by its `AGENT_COMMAND` (none = Claude W). Shells
only, because an agent's own tools are its children — a `gemini-safe -p` for a second
opinion under a W session must not turn the tab Gemini. The running wrapper comes
first even when the original start command names an agent: replacing GLM with
DeepSeek in the same pane leaves that command pointing at GLM, and letting it win
kept ☀️ on the tab instead of 🌊 (2026-12-06). The start command is the fallback
for when the process tree says nothing, so a stamp the Makefile checked still
stands when the agent itself cannot be read.

**`/model` changes neither the wrapper nor the start command.** On s8 on
2026-12-06 (Claude Code 2.1.332), devops-2 and four con-* tabs still ran
`claude-glm-safe --model glm-5.3` while their own status lines said
`deepseek-v4.1-flash-max`; the API
still answered `custom:b11` and the tabs kept ☀️. For the GLM and DeepSeek
buttons only, the session list captures the agent's pane and `MatchModelKind`
reads the status line by its shape, `$ | <model>`, in the last twelve non-blank
lines. Model names in the transcript do not count, an unknown model changes
nothing, and a Cont button stays Cont when the model changes. Other agents pay
no extra `capture-pane` on the poll.

What it cannot see it leaves alone. Claude Code makes itself non-dumpable, so
`/proc/<pid>/environ` of the agent is closed even to its owner, and the account it
runs as (`CLAUDE_CONFIG_DIR`) is unreadable from outside. A project's launcher behind
`agent-run` (exante's `xnt-seed`, which sets the account from `--ge` itself) ends the
walk with no answer and the stamp stands — so the opener is the one who has to stamp
the right button there: `xnt-lr --claude --ge` was stamped `yolo` (W) by exante's own
`xnt_kind`, and no reading of the processes would have said G.

**The mark is picked from a grid**, which replaced a trick: the way to give a button
a glyph was to type an emoji at the front of its label, something you had to know and
a character out of a name that has 24. `MARKS` in `web/js/kinds.js` is the vocabulary
— curated rather than a keyboard, the glyph being read at 13px — and the picker is a
popup grid beside the label field, mark and label being the pair a button is named
by. Picking the glyph already chosen clears it.

Four things about it were wrong on the first devices that saw it, and each is a rule:
**the grid opens under the button that opens it** (it was appended at the end of the
panel, a screen away from a 44px target); **that button had been drawn as a full-width
bar**, `#buttons-box .add button` styling the Add button and an id selector losing to
it — `#buttons-box .add #custom-mark` is what wins; **nothing in the picker may move
the focus** (`keepsTerminalFocus` on the button and every glyph), hiding the grid
hiding the element that has focus; and **the mark has to share its line with the
name** — every input in this form is `flex: 1 1 100%`, so the name wrapped to the next
row and left the mark button belonging to nothing, until `#buttons-box .add
#custom-label` gave that field `auto`. The field is labelled `название`, since what it
holds is the button's own name.

**The form shows the glyph the button will be drawn with, not the one that was
picked.** Nothing picked is the common case, and a `⭐` on the form while the row two
lines up shows `❄️` describes the form's own state instead of what is being edited —
"сейчас там звезда всегда". `paintMarkButton` asks `markOf` the same question the row
and the tab ask, and follows the label as it is typed. The button is only *lit* for a
glyph actually chosen — a different claim, and the grid's highlight is where it
belongs.

**U+FE0F asks for the colour form and does not get it on its own.** The marks were
stored and drawn with the selector and still came out monochrome on the tabs and in
the `+` menu, while the drawer's list — heavier weight, larger size — reached the
colour font: two answers for one glyph. `font-family: system-ui` resolves to a font
that has a *text* glyph for `❄` and `☀`, and a font that has the glyph is where the
lookup stops. So the mark lives in a `.kind` cell on every surface, and that cell puts
the colour fonts first (`Noto Color Emoji`, `Apple Color Emoji`, `Segoe UI Emoji`) and
asks outright with `font-variant-emoji: emoji`. Both halves are needed: the property
is recent, and the stack alone still loses to a text glyph in a font listed ahead of
it. The monochrome-only marks (`▸ ✦ ↻ ⬡`) are untouched. Two things follow from the
cell: the tab's mark is no longer dimmed (`opacity: 0.7` on a coloured glyph reads as
a washed-out label), and the gap between mark and label is a margin on the cell rather
than a space in the text — `assert.match(text, /⚡ Ярость/)` had to become
`/⚡\s?Ярость/`.

The glyphs carry U+FE0F where they have a colour form (`❄️`, not `❄`): in text
presentation a mark takes the colour of whatever it sits in, so on a tab it came out
the same shade as the name. `markOf` is the one order of precedence and every surface
goes through it — the mark that was picked, then a mark the label leads with, then
what the id is known for (a default's own glyph, or the name of an agent this
recognises), then the shared `★`. `kindMark` answers a tab by looking the button up
and calling the same function. Two names are guessed at and no more: **Claude is
cold, Codex is sol** (`❄`, `☀`, the owner's own vocabulary), and one tap in the grid
overrules either. The mark lives in a span of its own, never in the label — the kind
arrives on a later poll than the name.

**A long press asks what a glyph means.** There is no hover on a phone and the mark is
too small to be a target, so the press that would switch session holds instead and a
plate appears under the tab with the mark and the button's name — under it, the strip
*being* the top edge of the screen. It cancels if the finger travels, and it swallows
the click it ends in. The UI test drives it through the browser's own touch input
(CDP `Input.dispatchTouchEvent`), only a real press producing the click that has to be
swallowed.

## A project's tabs fold into one, by setting

Asked for on 2026-10-29, with six `anabasis-*` tabs and three of exante's on the
owner's strip: `▤ Группы` in the drawer's settings (`#tab-groups`, per device in
`localStorage` as `pt-groups`, off by default) folds the tabs of one project into one
tab, and a tap on that tab opens the list of them (`#group-menu`) — up from a strip at
the bottom, down from one at the top — where a row switches.

- **The project is the folder first, and the name only where no folder says it.**
  The owner said the first half before the code did: exante's own session is `exante` and the ones it starts are `xnt-lr-845`,
  `xnt-lr-tdebt-527`. All three stand in `~/work/exante`, which is what the server
  already reports as `dir` (`session.ShortDir`), so the project is its first segment
  (`projectOf`, js/groups.js). Where a pane is in a git worktree outside its
  repository (`yarr-any-order` beside `yarr`, `ana-wt/belt` beside `anabasis`),
  the server reads the worktree's `.git` file and sends the main repository as
  `project` (`session.WorktreeProject`) while keeping `dir` as the worktree's own
  path for the drawer's subtitle; a trailing `-wt` on the first segment is also
  stripped as a fallback. A session the server gives no `dir` for stands alone.
  **One project on several hosts is one group** (owner, 2026-12-01: «группируем
  вкладки одного проекта на разных машинах»). Until then the key carried the host
  (`anabasis@s8`), on the argument that two working copies are two things and one
  tab would switch machines under a tap meant to switch sessions; the strip then held
  an anabasis tab per machine. The rows of the list keep `name@host`, which is where
  the machine is still said. `~` and absolute paths keep the host: they are not
  projects, and `~` here has nothing to do with `~` on s8. The row led by the session
  named after the project takes this host's copy first, then the exact name on any
  host, then a numbered one (`projectMember`). A group across hosts gathers tabs
  that need not stand together in the merged list, so `stripSignature` compares the
  names in the order the folded strip draws them, not the order they arrive in — the
  same folded row must not be rebuilt under a finger.
  A session that `cd`s into another project moves to that group on the next poll —
  `dir` is where the pane is now, which is the fact the drawer's rows already show.
- **The whole chain, in the order it is asked.** It grew one case at a time, each
  fix adding a fallback for one more place a pane can stand, and each next case was
  fixed again from the rule above alone — eight commits between 2026-10-29 and
  2026-12-05. Change the chain here, not beside it.
  1. The name, on the page, for the prefixes listed in `NAME_PROJECTS`
     (js/groups.js): `dev-<тема>` is devops wherever it stands (owner, 2026-12-04).
  2. On the server, `session.PaneProject` (cmd/pockterm/main.go builds the call): a
     pane **strictly inside** the projects root answers by its directory alone —
     the `.git` file of a worktree (`worktreeMain`), else the siblings of a removed
     worktree in a `<x>-wt` folder (`siblingsMain`), else nothing and the page
     takes `dir`. A worktree whose `.git` file names a repository that is gone
     (its `<repo>/.git` is missing) is no live worktree, and such a sibling is
     not counted among the folder's repositories; a removed worktree record
     under a live repository keeps naming it (2026-12-26: leftovers of a test
     stood beside `ana-wt` and every landed tab fell out of its project's
     group).
  3. A pane in no project — `$HOME`, outside the root, **or the root itself** — tries
     in turn, taking the first that lies inside the root: where the pane was
     started (`pane_start_path`, a relay from a deleted worktree lands in `$HOME`),
     where its relay handoff lives (`RelayDir`, the second relay starts in `$HOME`
     too), and the project folder the session's name begins with (`NameDir`:
     `qa` → `~/work/qa`, `anabasis-t-newtask` → `~/work/anabasis`).
  4. Nothing found: `project` is empty, and the page groups by `dir` — a pane in
     the root alone is then the group `work`.

  The root itself was the last hole: it counted as inside, so a tab `qa` that sat
  in `~/work` was answered by its directory as `work` while `qa-2` in `~/work/qa`
  was `qa`, and the name was never asked (RPi5, 2026-12-05). The root holds the
  projects and is none of them (`inProject`).
- **A project with one session is a plain tab.** A group of one would be a tap that
  opens a list holding the tab already in view.
- **The folded tab says what its tabs say, all at once**: the most urgent state
  (`asking` over `working` over `done`), the plates and heads summed
  (`groupBackground`), the frame when any of them is on screen, the in-grid mark when
  any is in the grid, and a silver circle with how many tabs it holds (`.gcount`, in
  the line — the edges already carry the heads and the plates). Its kind mark is
  drawn only when all its tabs share one.
- **It is labelled with the tab chosen in it, and wears that tab's mark** (asked
  for the same day, and the mark 2026-11-02 when a mixed pack of Claude and Gemini
  tabs in `anabasis` left the folded tab bare): the one on screen, else the one of
  its tabs last visited (`visited`), else the project's name — and where a session
  in the group carries the project's name, its mark is that session's, otherwise
  the shared mark when all its tabs have the same one (`groupKind`). `groupPick`
  answers which tab, the label is a span of its own (`.gname`) and is repainted,
  never rebuilt. The project's name stays in the title, the long-press plate and
  the list's head.
- **It stands where its first tab stood, and is carried as a run.** It carries a
  `data-session` like any tab — whichever of its members is on screen, else the
  first — so the frame, the scroll to the current tab and the carry find it without
  learning about groups. Saving the row unfolds it (`rowNames`), so the host keeps a
  flat order in which a project's tabs are contiguous.
- **The list is one of the terminal screen's popups**: same scrim, same
  `showTermPopup`, so a tap outside closes it and opening + or 📎 closes it. It is
  over the pane, never in the column (the pane keeps its rows — the test reads
  `#{pane_height}`), and painted on every poll rather than rebuilt while the same
  tabs are in it. Test: `one tab per project, a list off it towards the pane, and a
  row in it switches`, checked against the list hanging the wrong way at the top.
- **The drawer folds the same projects into one row named as the project** (asked
  the same day: "группировку тоже в меню добавь через схлопывание с отображением
  значков", then "только там имя проекта пусть будет отображаться а не вкладка").
  The first cut put a head row over every session of the project, the one named
  after it included, and the owner circled the pair: "лишняя сущность". So the
  session named after the project *is* the row (`groupRows`): it keeps its ✎ and ✕,
  a tap on it attaches, and its chevron and circle — padded to a finger — open and
  close the rest, which hang under it indented. Only a project with no such session
  gets a head of its own, which is not a session and opens on a tap anywhere.
  Collapsed, the row says what the folded tab says: the most urgent state, the plates
  and heads summed, the count, the frame when the session on screen is in it; opened,
  it is its own session again. Collapsed by default, which ones are open per device
  (`pt-expanded`), and toggled by hiding rows, never by rebuilding them. Test: `the
  drawer folds them into the session named after the project, opened by its circle`,
  checked against a head standing over the session named after the project.

**Opening the list gives the focus up, inside the touch.** The folded tab takes no
focus (`keepsTerminalFocus`), and that was taken for enough: the field kept the focus
it had, the list coming up moved the layout, and Android raised a keyboard on every
tap — `kb up after:"group"` 175-211ms behind each `group-menu` in the journal
(2026-10-29, the same day it shipped). `openGroupMenu` calls `releaseTerminalFocus`
first, as `attach` does. Test: `opening the list gives the focus up, or Android raises
the keyboard`.
