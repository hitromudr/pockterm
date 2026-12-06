package session

import "testing"

// fakeProcs is a process tree as /proc would show it: argv, the children and
// the environment of each pid.
type fakeProcs struct {
	argv map[int][]string
	kids map[int][]int
	env  map[int]map[string]string
}

func (f fakeProcs) Argv(pid int) []string        { return f.argv[pid] }
func (f fakeProcs) Children(pid int) []int       { return f.kids[pid] }
func (f fakeProcs) Env(pid int, k string) string { return f.env[pid][k] }

// The buttons as they stood on ser8 on 2026-11-18.
var liveButtons = []Custom{
	{ID: "yolo", Label: "Claude W (yolo)", Mark: "❄️"},
	{ID: "b2", Label: "Claude W Cont (yolo)", Target: "cont-yolo", Mark: "❄️"},
	{ID: "b9", Label: "Claude G (yolo)", Cmd: "claude-ge-safe --dangerously-skip-permissions", Mark: "❄️"},
	{ID: "b11", Label: "Claude GLM (yolo)", Cmd: "claude-glm-safe --dangerously-skip-permissions", Mark: "☀️"},
	{ID: "b12", Label: "Claude GLM Cont (yolo)", Cmd: "claude-glm-safe -c --dangerously-skip-permissions", Mark: "☀️"},
	{ID: "b15", Label: "Claude DS (yolo)", Cmd: "claude-ds-safe --dangerously-skip-permissions", Mark: "🌊"},
	{ID: "b16", Label: "Claude DS Cont (yolo)", Cmd: "claude-ds-safe -c --dangerously-skip-permissions", Mark: "🌊"},
	{ID: "b7", Label: "Gemini 4 W (yolo)", Cmd: "gemini-key-safe --yolo -m gemini-4-argon", Mark: "✴️"},
	{ID: "b13", Label: "Gemini 4 G (yolo)", Cmd: "gemini-sub-safe --yolo -m gemini-4-argon", Mark: "✴️"},
}

// relayStart is what a claude-relay successor's pane was created with since
// 15.11.2026: the command went into a script file and argv carries its path, so
// the start command names no agent at all.
const relayStart = `"exec bash /home/dms/.cache/claude-relay/da042ad8.sh"`

func TestLiveKindReadsTheWrapperThatRuns(t *testing.T) {
	// con-glm on ser8, 2026-11-18: stamped a bare `custom` by whoever raised the
	// tab, running claude-glm-safe — drawn as ⭐ instead of the GLM button.
	p := fakeProcs{
		argv: map[int][]string{
			10: {"bash", "/home/dms/.cache/claude-relay/da042ad8.sh"},
			11: {"bash", "/usr/local/bin/claude-glm-safe", "--model", "glm-5.3", "--permission-mode", "auto", "--session-id", "da04", "[ЭСТАФЕТА; prompt]"},
			12: {"/home/dms/.local/bin/.claude-real", "--model", "glm-5.3"},
		},
		kids: map[int][]int{10: {11}, 11: {12}},
	}
	if got := LiveKind(liveButtons, p, "custom", relayStart, 10); got != "custom:b11" {
		t.Errorf("relay tab running claude-glm-safe: got %q, want custom:b11", got)
	}
	// The same tab raised from a W session keeps the W session's stamp: the
	// stamp is who raised it, the process is what runs in it.
	if got := LiveKind(liveButtons, p, "yolo", relayStart, 10); got != "custom:b11" {
		t.Errorf("relay glm tab under a W stamp: got %q, want custom:b11", got)
	}
	// A Gemini successor raised in a Claude G tab.
	g := fakeProcs{
		argv: map[int][]string{
			10: {"bash", "/home/dms/.cache/claude-relay/5c8c.sh"},
			11: {"bash", "/usr/local/bin/gemini-key-safe", "--yolo", "-m", "gemini-4-argon", "--session-id", "5c8c"},
			12: {"/home/dms/.local/share/node/v24/bin/node", "/home/dms/.local/libexec/gemini/gemini", "--yolo"},
		},
		kids: map[int][]int{10: {11}, 11: {12}},
	}
	if got := LiveKind(liveButtons, g, "custom:b9", relayStart, 10); got != "custom:b7" {
		t.Errorf("gemini-key successor in a G tab: got %q, want custom:b7", got)
	}
}

func TestLiveKindFollowsAnAgentReplacedInTheSamePane(t *testing.T) {
	// When switching from GLM to DeepSeek replaces the wrapper, tmux still keeps
	// the command the pane was originally created with. The old command must not
	// hold the tab at ☀️ while claude-ds-safe is the agent actually running.
	start := `"env AGENT_COMMAND=claude-glm-safe agent-run --dangerously-skip-permissions"`
	p := fakeProcs{
		argv: map[int][]string{
			10: {"bash", "-c", "env AGENT_COMMAND=claude-glm-safe agent-run --dangerously-skip-permissions"},
			11: {"bash", "/usr/local/bin/claude-ds-safe", "--dangerously-skip-permissions", "--model", "deepseek-v4.1-flash-max"},
			12: {"/home/dms/.local/bin/.claude-real", "--model", "deepseek-v4.1-flash-max"},
		},
		kids: map[int][]int{10: {11}, 11: {12}},
	}
	if got := LiveKind(liveButtons, p, "custom:b11", start, 10); got != "custom:b15" {
		t.Errorf("DeepSeek replaced GLM in the same pane: got %q, want custom:b15", got)
	}
	if got := SessionKind(liveButtons, p, "custom:b11", []Pane{{Start: start, PID: 10}}); got != "custom:b15" {
		t.Errorf("session after DeepSeek replaced GLM: got %q, want custom:b15", got)
	}
}

func TestMatchModelKindFollowsSlashModel(t *testing.T) {
	// devops-2 and the con-* tabs on s8, 2026-12-06: /model changed the footer
	// to DeepSeek, while claude-glm-safe and its --model glm-5.3 argument stayed
	// in the process tree. Their API still said custom:b11 and the tabs drew ☀️.
	screen := "● The old reply mentions glm-5.3 and deepseek-v4.1-flash-max in prose.\n\n" +
		"  ctx 14% | dms@s8:~/work/devops (develop) $ | deepseek-v4.1-flash-max · xhigh\n" +
		"  ⏵⏵ bypass permissions on · 1 monitor · ↓ to manage\n"
	if got := MatchModelKind(liveButtons, "custom:b11", screen); got != "custom:b15" {
		t.Errorf("GLM tab after /model DeepSeek: got %q, want custom:b15", got)
	}
	// Continue is still Continue on the other model.
	if got := MatchModelKind(liveButtons, "custom:b12", screen); got != "custom:b16" {
		t.Errorf("GLM Cont tab after /model DeepSeek: got %q, want custom:b16", got)
	}
	glm := "  ctx 20% | dms@s8:~/work/yarr (master)?1 $ | glm-5.3\n"
	if got := MatchModelKind(liveButtons, "custom:b15", glm); got != "custom:b11" {
		t.Errorf("DeepSeek tab after /model GLM: got %q, want custom:b11", got)
	}
	if got := MatchModelKind(liveButtons, "custom:b16", glm); got != "custom:b12" {
		t.Errorf("DeepSeek Cont tab after /model GLM: got %q, want custom:b12", got)
	}
	// Model names in the transcript, an unknown model, and a missing footer are
	// not evidence: silence leaves the process's answer alone.
	for _, s := range []string{
		"● Switched from glm-5.3 to deepseek-v4.1-flash-max\n",
		"  ctx 14% | dms@s8:~/work/devops $ | opus · xhigh\n",
		"  ctx 14% | dms@s8:~/work/devops $ | deepseek-v4.1-flash-max\n" +
			"  ctx 14% | dms@s8:~/work/devops $ | opus · xhigh\n",
		"",
	} {
		if got := MatchModelKind(liveButtons, "custom:b11", s); got != "custom:b11" {
			t.Errorf("screen %q changed the kind: got %q", s, got)
		}
	}
}

func TestModelAwareKindLimitsCapturesToSwitchableAgents(t *testing.T) {
	for _, kind := range []string{"custom:b11", "custom:b12", "custom:b15", "custom:b16"} {
		if !ModelAwareKind(liveButtons, kind) {
			t.Errorf("%s needs its model footer read", kind)
		}
	}
	for _, kind := range []string{"", "custom", "yolo", "custom:b7", "custom:b9", "custom:missing"} {
		if ModelAwareKind(liveButtons, kind) {
			t.Errorf("%s does not need a capture", kind)
		}
	}
}

func TestLiveKindReadsAgentRunByItsEnvironment(t *testing.T) {
	// agent-run is the launcher of every agent: what runs behind it is its
	// AGENT_COMMAND, and none at all is plain Claude (W).
	tree := func(env map[string]string) fakeProcs {
		return fakeProcs{
			argv: map[int][]string{
				10: {"bash", "/home/dms/.cache/claude-relay/ac64.sh"},
				11: {"bash", "/usr/local/bin/agent-run", "--dangerously-skip-permissions", "--session-id", "ac64"},
				12: {"/home/dms/.local/bin/.claude-real", "--dangerously-skip-permissions"},
			},
			kids: map[int][]int{10: {11}, 11: {12}},
			env:  map[int]map[string]string{11: env},
		}
	}
	if got := LiveKind(liveButtons, tree(nil), "custom:b11", relayStart, 10); got != "yolo" {
		t.Errorf("plain agent-run in a GLM tab: got %q, want yolo", got)
	}
	if got := LiveKind(liveButtons, tree(map[string]string{"AGENT_COMMAND": "claude-ge-safe"}), "yolo", relayStart, 10); got != "custom:b9" {
		t.Errorf("agent-run with claude-ge-safe under a W stamp: got %q, want custom:b9", got)
	}
	// W Cont stays W Cont: the same agent, and the stamp knows the button.
	if got := LiveKind(liveButtons, tree(nil), "custom:b2", relayStart, 10); got != "custom:b2" {
		t.Errorf("W Cont tab running W: got %q, want custom:b2", got)
	}
}

func TestLiveKindLeavesAProjectLauncherAlone(t *testing.T) {
	// xnt-lr on the RPi5, 2026-11-18: exante's xnt-seed behind agent-run picks
	// the account itself and sets it in an environment that Claude Code does not
	// let anybody read. Nothing on the outside says which account, so the stamp
	// stands — a guess of W would be a wrong answer that looks like the right one.
	start := `"env -u KIND AGENT_COMMAND=/home/dms/work/exante/tools/xnt-seed agent-run 'lr' '--claude' '--ge'"`
	p := fakeProcs{
		argv: map[int][]string{
			10: {"bash", "-c", "t0=$(date +%s); env -u KIND AGENT_COMMAND=/home/dms/work/exante/tools/xnt-seed agent-run 'lr'"},
			11: {"bash", "/usr/local/bin/agent-run", "lr", "--claude", "--ge", "--start"},
			12: {"/home/dms/.local/bin/.claude-real", "--append-system-prompt", "…"},
		},
		kids: map[int][]int{10: {11}, 11: {12}},
		env:  map[int]map[string]string{11: {"AGENT_COMMAND": "/home/dms/work/exante/tools/xnt-seed"}},
	}
	for _, stamp := range []string{"yolo", "custom:b9"} {
		if got := LiveKind(liveButtons, p, stamp, start, 10); got != stamp {
			t.Errorf("project launcher under %q: got %q", stamp, got)
		}
	}
}

func TestLiveKindDoesNotReadTheAgentsOwnTools(t *testing.T) {
	// A W session that asks Gemini for a second opinion runs gemini-safe as its
	// own child. That is the agent's tool, not the agent: the walk stops at the
	// first program that is not a shell.
	p := fakeProcs{
		argv: map[int][]string{
			10: {"bash", "/home/dms/.cache/claude-relay/ac64.sh"},
			11: {"/home/dms/.local/bin/.claude-real", "--dangerously-skip-permissions"},
			12: {"/bin/bash", "-c", "gemini-safe -p 'second opinion'"},
			13: {"bash", "/usr/local/bin/gemini-safe", "-p", "second opinion"},
		},
		kids: map[int][]int{10: {11}, 11: {12}, 12: {13}},
	}
	if got := LiveKind(liveButtons, p, "yolo", relayStart, 10); got != "yolo" {
		t.Errorf("agent's own tool relabelled the tab: got %q, want yolo", got)
	}
	// A start command that already names the agent is not second-guessed.
	start := `"env AGENT_COMMAND=claude-glm-safe agent-run --dangerously-skip-permissions"`
	if got := LiveKind(liveButtons, p, "custom:b11", start, 10); got != "custom:b11" {
		t.Errorf("start naming an agent was overridden: got %q", got)
	}
	// No pid (an older line, a session that is gone): the stamp as it was.
	if got := LiveKind(liveButtons, p, "custom", relayStart, 0); got != "custom" {
		t.Errorf("no pid: got %q", got)
	}
}

func TestRelayDirReadsHandoffFromTheAgentPrompt(t *testing.T) {
	// con-split on s8, 2026-11-30: a second relay after the first landed in
	// $HOME leaves both pane_current_path and pane_start_path as /home/dms;
	// only the handoff path in the relay prompt still names contellect-wt/252.
	prompt := "[ЭСТАФЕТА: МЕЖСЕССИОННОЕ СООБЩЕНИЕ]\n" +
		"1. Прочитай хендоф целиком: /home/dms/work/contellect-wt/252/HANDOFF-con-split-252.md\n" +
		"2. Выполни `~/work/dotfiles/bin/claude-relay adopt`"
	p := fakeProcs{
		argv: map[int][]string{
			10: {"bash", "/home/dms/.cache/claude-relay/ba04ffbf.sh"},
			11: {"bash", "/usr/local/bin/claude-glm-safe", "--model", "glm-5.3", "--session-id", "ba04ffbf", prompt},
			12: {"/home/dms/.local/bin/.claude-real", "--model", "glm-5.3", prompt},
		},
		kids: map[int][]int{10: {11}, 11: {12}},
	}
	if got := RelayDir(p, 10); got != "/home/dms/work/contellect-wt/252" {
		t.Errorf("RelayDir = %q, want /home/dms/work/contellect-wt/252", got)
	}
	// A handoff stored in the shared corpus archive does not claim the tab for
	// the corpus project.
	corpus := "[ЭСТАФЕТА]\n1. Прочитай хендоф целиком: /home/dms/work/corpus/handoffs/s8/2026-11-30-devops.md\n2. adopt"
	pCorpus := fakeProcs{
		argv: map[int][]string{
			10: {"bash", "/usr/local/bin/gemini-key-safe", "--yolo", corpus},
		},
	}
	if got := RelayDir(pCorpus, 10); got != "" {
		t.Errorf("corpus handoff: got %q, want empty", got)
	}
	if got := RelayDir(nil, 10); got != "" {
		t.Errorf("nil procs: got %q", got)
	}
	if got := RelayDir(p, 0); got != "" {
		t.Errorf("zero pid: got %q", got)
	}
}

func TestSessionKindFindsTheAgentInAnotherWindow(t *testing.T) {
	// con-clean on s8, 2026-12-01: the agent in window 0, a zsh running a bench
	// script in window 1, which was the active one. The tab carried no mark.
	p := fakeProcs{
		argv: map[int][]string{
			10: {"bash", "/home/dms/.cache/claude-relay/9642d9f3.sh"},
			11: {"bash", "/usr/local/bin/claude-glm-safe", "--model", "glm-5.3", "--dangerously-skip-permissions", "--session-id", "9642"},
			12: {"/home/dms/.local/bin/.claude-real", "--model", "glm-5.3"},
			20: {"zsh", "-l"},
			21: {"bash", "/home/dms/.cache/contellect/run287.sh"},
			22: {"/home/dms/work/contellect/.venv/bin/python", "bench/run_ana_hunt_287.py"},
		},
		kids: map[int][]int{10: {11}, 11: {12}, 20: {21}, 21: {22}},
	}
	active := Pane{Start: "", PID: 20}
	agent := Pane{Start: relayStart, PID: 10}
	if got := SessionKind(liveButtons, p, "custom", []Pane{active, agent}); got != "custom:b11" {
		t.Errorf("agent in a window behind a shell: got %q, want custom:b11", got)
	}
	// One pane, the shell: nothing to read, the stamp stands.
	if got := SessionKind(liveButtons, p, "custom", []Pane{active}); got != "custom" {
		t.Errorf("shell alone: got %q, want custom", got)
	}
	// An agent in the active pane decides, whatever runs behind it.
	g := p
	g.argv = map[int][]string{}
	for k, v := range p.argv {
		g.argv[k] = v
	}
	g.argv[30] = []string{"bash", "/usr/local/bin/gemini-key-safe", "--yolo", "-m", "gemini-4-argon"}
	g.argv[31] = []string{"/home/dms/.local/share/node/v24/bin/node", "/home/dms/.local/libexec/gemini/gemini", "--yolo"}
	g.kids = map[int][]int{10: {11}, 11: {12}, 20: {21}, 21: {22}, 30: {31}}
	if got := SessionKind(liveButtons, g, "custom", []Pane{{PID: 30}, agent}); got != "custom:b7" {
		t.Errorf("gemini active, glm behind: got %q, want custom:b7", got)
	}
}

func TestAgentPaneIsWhereTheAgentRuns(t *testing.T) {
	// con-dev on s8, 2026-12-04: the agent in window 0, a zsh in window 1, the
	// active one. The tab of a working session was painted finished.
	p := fakeProcs{
		argv: map[int][]string{
			10: {"bash", "/usr/local/bin/claude-glm-safe", "--model", "glm-5.3"},
			11: {"/home/dms/.local/bin/.claude-real", "--model", "glm-5.3"},
			20: {"zsh", "-l"},
			30: {"bash"},
		},
		kids: map[int][]int{10: {11}},
	}
	if got := AgentPane(p, []Pane{{PID: 20}, {PID: 10}}); got != 1 {
		t.Errorf("agent behind a shell: got %d, want 1", got)
	}
	if got := AgentPane(p, []Pane{{PID: 10}, {PID: 20}}); got != 0 {
		t.Errorf("agent in the active pane: got %d, want 0", got)
	}
	if got := AgentPane(p, []Pane{{PID: 20}, {PID: 30}}); got != 0 {
		t.Errorf("no agent anywhere: got %d, want 0 (the active pane)", got)
	}
}
