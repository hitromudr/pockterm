package session

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// The projects root is the directory the session Makefile lives in — the same
// POCKTERM_SESSION_DIR that already decides where a preset runs. One directory
// with two meanings would be a second setting to keep in step, and the answer
// would be the same value in every deployment this was written for.

// dirNameOK is what may be asked for as a folder: one path segment, no
// separator, no leading dot. It is a gate rather than advice — the value ends
// up on a command line as make's DIR=, and ".." two segments deep would be a
// session started anywhere on the box.
var dirNameOK = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// ShortDir is a pane's directory as a phone can read it.
//
// The path itself is no use in a drawer row: /home/dms/work/self spends most of
// its length saying what every session on this host has in common. Under the
// projects root it becomes the folder's own name — the same word the folder list
// and the session name use — and the root itself becomes its basename, so a
// session sitting in ~/work reads as "work" rather than as nothing. Anything
// outside the root keeps enough to be recognised, with the home directory as "~".
//
// It exists because the name answers a different question. A session is named
// after the folder it was *opened* in, and the pane moves: one named after ~/work
// spent an afternoon in ~/work/self, and nothing on the phone said so.
//
// Empty in, empty out: a tmux too old for the format says nothing, and this
// invents nothing.
func ShortDir(root, home, dir string) string {
	dir = strings.TrimSpace(dir)
	if dir == "" {
		return ""
	}
	dir = strings.TrimRight(filepath.Clean(dir), "/")
	if dir == "" || dir == "." {
		return ""
	}
	if root != "" {
		root = strings.TrimRight(filepath.Clean(root), "/")
		if dir == root {
			return filepath.Base(root)
		}
		if rel := strings.TrimPrefix(dir, root+"/"); rel != dir {
			return rel
		}
	}
	if home != "" {
		home = strings.TrimRight(filepath.Clean(home), "/")
		if dir == home {
			return "~"
		}
		if rel := strings.TrimPrefix(dir, home+"/"); rel != dir {
			return "~/" + rel
		}
	}
	return dir
}

// WorktreeProject returns the shortened directory of the main repository when
// dir is inside a linked git worktree (such as ~/work/yarr-any-order or
// ~/work/ana-wt/belt, whose .git file points to ~/work/yarr/.git/worktrees/…
// or ~/work/anabasis/.git/worktrees/…), or "" when dir is not a worktree or
// already shortens to the same project.
//
// Dir itself stays the worktree's own path so the drawer's row still says
// which checkout the pane is in; this is only what folds it into the
// repository's group when the folder name cannot say so (`yarr-any-order` has
// no `-wt`, and `ana-wt` is not `anabasis`).
func WorktreeProject(root, home, dir string) string {
	main := worktreeMain(root, home, dir)
	if main == "" {
		main = siblingsMain(root, home, dir)
	}
	if main == "" {
		return ""
	}
	proj := ShortDir(root, home, main)
	if proj == "" || proj == ShortDir(root, home, dir) {
		return ""
	}
	return proj
}

// PaneProject is the Project a session is sent with: WorktreeProject of the
// pane's current directory, or — when that directory is in no project — of the
// first fallback directory (where the pane was started, where its relay
// handoff lives, or the project folder in root matching the session's name
// prefix) that is in one. "In a project" is strictly below the root: the root
// itself is where projects live, not one of them (`qa` in ~/work went to a
// group `work` beside `qa-2` in ~/work/qa, RPi5, 2026-12-05).
//
// tmux reads the cwd of the pane's foreground process group leader, which is
// the shell or the launcher script, not the agent under it. A relay successor
// was started with `-c "<root>/contellect-wt/219 (deleted)"` — the path read
// off /proc of its predecessor, whose worktree had been landed — and tmux,
// finding no such folder, started the pane in $HOME. Its own successor then
// inherited $HOME as both its current and its start directory, while the agent
// went on working in contellect-wt/252 from the handoff on its command line
// (`con-split@s8`, 2026-11-30). And a task tab started in a scratch tree
// outside root (`anabasis-t-newtask@s8` in /tmp/devtree, 2026-11-30) still
// names its project in its prefix.
func PaneProject(root, home, dir string, fallbacks ...string) string {
	if root == "" || inProject(root, dir) {
		return WorktreeProject(root, home, dir)
	}
	if p := WorktreeProject(root, home, dir); p != "" {
		return p
	}
	for _, fb := range fallbacks {
		fb = strings.TrimSuffix(strings.TrimSpace(fb), " (deleted)")
		if !inProject(root, fb) {
			continue
		}
		if p := WorktreeProject(root, home, fb); p != "" {
			return p
		}
		return ShortDir(root, home, fb)
	}
	return ""
}

// NameDir returns the project directory in root that the session's name
// starts with (<root>/<proj> for a session named <proj> or <proj>-…), or ""
// when no folder in root matches.
//
// Only a fallback for PaneProject when the pane's current directory, start
// directory and relay handoff are all outside the projects root: a pane
// standing inside any project under root answers by its directory alone.
func NameDir(root, name string) string {
	root = strings.TrimSpace(root)
	name = strings.TrimSpace(name)
	if root == "" || name == "" {
		return ""
	}
	root = filepath.Clean(root)
	for s := name; s != ""; {
		if dirNameOK.MatchString(s) && !strings.HasSuffix(s, "-wt") {
			dir := filepath.Join(root, s)
			if st, err := os.Stat(dir); err == nil && st.IsDir() {
				return dir
			}
		}
		i := strings.LastIndexByte(s, '-')
		if i <= 0 {
			break
		}
		s = s[:i]
	}
	return ""
}

// inProject tells whether dir is inside the projects root — strictly: the
// root itself holds the projects and is none of them.
func inProject(root, dir string) bool {
	dir = strings.TrimSpace(dir)
	if root == "" || dir == "" || !filepath.IsAbs(dir) {
		return false
	}
	root = filepath.Clean(root)
	dir = filepath.Clean(dir)
	return strings.HasPrefix(dir, root+string(filepath.Separator))
}

func worktreeMain(root, home, dir string) string {
	dir = strings.TrimSpace(dir)
	if dir == "" {
		return ""
	}
	cur := strings.TrimRight(filepath.Clean(dir), "/")
	cleanRoot := strings.TrimRight(filepath.Clean(root), "/")
	cleanHome := strings.TrimRight(filepath.Clean(home), "/")
	for depth := 0; depth < 16 && cur != "" && cur != "/" && cur != "."; depth++ {
		if (root != "" && cur == cleanRoot) || (home != "" && cur == cleanHome) {
			return ""
		}
		dotGit := filepath.Join(cur, ".git")
		st, err := os.Lstat(dotGit)
		if err == nil {
			if !st.Mode().IsRegular() {
				return ""
			}
			raw, err := os.ReadFile(dotGit)
			if err != nil {
				return ""
			}
			line, _, _ := strings.Cut(string(raw), "\n")
			rest, ok := strings.CutPrefix(strings.TrimSpace(line), "gitdir:")
			if !ok {
				return ""
			}
			gd := strings.TrimSpace(rest)
			if gd == "" {
				return ""
			}
			if !filepath.IsAbs(gd) {
				gd = filepath.Join(cur, gd)
			}
			gd = filepath.Clean(gd)
			wt := filepath.Dir(gd)
			common := filepath.Dir(wt)
			if filepath.Base(wt) == "worktrees" && filepath.Base(common) == ".git" {
				// The repository itself must still exist: a removed worktree
				// record leaves a live repository, but a .git file whose
				// repository is gone names no live worktree.
				if st, err := os.Stat(common); err != nil || !st.IsDir() {
					return ""
				}
				return filepath.Dir(common)
			}
			return ""
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return ""
		}
		cur = parent
	}
	return ""
}

// siblingsMain answers for a pane left in a worktree that is gone: a land
// removes the worktree under an agent still sitting in it, and the folder is
// left empty or recreated without its .git file. Its tab then stood outside
// the project's group (`ana-wt/gate-window-reaches-tab-node` on a6,
// 2026-11-30). Only inside a `<x>-wt` folder at the top of root, which holds
// one repository's worktrees by convention, and only when every sibling that
// is still a worktree names the same repository — otherwise "". A sibling
// whose .git points to a repository that no longer exists is not counted.
func siblingsMain(root, home, dir string) string {
	if root == "" {
		return ""
	}
	cleanRoot := filepath.Clean(root)
	rel, err := filepath.Rel(cleanRoot, filepath.Clean(strings.TrimSpace(dir)))
	if err != nil || rel == "." || strings.HasPrefix(rel, "..") {
		return ""
	}
	parts := strings.Split(rel, string(filepath.Separator))
	if len(parts) < 2 || !strings.HasSuffix(parts[0], "-wt") {
		return ""
	}
	// A folder that still carries a .git entry (even one pointing at a
	// repository that is gone) is not a worktree removed without its .git.
	if _, err := os.Lstat(filepath.Join(cleanRoot, parts[0], parts[1], ".git")); err == nil {
		return ""
	}
	box := filepath.Join(cleanRoot, parts[0])
	entries, err := os.ReadDir(box)
	if err != nil {
		return ""
	}
	found := ""
	for _, e := range entries {
		if !e.IsDir() || e.Name() == parts[1] {
			continue
		}
		m := worktreeMain(root, home, filepath.Join(box, e.Name()))
		if m == "" {
			continue
		}
		if found != "" && found != m {
			return ""
		}
		found = m
	}
	return found
}

// Folders lists the directories a session can be started in: the immediate
// children of root, by name, sorted.
//
// One level deep on purpose. The phone shows this as a list to tap, and a tree
// is a different control; nested projects are reached by renaming a session or
// by cd, which is what a terminal is for.
//
// Hidden directories are left out — `.git`, `.venv`, `.claude` are not projects,
// and a list where the useful entries are outnumbered is not a list anyone taps
// twice.
func Folders(root string) ([]string, error) {
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil, fmt.Errorf("cannot read the projects root: %w", err)
	}
	var out []string
	for _, e := range entries {
		name := e.Name()
		if strings.HasPrefix(name, ".") || !dirNameOK.MatchString(name) {
			continue
		}
		// A symlinked project counts: the owner put it there, and IsDir on the
		// entry says nothing about what it points at.
		if e.IsDir() {
			out = append(out, name)
			continue
		}
		if e.Type()&os.ModeSymlink != 0 {
			if st, err := os.Stat(filepath.Join(root, name)); err == nil && st.IsDir() {
				out = append(out, name)
			}
		}
	}
	sort.Strings(out)
	return out, nil
}

// ResolveDir turns a folder asked for by the page into an absolute path under
// root. An empty name, or ".", is the root itself — starting a session there is
// what the plain + did before folders existed, and it stays reachable.
//
// What it refuses is anything that is not one plain name: a separator, "..", a
// leading dot, an absolute path. The page only ever sends a name it got from
// Folders, so a refusal means either a stale list or something that did not come
// from the page at all.
func ResolveDir(root, name string) (string, error) {
	if name == "" || name == "." {
		return root, nil
	}
	if !dirNameOK.MatchString(name) {
		return "", fmt.Errorf("a folder is one plain name under the projects root, not %q", name)
	}
	path := filepath.Join(root, name)
	st, err := os.Stat(path)
	if err != nil {
		return "", fmt.Errorf("no folder %q in the projects root", name)
	}
	if !st.IsDir() {
		return "", fmt.Errorf("%q is not a folder", name)
	}
	return path, nil
}

// nameUnsafe is every character tmux or this page would rather not see in a
// session name: tmux addresses windows and panes with ":" and ".", and the rest
// is limited to what stays readable in a tab on a phone.
var nameUnsafe = regexp.MustCompile(`[^A-Za-z0-9_-]+`)

// Prefix is the session name a folder asks for, before the Makefile makes it
// unique. The folder is the identity worth reading in a tab — claude-1,
// claude-2, claude-3 says which command started them and nothing about where.
//
// Root gets the root's own basename, so the plain case reads as a folder too
// rather than as a special case.
func Prefix(root, name string) string {
	if name == "" || name == "." {
		name = filepath.Base(filepath.Clean(root))
	}
	name = nameUnsafe.ReplaceAllString(name, "-")
	name = strings.Trim(name, "-_")
	if len(name) > 24 {
		name = strings.Trim(name[:24], "-_")
	}
	// Nothing readable survived (a folder named "..." or in a script the page
	// never sends). The Makefile's own default is a better answer than a
	// session called "-".
	if name == "" {
		return ""
	}
	return name
}
