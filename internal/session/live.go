package session

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Procs is what LiveKind reads of the running processes: /proc on a host, a
// fixed tree in a test.
type Procs interface {
	Argv(pid int) []string
	Children(pid int) []int
	Env(pid int, key string) string
}

// ProcFS reads the processes of this host from /proc. Only the owner's own are
// readable, and only as far as they let themselves be: Claude Code makes itself
// non-dumpable, so its environment is closed even to the same user — which is
// why the walk reads the wrappers in front of it and never the agent.
type ProcFS struct{}

func (ProcFS) Argv(pid int) []string {
	b, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/cmdline")
	if err != nil || len(b) == 0 {
		return nil
	}
	return strings.Split(strings.TrimRight(string(b), "\x00"), "\x00")
}

func (ProcFS) Children(pid int) []int {
	p := strconv.Itoa(pid)
	b, err := os.ReadFile("/proc/" + p + "/task/" + p + "/children")
	if err != nil {
		return nil
	}
	var out []int
	for _, f := range strings.Fields(string(b)) {
		if n, err := strconv.Atoi(f); err == nil {
			out = append(out, n)
		}
	}
	return out
}

func (ProcFS) Env(pid int, key string) string {
	b, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/environ")
	if err != nil {
		return ""
	}
	for _, kv := range strings.Split(string(b), "\x00") {
		if v, ok := strings.CutPrefix(kv, key+"="); ok {
			return v
		}
	}
	return ""
}

// LiveKind matches the agent that actually runs in a pane, falling back to the
// command the pane was created with when no running agent can be read.
//
// The stamp says which button raised the tab, and a tab can be raised by one
// agent for another: claude-relay since 15.11.2026 starts its successor from a
// script file (`exec bash …/claude-relay/<id>.sh`), so the start command says
// nothing and the session keeps whatever stamp the tab had — a GLM successor
// drawn as ⭐ under a bare `custom`, a Gemini one as ❄️ in a Claude tab (ser8,
// 2026-11-18). The wrapper that runs is the answer to "which agent, which
// account"; who started it is not. It also follows an agent replaced in the
// same pane: tmux keeps the original start command, which otherwise holds a tab
// switched from GLM to DeepSeek at ☀️.
//
// Where nothing on the outside says (a project's own launcher behind agent-run,
// exante's xnt-seed), the stamp stands: a guess would be a wrong mark that looks
// exactly like a right one.
func LiveKind(buttons []Custom, procs Procs, kind, start string, pid int) string {
	if pid > 0 && procs != nil {
		if live := liveStart(procs, pid); live != "" {
			return MatchStartKind(buttons, kind, live)
		}
	}
	return MatchStartKind(buttons, kind, start)
}

// ModelAwareKind reports whether the button is one whose agent can be switched
// between GLM and DeepSeek inside the same Claude Code process. Only those tabs
// need a capture of the footer; the process and the start command cannot see
// what /model changed.
func ModelAwareKind(buttons []Custom, kind string) bool {
	id := CustomID(kind)
	if id == "" {
		return false
	}
	for _, b := range buttons {
		if b.ID != id {
			continue
		}
		agent := buttonAgent(b)
		return agent == "claude-glm" || agent == "claude-ds"
	}
	return false
}

// MatchModelKind reads the model in Claude Code's status line after /model.
// The line's shape (`$ | <model>`) keeps mentions of a model in the transcript
// from relabelling the tab. An unfamiliar or missing model leaves kind alone.
func MatchModelKind(buttons []Custom, kind, screen string) string {
	agent := modelAgent(screen)
	if agent == "" {
		return kind
	}
	start := agent + "-safe"
	id := CustomID(kind)
	for _, b := range buttons {
		if b.ID != id {
			continue
		}
		_, resume, yolo := startAgent(b.Cmd)
		if resume {
			start += " -c"
		}
		if yolo {
			start += " --dangerously-skip-permissions"
		}
		break
	}
	return MatchStartKind(buttons, kind, start)
}

func modelAgent(screen string) string {
	lines := strings.Split(screen, "\n")
	for i, seen := len(lines)-1, 0; i >= 0 && seen < 12; i-- {
		line := strings.TrimSpace(strings.TrimSuffix(lines[i], "\r"))
		if line == "" {
			continue
		}
		seen++
		at := strings.LastIndex(line, "$ | ")
		if at < 0 {
			continue
		}
		fields := strings.Fields(line[at+4:])
		if len(fields) == 0 {
			continue
		}
		model := strings.ToLower(fields[0])
		// Model slugs are the fact itself, not a TUI verb; these two were measured
		// on the owner's panes with Claude Code 2.1.332 (2026-12-06).
		switch {
		case model == "deepseek" || strings.HasPrefix(model, "deepseek-"):
			return "claude-ds"
		case model == "glm" || strings.HasPrefix(model, "glm-"):
			return "claude-glm"
		}
		return ""
	}
	return ""
}

// Pane is one pane of a session as SessionKind reads it: what it was started
// with and the pid tmux started it as.
type Pane struct {
	Start string
	PID   int
}

// SessionKind is LiveKind over every pane of a session, the active one first.
//
// list-sessions reports the active pane only, and an agent opens windows of its
// own: con-clean on s8, 2026-12-01, had claude-glm-safe in window 0 and a zsh
// running a bench script in window 1, the active one — read off that zsh the
// session was a bare `custom` and its tab carried no mark at all. The tab is the
// session, and what runs in it is the agent wherever its window stands. The
// active pane still decides when an agent runs there.
func SessionKind(buttons []Custom, procs Procs, kind string, panes []Pane) string {
	if len(panes) == 0 {
		return kind
	}
	for _, p := range panes {
		if s := paneAgentStart(procs, p); s != "" {
			return MatchStartKind(buttons, kind, s)
		}
	}
	return LiveKind(buttons, procs, kind, panes[0].Start, panes[0].PID)
}

// AgentPane is the index of the pane a session's state is read from: the first
// one, active first, in which an agent can be seen, or 0 when none can.
//
// The same reading SessionKind makes for the mark, made for the colour. con-dev
// on s8, 2026-12-04: the agent mid-turn in window 0, a zsh in window 1, the
// active one. The watcher captured the active pane, found no counter there, and
// the tab of a working session was painted finished, then idle.
func AgentPane(procs Procs, panes []Pane) int {
	for i, p := range panes {
		if paneAgentStart(procs, p) != "" {
			return i
		}
	}
	return 0
}

// paneAgentStart is the command an agent is read from in a pane — what runs in
// it now, or the one it was created with when that names an agent — or "" when
// no agent can be seen in it.
func paneAgentStart(procs Procs, p Pane) string {
	if p.PID > 0 && procs != nil {
		live := liveStart(procs, p.PID)
		if a, _, _ := startAgent(live); a != "" {
			return live
		}
	}
	if a, _, _ := startAgent(p.Start); a != "" {
		return p.Start
	}
	return ""
}

// RelayDir returns the directory of the handoff file named on a relay
// successor's command line, or "" when the pane was not raised by claude-relay
// or its handoff sits in the shared corpus archive rather than a project tree.
//
// When a successor was started in $HOME because its predecessor's worktree had
// been removed, its own successor inherits $HOME as both pane_current_path and
// pane_start_path (`con-split@s8`, 2026-11-30). The handoff argument on the
// agent's command line still points at the project's worktree.
func RelayDir(procs Procs, pid int) string {
	if pid <= 0 || procs == nil {
		return ""
	}
	_, args := liveAgent(procs, pid)
	for _, a := range args {
		_, rest, ok := strings.Cut(a, "\n1. Прочитай хендоф целиком: ")
		if !ok {
			continue
		}
		line, _, _ := strings.Cut(rest, "\n")
		path := strings.TrimSpace(line)
		if !filepath.IsAbs(path) || strings.Contains(filepath.ToSlash(path), "/corpus/handoffs/") {
			return ""
		}
		return filepath.Dir(path)
	}
	return ""
}

// Interpreters the walk looks through: a shell running a script, env setting a
// variable, node running an agent written in JavaScript.
var interpreters = map[string]bool{
	"sh": true, "bash": true, "zsh": true, "dash": true, "env": true, "node": true,
}

// liveStart walks the pane's process tree down through shells and returns the
// agent's command line in the form startAgent reads, or "" when the walk meets
// a program that is not an agent (the agent itself behind a wrapper it has
// already been read from, or a launcher nobody can see into).
func liveStart(procs Procs, root int) string {
	prog, args := liveAgent(procs, root)
	if prog == "" {
		return ""
	}
	return words(prog, args)
}

func liveAgent(procs Procs, root int) (string, []string) {
	queue := []int{root}
	for seen := 0; len(queue) > 0 && seen < 32; seen++ {
		pid := queue[0]
		queue = queue[1:]
		prog, args, descend := readProc(procs, pid)
		if prog != "" {
			return prog, args
		}
		if descend {
			queue = append(queue, procs.Children(pid)...)
		}
	}
	return "", nil
}

// readProc reads one process: the agent program and arguments when it is an
// agent or the wrapper of one, and whether its children are worth reading.
// Only shells are looked through, so an agent's own tools (a `gemini-safe -p`
// for a second opinion under a Claude session) never decide its tab.
func readProc(procs Procs, pid int) (string, []string, bool) {
	argv := procs.Argv(pid)
	if len(argv) == 0 {
		return "", nil, false
	}
	i, base := 0, ""
	for i < len(argv) && interpreters[filepath.Base(argv[i])] {
		base = filepath.Base(argv[i])
		i++
		for i < len(argv) {
			a := argv[i]
			if a == "-c" && base != "env" && base != "node" {
				// A shell running a line: the pane's own `bash -c <start>`. The
				// line has been read as the start command already; its children
				// are what it started.
				return "", nil, true
			}
			if a == "-u" && base == "env" {
				i += 2
				continue
			}
			if strings.HasPrefix(a, "-") || (base == "env" && strings.Contains(a, "=")) {
				i++
				continue
			}
			break
		}
	}
	if i >= len(argv) {
		return "", nil, false
	}
	prog, args := argv[i], argv[i+1:]
	if filepath.Base(prog) == "agent-run" {
		// The launcher of every agent: what it runs is its AGENT_COMMAND, and
		// none at all is plain Claude. A command that is not an agent (a
		// project's own launcher) ends the walk with no answer.
		ac := procs.Env(pid, "AGENT_COMMAND")
		if ac == "" {
			return prog, args, false
		}
		if normAgent(ac) != "" {
			return ac, args, false
		}
		return "", nil, false
	}
	if normAgent(prog) != "" {
		return prog, args, false
	}
	// A shell script that is not an agent (claude-relay's own) is looked
	// through; a program, node's included, is the end of the branch.
	return "", nil, i > 0 && base != "node" && base != "env"
}

// words joins argv into the space-separated form startAgent reads. A word it
// could split (a prompt with spaces or a semicolon) becomes a placeholder: only
// the flags in front of it are read anyway.
func words(prog string, args []string) string {
	out := []string{prog}
	for _, a := range args {
		if a == "" || strings.ContainsAny(a, " \t\n;\"'") {
			a = "_"
		}
		out = append(out, a)
	}
	return strings.Join(out, " ")
}
