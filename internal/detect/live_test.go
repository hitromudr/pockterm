package detect

import "testing"

// The three states of a real pane, captured off this machine's own sessions on
// 2026-08-04 rather than written from memory: the shapes are a TUI's and change
// with its releases, so the evidence is the test.
func TestLive(t *testing.T) {
	// A turn in flight. The tail is the agent's input box and status line, which
	// is what puts the counter six lines up instead of at the bottom.
	working := []string{
		"● Понял: состыковка — соотнесение карт через общий узел.",
		"  Сначала генерации.",
		"✶ Doing… (1m 13s · ↓ 3.9k tokens)",
		"────────────────────────────────",
		"❯ ",
		"────────────────────────────────",
		"  ctx 62% | dms@ai:~/work/self (master) $ | Opus 5 (1M context)",
		"  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← for agents",
	}
	// The same session a moment later. The counter is gone and the line it left
	// behind is the same words in the past tense — which is exactly the pair the
	// shape has to tell apart, and the reason none of the verbs is matched.
	done := []string{
		"● Жду прогон.",
		"✻ Cooked for 19s · 1 shell, 1 monitor still running",
		"────────────────────────────────",
		"❯ ",
		"────────────────────────────────",
		"  ctx 61% | dms@ai:~/work/exante (main) $ | Opus 5 (1M context)",
		"  ⏵⏵ bypass permissions on · 1 shell, 1 monitor · ← for agents",
	}
	cases := []struct {
		name  string
		lines []string
		want  bool
	}{
		{"a turn in flight", working, true},
		{"the turn is over", done, false},
		{"an older release counts behind the way out", []string{
			"✻ Wrangling… (esc to interrupt · 12s · ↑ 1.4k tokens)",
		}, true},
		// opencode 2.3 drops the "to"; off Sanya's server, 2026-11-15.
		{"opencode says it without the to", []string{
			"  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀",
			"   ⬝⬝⬝■■■■■ esc interrupt       ↓ 1 shell · 51.2K (5%) · $0.03  ctrl+p commands",
		}, true},
		// Antigravity, captured off anabasis-meta@a6 on 2026-12-18: a braille
		// spinner and an ASCII ellipsis, with the seconds absent on some frames.
		{"Antigravity runs a command", []string{
			"● Bash(SCRATCH=/home/dms/.ge...) (ctrl+o to expand)",
			"⣟  Running command...",
			"└ Tip: Use /diff to view uncommitted changes in your",
		}, true},
		{"Antigravity counts the command", []string{
			"⣯  Running command... 1s",
		}, true},
		// Codex CLI 0.155.1, measured in a private tmux session on 2026-12-18.
		{"Codex says how to interrupt the turn", []string{
			"• Выполню sleep 15.",
			"◦ Working (5s • esc to interrupt) · 1 background te…",
			"› Ask Codex to do anything",
		}, true},
		{"a tool call in flight with no counter yet", []string{
			"● Bash(make check)",
			"  ⎿  Running… (esc to interrupt)",
		}, true},
		// A turn waiting on the network. Captured off 2.1.241 on 2026-09-08 with
		// the API pointed at a closed port: the counter is replaced by the retry
		// line, so every rule above answers "no turn" and the watcher announced a
		// finish while the agent was still holding the request. Reported as "we
		// hang on this message, the work carries on, and a minute later it frees
		// itself" — the minute being the attempt in flight.
		{"a retry is a turn waiting, not a turn over", []string{
			"● Понял, смотрю.",
			"✻ API error · Retrying in 0s · attempt 1/10",
			"────────────────────────────────",
			"❯ ",
			"────────────────────────────────",
			"  ctx 47% | dms@ai:~/work/exante (main) $ | Opus 5 (1M context)",
		}, true},
		// The same line with the reason spelled out, which the pane truncates.
		// Both halves matter: on a phone the truncation leaves an ellipsis and the
		// spinner rule happened to answer, on a wide screen it does not — so the
		// same event read as work on one device and as finished on the other.
		{"the long form of the retry line, truncated by the pane", []string{
			"✻ Connection refused — a firewall or proxy may be blocking it (Co… · Retrying in 11s · attempt 6/10",
		}, true},
		// Attempts spent, captured off the same pane: the retry line is not on
		// screen at all afterwards, and what is left is the ordinary end-of-turn
		// line. That is what keeps the rule from latching — the sentence in the
		// transcript names the error, not an attempt.
		{"attempts spent: the line is gone and the turn is over", []string{
			"● API Error: Connection refused — a firewall or proxy may be blocking it (ConnectionRefused)",
			"✻ Cooked for 2m 58s",
			"────────────────────────────────",
			"❯ ",
		}, false},
		// The word in prose is not the state: an agent describing its own retries
		// leaves that sentence in the transcript, where it would keep a tab
		// working for as long as it stayed on screen.
		{"a sentence about retrying is not a retry", []string{
			"● Прогон упал на третьей попытке (attempt 3/10), повторяю вручную.",
		}, false},
		{"a plain shell says nothing either way", []string{
			"$ make check",
			"ok  	github.com/hitromudr/pockterm/internal/detect	0.004s",
			"$ ",
		}, false},
		{"the version in a prompt is not a counter", []string{
			"  ctx 14% | dms@ai:~/work/pockterm (main) $ | Opus 5 (1M context)",
		}, false},
		{"a counter scrolled far up a tall pane is not the present", append(
			[]string{"✶ Doing… (1m 13s · ↓ 3.9k tokens)"},
			filler(liveLines+1)...,
		), false},
		// Three more off the owner's own screen, sent in while this was being
		// written. They are here verbatim because the shapes are the whole rule:
		// the counter is bracketed and the line left behind is not.
		{"a finished turn with something still running", []string{
			"✻ Crunched for 4m 3s · 1 monitor still running",
		}, false},
		{"a turn with a tip drawn under the counter", []string{
			"* Doing… (43m 21s · ↓ 43.5k tokens)",
			"  ⎿  Tip: Use /clear to start fresh when switching topics and free up context",
		}, true},
		// The counter is ten non-blank lines up here: a task list under it, then
		// the input box and two status lines. This is what the bound is generous
		// for — the tail below the counter is as tall as the agent feels like.
		{"a turn above a task list and the input box", []string{
			"✢ Typing sessions by their button… (56m 24s · ↓ 129.5k tokens · thinking)",
			"  ⎿  ✔ Fix detect: multi-line menu options break the run",
			"     ✔ Read the agent's live counter to end a turn without the 30s wait",
			"     ◼ Type a session by the button that started it",
			"     ◼ Popup help over a tab's glyph",
			"",
			"────────────────────────────────",
			"❯ ",
			"────────────────────────────────",
			"  ctx 30% | dms@ai:~/work/pockterm (main)*22?4 $ | Opus 5 (1M context)",
			"  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← for agents",
		}, true},
		// The pair that broke it: a turn that is thinking rather than spending, so
		// the brackets carry a duration and no tokens at all. Both arrived from the
		// phone — one as the body of a "finished" notice raised mid-thought.
		{"thinking, with no tokens in the brackets", []string{
			"✢ Crunching… (4m 23s · still thinking)",
		}, true},
		{"thinking, said the short way", []string{
			"* Deciphering… (4m 59s · thinking)",
		}, true},
		{"a young turn with nothing to report yet", []string{
			"✻ Scampering… (29s · thinking more)",
		}, true},
		// A turn too young to have a duration: the star and the ellipsis are all
		// there is, and they are enough.
		{"named but not yet counting", []string{"✻ Pondering…"}, true},
		// The spinner's own frames, read out of Claude Code 2.1.234 rather than
		// collected by watching: `·` is the one this set did not have, and the shape
		// a long think draws carries no duration for the other rule to answer. Both
		// were captured off live sessions on 2026-08-18.
		{"the dot is a frame of the spinner too", []string{
			"· Unravelling… (thinking with xhigh effort)",
		}, true},
		{"a long think reports no duration at all", []string{
			"✻ Unravelling… (thinking with xhigh effort)",
		}, true},
		{"the dot with no ellipsis is not a counter", []string{
			"· ctx 21% | dms@ai:~/work (main) $ | Opus 5",
		}, false},
		{"a star with no ellipsis is the line the turn left behind", []string{
			"✻ Cooked for 19s",
		}, false},
		// The mark on the agent's own sentences is not a spinner. Reading it as one
		// would make every session with anything on screen look busy for good.
		{"the agent's own words are not a counter", []string{
			"● Готово: правки в трёх файлах…",
			"● Жду прогон.",
		}, false},
		{"nothing on screen", nil, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := Live(c.lines); got != c.want {
				t.Fatalf("Live = %v, want %v", got, c.want)
			}
		})
	}
}

// filler is output below the counter — lines with something on them, since
// blank ones do not count against the bound.
func filler(n int) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = "  reading internal/detect/live.go"
	}
	return out
}

// The bound counts lines with something on them: an agent leaves plenty of
// blank ones between its output and its input box, and a counter pushed out of
// range by those would be a turn reported as finished while it runs.
func TestLiveSkipsBlanks(t *testing.T) {
	lines := []string{"✶ Doing… (1m 13s · ↓ 3.9k tokens)"}
	for i := 0; i < liveLines*3; i++ {
		lines = append(lines, "   ")
	}
	if !Live(lines) {
		t.Fatal("blank lines counted against the bound")
	}
}

func TestAPIError(t *testing.T) {
	geminiStopped := []string{
		"✓ Bash(python3 -c 'import json')",
		"L sc1_2_r: [('флажк+и', np.float64(-7.8))]",
		"",
		"✕ [API Error: exception TypeError: fetch failed sending request]",
		"",
		"ℹ This request failed. Press F12 for diagnostics, or run /settings and",
		"  change \"Error Verbosity\" to full for full details.",
		"",
		"──────────────────────────────────────────────",
		" YOLO Ctrl+Y",
		"──────────────────────────────────────────────",
		" *   Type your message or @path/to/file",
		"──────────────────────────────────────────────",
		" ctx 13% | dms@ser8:~/work/yarr (master)?1 $ | gemini-4-argon",
	}
	if !APIError(geminiStopped) {
		t.Fatal("Gemini stopped on [API Error: ...] was not recognised")
	}

	// Once the owner sends the next message (`> дальше`), the old error still
	// sits in the scrollback above it and must no longer claim the session is
	// stopped on an error.
	geminiResumed := []string{
		"✕ [API Error: exception TypeError: fetch failed sending request]",
		"",
		"ℹ This request failed. Press F12 for diagnostics, or run /settings and change \"Error Verbosity\" to full for full details.",
		"",
		" > дальше",
		"",
		"✦ Продолжаю разбор логов.",
		"",
		"──────────────────────────────────────────────",
		" *   Type your message or @path/to/file",
		"──────────────────────────────────────────────",
	}
	if APIError(geminiResumed) {
		t.Fatal("an earlier Gemini API error above a new turn still read as stopped")
	}

	// Claude Code after its retry attempts run out: `● API Error: …` followed by
	// the ordinary turn duration summary.
	claudeStopped := []string{
		"● API Error: 529 Overloaded. This is a",
		"  server-side issue, usually temporary —",
		"  try again in a moment. If it persists,",
		"  check https://status.claude.com.",
		"",
		"✻ Cooked for 2m 58s",
		"──────────────────────────────────────────────",
		"❯\u00a0",
		"──────────────────────────────────────────────",
		"  ctx 62% | ~/work $ | Opus 5",
	}
	if !APIError(claudeStopped) {
		t.Fatal("Claude stopped on ● API Error: … was not recognised")
	}

	for _, terminalLine := range []string{
		"● Request timed out",
		"● Repeated 529 Overloaded errors · Opus is experiencing high load",
		"● Please run /login · API Error: 401 Invalid API key",
	} {
		pane := []string{terminalLine, "✻ Cooked for 19s", "──────────", "❯\u00a0"}
		if !APIError(pane) {
			t.Fatalf("Claude terminal failure %q was not recognised", terminalLine)
		}
	}

	// While Claude Code is still retrying, the turn is in flight (`Live` is true)
	// and has not stopped yet.
	claudeRetrying := []string{
		"● reading detect.go",
		"  ⎿  API Error: 500 {\"type\":\"error\"} · Retrying in 1 seconds… (attempt 1/10)",
		"──────────",
		"❯\u00a0",
	}
	if APIError(claudeRetrying) {
		t.Fatal("a retry in flight must not read as a stopped API error")
	}
}
