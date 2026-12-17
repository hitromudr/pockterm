// Package server bridges a WebSocket client and a PTY attached to a
// user-chosen tmux session. It never creates sessions of its own.
package server

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"

	"github.com/hitromudr/pockterm/internal/proto"
	"github.com/hitromudr/pockterm/internal/push"
	"github.com/hitromudr/pockterm/internal/session"
	"github.com/hitromudr/pockterm/internal/term"
	"github.com/hitromudr/pockterm/internal/tmuxcmd"
)

// Presence is how the server tells the notifier which sessions matter and
// who is looking at them. nil disables notifications.
type Presence interface {
	// Watch puts a session under observation for good — a notification is
	// worth having precisely when nobody is attached any more.
	Watch(session string)
	Join(session string, id int64)
	SetVisible(session string, id int64, visible bool)
	Leave(session string, id int64)
	// Counts answers /api/presence: attached clients, and how many of them
	// have the page on screen.
	Counts() (clients, visible int)
	// Activity says what a session is doing — "working", "done", or "" when
	// there is nothing to claim. It travels with the session list so a tab can
	// be coloured by it.
	Activity(session string) string
	// Background says what the agent still has running while it is quiet, so a
	// tab can carry a badge as well as a colour.
	Background(session string) (shells, monitors, agents, workflows int)
}

type Options struct {
	Token        string                                 // "" disables token auth (loopback-only deployments)
	ListSessions func() ([]tmuxcmd.Session, error)      // current tmux sessions
	Attach       func(id int64, target string) []string // argv attaching a client to target
	// PaneState reports what tmux says about the client's pane: the mode it is
	// in, how far back it is scrolled, how many lines of history there are to
	// scroll through, and whether the program in the pane has taken the wheel or
	// the alternate screen. The history size is what a scrollbar is drawn from — a
	// position with no total says nothing about where in the output it is — and
	// tmux answers it out of a mode as well, which is what lets the bar be on
	// screen before the first scroll. The last two facts are what say whether any
	// of the others can be reached at all (see tmuxcmd.PaneMode). nil disables the
	// poll.
	PaneState func(id int64) (tmuxcmd.PaneState, error)
	// LeaveMode takes the client's pane out of copy-mode. The page asks for it
	// when something is typed into a pane tmux is holding in a mode, where every
	// keystroke is discarded and nothing on screen says so; nil makes the request
	// a no-op.
	LeaveMode func(id int64) error
	// ScrollTo puts the client's pane at a given number of lines back from the
	// live end. The page asks for it when the scrollbar is dragged: a drag
	// crosses the whole history at once, and asking for that in wheel notches is
	// hundreds of key bindings for tmux to run one at a time. An absolute
	// position rather than a delta, because the page's picture of where the pane
	// is can be a poll old and a delta applied to the wrong place lands
	// somewhere nobody asked for. nil makes the request a no-op.
	ScrollTo func(id int64, back int) error
	// Capture reads the client pane's history together with its screen. It is
	// what selection mode freezes, and it has to come from here because the page
	// has none of its own: tmux repaints the pane instead of letting lines scroll
	// off it, so the browser's terminal sits at the top of an empty buffer however
	// much output has gone past. nil leaves the copy window holding the screen it
	// was opened on, which is what it held before.
	Capture  func(id int64, lines int) (string, error)
	Presence Presence // notification bookkeeping; nil disables it
	Notices  *Notices // route notifications to attached pages; nil disables it
	// NotifyMode reports what the owner wants delivered ("off", "pwa",
	// "pwa+tg") and whether Telegram is configured at all; nil leaves
	// /api/notify absent and says nothing in the config frame.
	NotifyMode func() (mode string, telegram bool)
	// SetNotifyMode stores a new mode. Refusing an unknown one is its job, not
	// the handler's — the vocabulary belongs to whoever owns the state.
	SetNotifyMode func(mode string) error
	// NotifyWait reports when a turn's end is announced ("turn", "all"), and
	// SetNotifyWait stores a new one; nil leaves the page without the switch.
	NotifyWait    func() string
	SetNotifyWait func(wait string) error
	PageVersion   string // version of the page this binary serves; "" says nothing
	// DirectURL is the nearer door to this server, sent to the page in the
	// config frame; "" sends nothing. TrustedOrigins are the pages, served
	// through another door, whose sockets this one takes besides its own.
	DirectURL      string
	TrustedOrigins []string
	// HostName is what this host is called beside its sessions, and Peers the
	// hosts — possibly this one among them — whose sessions the page lists
	// beside its own (/api/peers). No peers is one host, as before. The page
	// asks each of them itself; this server never forwards a request to one.
	HostName string
	Peers    []Peer
	// Tickets let a socket through the nearer door (see DoorHandler); every
	// socket's config frame carries a new one. nil hands out none, and the page
	// then never tries the door.
	Tickets    *Tickets
	WheelLines func() int   // lines tmux scrolls per wheel notch; nil leaves the page on its default
	StatusRows func() int   // rows tmux's status line takes at the bottom; nil says nothing
	Static     http.Handler // the embedded PWA
	// SaveUpload stores what the browser sent under the name it gave (which
	// may be empty) and returns the path it landed in; nil disables
	// /api/upload.
	SaveUpload func(r io.Reader, name string) (string, error)
	LogClient  func(string) // record a line the browser sent; nil disables /api/log
	// StartSession creates a session from a fixed preset, in one of the folders
	// under the projects root ("" or "." meaning the root itself); nil disables
	// /api/sessions/new.
	StartSession func(preset, dir string) error
	// Folders lists the projects root's own name and the folders under it a
	// session can be started in; nil leaves /api/dirs absent.
	Folders     func() (root string, dirs []string, err error)
	RenameSess  func(from, to string) error // rename a session; nil disables /api/sessions/rename
	KillSession func(name string) error     // close a session; nil disables /api/sessions/kill
	// OrderSessions writes the order the owner dragged the tabs into; nil leaves
	// /api/sessions/order absent. The whole strip travels, not a move: the page
	// holds the row it just drew, and two phones dragging at once then end with
	// whichever saved last rather than with a list nobody arranged.
	//
	// It answers with the names it could not stamp. Those are the row the page
	// drew and the server will not serve, so they are told rather than swallowed:
	// a save reported as done while a tab keeps its old place is a drag that has
	// to be made again, blind. See serveOrder.
	OrderSessions func(names []string) (skipped []string, err error)
	// Buttons and SetButtons are the session buttons under "+": the four the
	// page starts with and whatever the owner added beside them. nil leaves
	// /api/presets absent, which is a host where the four cannot be edited.
	//
	// The list is read and written whole: the page holds it while it is being
	// edited, and a partial save would leave the two disagreeing about what
	// exists. Validation belongs to the store, not here — SetButtons answers
	// with the list as it now stands, or with the reason it refused.
	//
	// ResetButtons puts the defaults back. It is the store's job and not a list
	// the page could send, because the defaults are the host's: a page old
	// enough to hold different ones would quietly install them.
	Buttons      func() []session.Custom
	SetButtons   func([]session.Custom) ([]session.Custom, error)
	ResetButtons func() ([]session.Custom, error)

	// Web Push. PushKey is the VAPID public key a browser needs before it can
	// subscribe at all; Subscribe and Unsubscribe are how a device joins and
	// leaves; PushDevices reports how many are subscribed and whether this one
	// is among them.
	//
	// nil leaves /api/push absent, and a page that gets a 404 there keeps
	// drawing notices from the socket frame — which is all this ever had, and
	// which reaches nothing once Android suspends the page. The two are
	// deliberately exclusive on the page's side: whichever can deliver owns the
	// drawing, or one finish arrives twice.
	PushKey     func() string
	Subscribe   func(sub push.Subscription) error
	Unsubscribe func(endpoint string) error
	PushDevices func(endpoint string) (here bool, total int)
	// PushTest sends a probe to every subscribed device after the given delay.
	//
	// The delay is the whole point: the failure this channel exists for happens
	// while the app is *not* on screen, and a probe that arrives while the owner
	// is looking at the settings panel proves nothing about it. Ten seconds is
	// enough to press the button and put the phone down.
	PushTest func(delay time.Duration) error

	// Uplink names the host's way out to the world and the address the world
	// sees it from, either "" while unknown; a way of "" is no default route at
	// all. nil leaves /api/uplink absent, and the page draws nothing.
	Uplink func() (way, address string)
}

// modePoll is how often a client's pane is checked for tmux copy-mode. The
// UI hides its prompt buttons while the pane shows scrollback, so the state
// has to follow a swipe closely without hammering tmux.
const modePoll = 400 * time.Millisecond

// How often the socket is pinged, and how long the far end may be silent — see
// serveWS for why this side does the asking.
//
// pingEvery is under every idle timeout worth naming: a minute is the
// aggressive floor for a consumer gateway, and the proxy in front of this one
// is set to an hour (`proxy_read_timeout` in the pockterm_vhost role). pongWait
// is three pings, so one answer lost on the way is not a dropped socket, and
// the picture of who is attached is at most that stale.
//
// Vars rather than consts because the tests shrink them: a test that waits a
// real minute for a real timeout is a test nobody runs.
var (
	pingEvery = 20 * time.Second
	pongWait  = 60 * time.Second
	// A ping the kernel will not take inside this is a socket whose buffers are
	// full, which is a socket nobody is reading.
	pingWrite = 10 * time.Second
)

// keepAlive pings the far end until the socket is let go.
//
// The write is deliberately not serialized with the others: WriteControl is the
// one method gorilla documents as safe beside any other, and taking the write
// mutex here would put the ping behind a PTY write blocked on a socket nobody
// is reading — the very socket this exists to find.
func keepAlive(conn *websocket.Conn, done <-chan struct{}) {
	ticker := time.NewTicker(pingEvery)
	defer ticker.Stop()
	for {
		select {
		case <-done:
			return
		case <-ticker.C:
			if err := conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(pingWrite)); err != nil {
				// Closed here so the read loop stops waiting on a socket that
				// cannot even be written to; it is the one that reports the end.
				conn.Close()
				return
			}
		}
	}
}

// Peer is one host of the list /api/peers answers with: where the page reaches
// its API and socket, and its nearer door if it has one.
type Peer struct {
	Name   string `json:"name"`
	URL    string `json:"url"`
	Direct string `json:"direct,omitempty"`
}

func Handler(o Options) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/peers", func(w http.ResponseWriter, r *http.Request) { servePeers(o, w, r) })
	mux.HandleFunc("/api/version", func(w http.ResponseWriter, r *http.Request) { serveVersion(o, w, r) })
	mux.Handle("/", o.Static)
	mux.HandleFunc("/api/sessions", func(w http.ResponseWriter, r *http.Request) { serveSessions(o, w, r) })
	mux.HandleFunc("/api/upload", func(w http.ResponseWriter, r *http.Request) { serveUpload(o, w, r) })
	mux.HandleFunc("/api/log", func(w http.ResponseWriter, r *http.Request) { serveLog(o, w, r) })
	mux.HandleFunc("/api/presence", func(w http.ResponseWriter, r *http.Request) { servePresence(o, w, r) })
	mux.HandleFunc("/api/notify", func(w http.ResponseWriter, r *http.Request) { serveNotifyMode(o, w, r) })
	mux.HandleFunc("/api/push", func(w http.ResponseWriter, r *http.Request) { servePush(o, w, r) })
	mux.HandleFunc("/api/push/off", func(w http.ResponseWriter, r *http.Request) { servePushOff(o, w, r) })
	mux.HandleFunc("/api/push/test", func(w http.ResponseWriter, r *http.Request) { servePushTest(o, w, r) })
	mux.HandleFunc("/api/dirs", func(w http.ResponseWriter, r *http.Request) { serveDirs(o, w, r) })
	mux.HandleFunc("/api/presets", func(w http.ResponseWriter, r *http.Request) { servePresets(o, w, r) })
	mux.HandleFunc("/api/sessions/new", func(w http.ResponseWriter, r *http.Request) { serveNewSession(o, w, r) })
	mux.HandleFunc("/api/sessions/rename", func(w http.ResponseWriter, r *http.Request) { serveRename(o, w, r) })
	mux.HandleFunc("/api/sessions/kill", func(w http.ResponseWriter, r *http.Request) { serveKill(o, w, r) })
	mux.HandleFunc("/api/sessions/order", func(w http.ResponseWriter, r *http.Request) { serveOrder(o, w, r) })
	mux.HandleFunc("/api/uplink", func(w http.ResponseWriter, r *http.Request) { serveUplink(o, w, r) })
	mux.HandleFunc("/ws", func(w http.ResponseWriter, r *http.Request) { serveWS(o, w, r) })
	return crossOrigin(o.TrustedOrigins, mux)
}

// crossOrigin lets the pages this server trusts call its API from another
// origin, and refuses every other foreign page anything that changes state.
//
// A page lists the sessions of every host it is told about (/api/peers) and
// asks each host itself, so a page served by one pockterm calls another one's
// /api/sessions — a request from a foreign origin, which the browser lets the
// page read only if the answer names that origin. The pages named are exactly
// the ones whose sockets this server already takes (POCKTERM_TRUSTED_ORIGINS):
// one list for both, because a page trusted with the terminal and not with the
// list of sessions — or the other way round — is a door half open.
//
// With credentials, because what lets the request in is the client certificate
// the proxy asks for, and a browser presents one to a foreign origin only for a
// credentialed request. Which is also why the page keeps its cross-origin calls
// to simple requests (GET, or POST of text/plain): a preflight goes without
// credentials, and the proxy in front refuses a request without a certificate
// before this code could answer it. The OPTIONS answer below is for a proxy
// that does let it through.
//
// The other half is new and it is a tightening. A client certificate is
// presented by the browser on its own, like a cookie, so a foreign page could
// always have posted a plain-text body here — to close a session, say — and the
// handlers, which decode JSON whatever the content type, would have taken it.
// A POST whose Origin is neither this host nor a trusted page is refused now. A
// GET is served as before: the browser keeps its answer from a foreign page.
func crossOrigin(trusted []string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin == "" || !strings.HasPrefix(r.URL.Path, "/api/") || sameHost(origin, r.Host) {
			next.ServeHTTP(w, r)
			return
		}
		if isTrusted(origin, trusted) {
			h := w.Header()
			h.Set("Access-Control-Allow-Origin", origin)
			h.Set("Access-Control-Allow-Credentials", "true")
			h.Add("Vary", "Origin")
			if r.Method == http.MethodOptions {
				h.Set("Access-Control-Allow-Methods", "GET, POST")
				h.Set("Access-Control-Allow-Headers", "Content-Type")
				h.Set("Access-Control-Max-Age", "600")
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
			return
		}
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			next.ServeHTTP(w, r)
			return
		}
		log.Printf("api refused: %s %s from origin %q, which is neither this host (%q) nor a trusted one",
			r.Method, r.URL.Path, origin, r.Host)
		http.Error(w, "Forbidden", http.StatusForbidden)
	})
}

// servePeers answers which hosts the page lists sessions from, and which of
// them is this one. This host is always among them: with no POCKTERM_PEERS it
// is the only one, which the page reads as the one-host page it always was;
// with a list that does not name it, it is put first.
//
// This host's own entry carries its nearer door when the list gave none — it
// is the same door the config frame names, and the page then has one answer
// for it whichever it read first.
func servePeers(o Options, w http.ResponseWriter, r *http.Request) {
	if !authOK(o, r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "get only", http.StatusMethodNotAllowed)
		return
	}
	hosts := make([]Peer, 0, len(o.Peers)+1)
	listed := false
	for _, p := range o.Peers {
		if p.Name == o.HostName {
			listed = true
			if p.Direct == "" {
				p.Direct = o.DirectURL
			}
		}
		hosts = append(hosts, p)
	}
	if !listed {
		hosts = append([]Peer{{Name: o.HostName, Direct: o.DirectURL}}, hosts...)
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(struct {
		Self  string `json:"self"`
		Hosts []Peer `json:"hosts"`
	}{o.HostName, hosts})
}

// serveVersion names the page this binary serves. The config frame already
// carries it, but only down the socket of the host the page is attached to:
// when that host is another one (a peer's session in hand), the page's own
// origin is never named — and its assets are what a reload takes. This is how
// a page over there still hears that its own server is a new version.
func serveVersion(o Options, w http.ResponseWriter, r *http.Request) {
	if !authOK(o, r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "get only", http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(struct {
		Version string `json:"version"`
	}{o.PageVersion})
}

// DoorHandler is the nearer door's own listener: the terminal socket and
// nothing else, and only for a page showing a ticket it was handed on a socket
// already let in (see Tickets). The proxy in front of it asks for no client
// certificate — that is what this is for — so nothing else of the server may be
// reachable through it.
func DoorHandler(o Options) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/ws", func(w http.ResponseWriter, r *http.Request) {
		if o.Tickets == nil || !o.Tickets.Take(r.URL.Query().Get("ticket")) {
			// The ticket is not repeated here: spent or not, it is the one thing
			// on the line that must not be a way in.
			log.Printf("door: socket refused, no live ticket (origin %q)", r.Header.Get("Origin"))
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		serveWS(o, w, r)
	})
	mux.HandleFunc("/", http.NotFound)
	return mux
}

// originOK compares the page's origin with the host it asked on, and the
// comparison includes the port — `https://host:8443` is not `host`. Non-browser
// clients send no Origin header, and they are not what this check is for.
//
// That strictness is right and it is also a trap for whoever puts this behind a
// proxy on a non-standard port. nginx's `$host` drops the port, so a page served
// on :8443 sent an Origin with the port and a Host without it: every socket
// refused with 403 while the page itself loaded perfectly. On a phone that is a
// terminal stuck on "reconnecting…" with the right sessions listed above it —
// which is how it was reported on 2026-08-10. The fix belongs on the proxy
// (`proxy_set_header Host $http_host`), so what is fixed here is the silence:
// see serveWS for the line the journal now carries.
//
// trusted is the one way past it: pages served through another door to this
// same server, named one by one (POCKTERM_TRUSTED_ORIGINS). The direct door at
// home takes the socket of a page opened through the public one, and the page
// has to stay where it was opened — so its origin is listed, rather than the
// check loosened to anything that looks like ours.
func originOK(r *http.Request, trusted []string) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	return sameHost(origin, r.Host) || isTrusted(origin, trusted)
}

// sameHost reports whether a page's origin is the host it asked on, port
// included (see originOK).
func sameHost(origin, host string) bool {
	u, err := url.Parse(origin)
	return err == nil && u.Host == host
}

// isTrusted reports whether origin is one of the pages named one by one.
func isTrusted(origin string, trusted []string) bool {
	for _, t := range trusted {
		if origin == t {
			return true
		}
	}
	return false
}

var nextID atomic.Int64

func authOK(o Options, r *http.Request) bool {
	return o.Token == "" || r.URL.Query().Get("token") == o.Token
}

func serveSessions(o Options, w http.ResponseWriter, r *http.Request) {
	if !authOK(o, r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	sessions, err := o.ListSessions()
	if err != nil {
		http.Error(w, "cannot list sessions", http.StatusInternalServerError)
		return
	}
	if sessions == nil {
		sessions = []tmuxcmd.Session{}
	}
	// In the order the owner dragged the tabs into, which is the only order anybody
	// chose: tmux sorts its own list by name, and the session you keep coming back
	// to is not the one whose name sorts first. Applied here rather than in the page
	// so the drawer's list and the strip cannot disagree about it.
	sessions = tmuxcmd.SortByOrder(sessions)
	// What each session is doing, from the watcher that reads the panes. The
	// page paints a tab with it — and it rides along with the list rather than
	// having its own endpoint, because a name and its state fetched separately
	// can disagree, and the disagreement would show as the wrong tab lit up.
	if o.Presence != nil {
		for i := range sessions {
			sessions[i].State = o.Presence.Activity(sessions[i].Name)
			sessions[i].Shells, sessions[i].Monitors, sessions[i].Agents, sessions[i].Workflows = o.Presence.Background(sessions[i].Name)
		}
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(sessions)
}

// servePresence answers who is on the page right now.
//
// "clients" counts open sockets, "visible" counts the tabs actually on screen;
// a phone in a pocket keeps its socket for hours, which is why the two are
// counted separately. The deploy script used to decide by this whether a
// restart was welcome — it installs at once now — and what is left is the
// watcher's own question, whether anybody is looking at a session it is about
// to raise a notification for.
func servePresence(o Options, w http.ResponseWriter, r *http.Request) {
	if !authOK(o, r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if o.Presence == nil {
		http.Error(w, "presence is not tracked", http.StatusNotFound)
		return
	}
	clients, visible := o.Presence.Counts()
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(struct {
		Clients int `json:"clients"`
		Visible int `json:"visible"`
	}{clients, visible})
}

// serveUplink answers which way the host goes out and from what address. It
// says which network the owner's terminal depends on, so it is behind the token
// like everything else.
func serveUplink(o Options, w http.ResponseWriter, r *http.Request) {
	if !authOK(o, r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if o.Uplink == nil {
		http.Error(w, "uplink is not reported", http.StatusNotFound)
		return
	}
	way, addr := o.Uplink()
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(struct {
		Way     string `json:"way"`
		Address string `json:"address"`
	}{way, addr})
}

// serveNotifyMode reads and sets the one switch both notification channels
// obey: "off", "pwa" (the page while it is open) or "pwa+tg" (and Telegram when
// nothing is).
//
// It lives on the server because half of what it controls is not the page's to
// control — Telegram is sent from here, to a phone that has nothing open — and
// because the answer has to survive the page. Keeping the switch in the
// browser's storage would mean a second phone, or a reinstalled PWA, quietly
// disagreeing with what the host is actually doing.
//
// `telegram` in the answer is not the switch, it is whether the third state
// exists at all: with no bot token configured, "pwa+tg" would be a state that
// looks like more delivery and produces none.
func serveNotifyMode(o Options, w http.ResponseWriter, r *http.Request) {
	if !authOK(o, r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if o.NotifyMode == nil {
		http.Error(w, "notifications are not tracked", http.StatusNotFound)
		return
	}
	if r.Method == http.MethodPost {
		if o.SetNotifyMode == nil {
			http.Error(w, "the mode is fixed on this host", http.StatusNotFound)
			return
		}
		// Either switch, or both: the mode, and when a turn's end is announced.
		var body struct {
			Mode string `json:"mode"`
			Wait string `json:"wait"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&body); err != nil ||
			(body.Mode == "" && body.Wait == "") {
			http.Error(w, "expected {\"mode\": …} or {\"wait\": …}", http.StatusBadRequest)
			return
		}
		if body.Wait != "" && o.SetNotifyWait == nil {
			http.Error(w, "the wait is fixed on this host", http.StatusNotFound)
			return
		}
		if body.Mode != "" {
			if err := o.SetNotifyMode(body.Mode); err != nil {
				// The page sends a mode it got from here, so a refusal means the two
				// disagree about the vocabulary — worth the client's while to hear.
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
		}
		if body.Wait != "" {
			if err := o.SetNotifyWait(body.Wait); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
		}
	}
	mode, telegram := o.NotifyMode()
	wait := ""
	if o.NotifyWait != nil {
		wait = o.NotifyWait()
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(struct {
		Mode     string `json:"mode"`
		Telegram bool   `json:"telegram"`
		Wait     string `json:"wait,omitempty"`
	}{mode, telegram, wait})
}

// servePush hands out the key a browser subscribes with, and takes the
// subscription it comes back with.
//
// The key is public and the same for every device — it is what ties a
// subscription to this server, and a browser will not create one without it.
// The subscription that comes back is not a secret of ours either: it lets
// somebody notify that device, not read what was sent, which is encrypted to
// keys only the device holds.
func servePush(o Options, w http.ResponseWriter, r *http.Request) {
	if !authOK(o, r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if o.PushKey == nil || o.PushKey() == "" {
		// Not an error: a host without push is a host where the page keeps doing
		// what it did before, and it has to be able to tell the difference.
		http.Error(w, "push is off on this host", http.StatusNotFound)
		return
	}
	if r.Method == http.MethodPost {
		if o.Subscribe == nil {
			http.Error(w, "push is off on this host", http.StatusNotFound)
			return
		}
		var body struct {
			Subscription push.Subscription `json:"subscription"`
			Device       string            `json:"device"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 8<<10)).Decode(&body); err != nil {
			http.Error(w, "expected {\"subscription\": …}", http.StatusBadRequest)
			return
		}
		sub := body.Subscription
		sub.Device = body.Device
		if err := o.Subscribe(sub); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
	}
	here, total := false, 0
	if o.PushDevices != nil {
		here, total = o.PushDevices(r.URL.Query().Get("endpoint"))
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(struct {
		Key     string `json:"key"`
		Here    bool   `json:"here"`
		Devices int    `json:"devices"`
	}{o.PushKey(), here, total})
}

// servePushOff forgets one subscription: the owner switching notifications off,
// or a browser that has just replaced the subscription it had.
func servePushOff(o Options, w http.ResponseWriter, r *http.Request) {
	if !authOK(o, r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if o.Unsubscribe == nil {
		http.Error(w, "push is off on this host", http.StatusNotFound)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "post {\"endpoint\": …}", http.StatusMethodNotAllowed)
		return
	}
	var body struct {
		Endpoint string `json:"endpoint"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 8<<10)).Decode(&body); err != nil || body.Endpoint == "" {
		http.Error(w, "expected {\"endpoint\": …}", http.StatusBadRequest)
		return
	}
	if err := o.Unsubscribe(body.Endpoint); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// servePushTest asks for a probe to be pushed, after a delay long enough to put
// the phone down.
//
// A probe raised by the page tests the system channel; this tests the path that
// was actually broken — the server reaching a device whose page is suspended.
// They are different questions, and only one of them can be answered while
// looking at the screen.
func servePushTest(o Options, w http.ResponseWriter, r *http.Request) {
	if !authOK(o, r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if o.PushTest == nil {
		http.Error(w, "push is off on this host", http.StatusNotFound)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "post {\"delay\": …}", http.StatusMethodNotAllowed)
		return
	}
	var body struct {
		Delay int `json:"delay"` // seconds
	}
	// A missing body is a probe now: the field is a convenience, not a contract.
	_ = json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&body)
	if body.Delay < 0 {
		body.Delay = 0
	}
	if body.Delay > 60 {
		body.Delay = 60
	}
	if err := o.PushTest(time.Duration(body.Delay) * time.Second); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}

// serveUpload takes a file pasted, dropped or picked in the browser and
// answers with the path it was saved under. The client types that path into
// the terminal: bytes cannot cross a pty, a filename can.
//
// The name rides in the query rather than in a header: it is the browser's
// own `File.name`, which is in whatever alphabet the file was named in, and a
// query string carries that with no encoding of its own to agree on.
func serveUpload(o Options, w http.ResponseWriter, r *http.Request) {
	if !authOK(o, r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if o.SaveUpload == nil {
		http.Error(w, "uploads are disabled", http.StatusNotFound)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "post the file as the request body", http.StatusMethodNotAllowed)
		return
	}
	path, err := o.SaveUpload(r.Body, r.URL.Query().Get("name"))
	if err != nil {
		// The message says what was wrong with the file (unnamed and not an
		// image, too large); the client shows it verbatim.
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"path": path})
}

// serveLog takes a line from the browser and puts it in the server's log.
//
// The phone this runs on has no console anyone can open: it is behind mTLS,
// on a tunnel, in a browser whose clipboard and keyboard behave unlike any
// desktop. Without this, every report is "it does not work" and every fix is
// a guess.
func serveLog(o Options, w http.ResponseWriter, r *http.Request) {
	if !authOK(o, r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if o.LogClient == nil {
		http.Error(w, "client logging is off", http.StatusNotFound)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "post a json line", http.StatusMethodNotAllowed)
		return
	}
	// Bounded on purpose: this endpoint writes to the journal of a box that
	// also serves git and passwords.
	body, err := io.ReadAll(io.LimitReader(r.Body, 4<<10))
	if err != nil {
		http.Error(w, "unreadable", http.StatusBadRequest)
		return
	}
	line := strings.Map(func(c rune) rune {
		if c == '\n' || c == '\r' {
			return ' '
		}
		return c
	}, string(body))
	o.LogClient(strings.TrimSpace(line))
	w.WriteHeader(http.StatusNoContent)
}

// serveNewSession creates a session from one of the presets. There is no
// command in the request — only a name from a fixed list — because with no
// session left a phone cannot type a command anywhere, and that is the entire
// problem being solved here.
func serveNewSession(o Options, w http.ResponseWriter, r *http.Request) {
	if !authOK(o, r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if o.StartSession == nil {
		http.Error(w, "starting sessions is off", http.StatusNotFound)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "post a preset", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		Preset string `json:"preset"`
		// Which folder under the projects root to start in. Absent or "." is
		// the root itself — what the plain + did before folders existed.
		Dir string `json:"dir"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&req); err != nil {
		http.Error(w, "unreadable request", http.StatusBadRequest)
		return
	}
	if err := o.StartSession(req.Preset, req.Dir); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// serveOrder takes the order the tabs were dragged into.
//
// Names and not indices: the page sends the strip it drew, and the server stamps
// each session with its place. A session that has since been closed is simply not
// found — the strip is redrawn from tmux on the next poll anyway, so a stale name
// costs nothing and is not worth refusing the whole list for.
//
// What it answers is which names kept their old place. Nothing did, and a name
// the host would not stamp was a drag that reported success and came undone one
// poll later — 2026-09-09, a session whose name was one character over what the
// rename field allows. The list is normally empty; it exists so that the page
// never claims a row the server did not take.
func serveOrder(o Options, w http.ResponseWriter, r *http.Request) {
	if !authOK(o, r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if o.OrderSessions == nil {
		http.Error(w, "the strip cannot be reordered on this host", http.StatusNotFound)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "post the order", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		Names []string `json:"names"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<13)).Decode(&req); err != nil {
		http.Error(w, "unreadable request", http.StatusBadRequest)
		return
	}
	skipped, err := o.OrderSessions(req.Names)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if skipped == nil {
		skipped = []string{}
	}
	// The names that kept their old place, so the page can say so instead of
	// holding a row the next poll will undo. An empty list is the ordinary answer
	// and one shape is easier to read than two.
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string][]string{"skipped": skipped})
}

// servePresets reads and replaces the owner's custom buttons.
//
// They live on the host rather than in the browser for the same reasons the
// notification switch does: what they start is the host's business, a second
// phone or a reinstalled PWA must find the same buttons, and CI restarts this
// binary several times on a working day.
func servePresets(o Options, w http.ResponseWriter, r *http.Request) {
	if !authOK(o, r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if o.Buttons == nil {
		http.Error(w, "custom buttons are off on this host", http.StatusNotFound)
		return
	}
	list := o.Buttons()
	if r.Method == http.MethodPost {
		if o.SetButtons == nil {
			http.Error(w, "custom buttons are read-only on this host", http.StatusNotFound)
			return
		}
		var req struct {
			Buttons []session.Custom `json:"buttons"`
			// Put the defaults back. A flag rather than an endpoint of its own:
			// it is the same list being replaced, and the answer is the same
			// list coming back.
			Reset bool `json:"reset"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<14)).Decode(&req); err != nil {
			http.Error(w, "unreadable request", http.StatusBadRequest)
			return
		}
		if req.Reset {
			if o.ResetButtons == nil {
				http.Error(w, "the defaults cannot be restored on this host", http.StatusNotFound)
				return
			}
			restored, err := o.ResetButtons()
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			writeButtons(w, restored)
			return
		}
		saved, err := o.SetButtons(req.Buttons)
		if err != nil {
			// The reason is shown to the owner: which button was refused and why
			// is the only thing that makes the refusal actionable on a phone.
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		list = saved
	} else if r.Method != http.MethodGet {
		http.Error(w, "get or post the buttons", http.StatusMethodNotAllowed)
		return
	}
	writeButtons(w, list)
}

func writeButtons(w http.ResponseWriter, list []session.Custom) {
	if list == nil {
		list = []session.Custom{}
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(struct {
		Buttons []session.Custom `json:"buttons"`
	}{list})
}

// serveDirs lists the folders a session can be started in.
//
// It is the projects root's immediate children and nothing else: the page shows
// them as rows to tap, and what a phone needs is the list it actually works in,
// not a file browser. `root` travels with them because the root is one of the
// choices — a session in ~/work itself is as ordinary as one in a project, and
// naming it after the folder means the page has to know what that folder is
// called.
func serveDirs(o Options, w http.ResponseWriter, r *http.Request) {
	if !authOK(o, r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if o.Folders == nil {
		http.Error(w, "folders are not listed on this host", http.StatusNotFound)
		return
	}
	root, dirs, err := o.Folders()
	if err != nil {
		// The reason reaches the page: an unreadable root shows as a message
		// rather than as an empty list, which would read as "no projects".
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if dirs == nil {
		dirs = []string{}
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(struct {
		Root string   `json:"root"`
		Dirs []string `json:"dirs"`
	}{root, dirs})
}

// serveRename renames a session. claude-1, claude-2, claude-3 is not a list
// anyone can navigate on a phone.
func serveRename(o Options, w http.ResponseWriter, r *http.Request) {
	if !authOK(o, r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if o.RenameSess == nil {
		http.Error(w, "renaming is off", http.StatusNotFound)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "post from and to", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		From string `json:"from"`
		To   string `json:"to"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&req); err != nil {
		http.Error(w, "unreadable request", http.StatusBadRequest)
		return
	}
	// The session being renamed must be one the server already lists —
	// otherwise the name in the request reaches tmux unchecked.
	sessions, err := o.ListSessions()
	if err != nil {
		http.Error(w, "cannot list sessions", http.StatusInternalServerError)
		return
	}
	if !sessionExists(sessions, req.From) {
		http.Error(w, "no such session", http.StatusNotFound)
		return
	}
	if err := o.RenameSess(req.From, req.To); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// serveKill closes a session. Only a session the server already lists can be
// closed, for the same reason renaming has that rule: the name reaches a
// command line, and this one ends processes.
func serveKill(o Options, w http.ResponseWriter, r *http.Request) {
	if !authOK(o, r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if o.KillSession == nil {
		http.Error(w, "closing sessions is off", http.StatusNotFound)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "post a name", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		Name string `json:"name"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&req); err != nil {
		http.Error(w, "unreadable request", http.StatusBadRequest)
		return
	}
	// This server's own client sessions are nobody's to close from a page. The
	// list below never carries one, so this refuses something already
	// unreachable — the same belt orderer wears for the same reason: the name
	// reaches a tmux command line, and closing a client out from under another
	// page drops its socket with nothing anywhere saying why. Closing the
	// *session* takes its clients along, which is a different thing and is what
	// the owner means by the button (see session.Close).
	if tmuxcmd.IsClientSession(req.Name) {
		http.Error(w, "no such session", http.StatusNotFound)
		return
	}
	sessions, err := o.ListSessions()
	if err != nil {
		http.Error(w, "cannot list sessions", http.StatusInternalServerError)
		return
	}
	if !sessionExists(sessions, req.Name) {
		http.Error(w, "no such session", http.StatusNotFound)
		return
	}
	if err := o.KillSession(req.Name); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func serveWS(o Options, w http.ResponseWriter, r *http.Request) {
	if !authOK(o, r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	target := r.URL.Query().Get("session")
	if target == "" {
		http.Error(w, "missing session", http.StatusBadRequest)
		return
	}
	// Only attach to a session that actually exists. This both gives a
	// clean error for a stale link and blocks attaching to an arbitrary
	// name (the value reaches tmux, so it must be a known session).
	sessions, err := o.ListSessions()
	if err != nil {
		http.Error(w, "cannot list sessions", http.StatusInternalServerError)
		return
	}
	if !sessionExists(sessions, target) {
		http.Error(w, "no such session", http.StatusNotFound)
		return
	}

	// Refused here rather than inside the upgrader, because the upgrader's
	// answer is a bare 403 and this one says why. A socket rejected on origin
	// looks exactly like a network problem from the page: the terminal shows
	// "reconnecting…" for ever and nothing anywhere says which of the two it is.
	// The proxy in front is the usual cause — it is the only thing that can make
	// Host disagree with the address a browser typed.
	if !originOK(r, o.TrustedOrigins) {
		log.Printf("ws refused: origin %q is not the host it asked on (%q) nor a trusted one — a proxy that rewrites Host, or drops its port, is the usual cause",
			r.Header.Get("Origin"), r.Host)
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	// The same question again inside the upgrader, so the check stands even
	// for whoever moves the one above.
	upgrader := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return originOK(r, o.TrustedOrigins) }}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()

	// writeMu serializes all writes to conn. gorilla/websocket forbids concurrent
	// writes from multiple goroutines; without this mutex, the PTY→WS goroutine
	// writing binary frames will race with the main WS→PTY loop writing pong
	// replies, causing "concurrent write to websocket connection" panic.
	var writeMu sync.Mutex

	// The socket is kept alive from this side, because the side that used to do
	// it cannot while it matters. The page asks `ping` after ten seconds of
	// silence — but only while it is on screen, a backgrounded page having its
	// timers throttled to about one firing a minute, which is exactly when a
	// notification is wanted. And a quiet session carries nothing at all: a mode
	// frame goes out only when the mode changes, so between two keystrokes this
	// socket can be silent for hours.
	//
	// What that costs was measured rather than argued. Of 515 notices sent to a
	// page this server believed open, 102 were never acknowledged by any page
	// (2026-08-20, ten days of the journal: `notify: … to N page(s)` against the
	// page's own `client: {"event":"notify"…}`), with 60 `socket-stalled` reports
	// beside them. Something on the way drops an idle connection — a guest
	// network's gateway is the reported case — `readyState` stays OPEN at both
	// ends, the write here succeeds into the kernel, and the count says
	// delivered. A notification lost that way says nothing about itself: no
	// notice on the phone, a success in the journal.
	//
	// A protocol ping answers both halves, and it is the only thing that can:
	// the browser's network stack replies to it, not the page's JavaScript, so it
	// works while the page is asleep. It keeps the mapping alive, and a far end
	// that stops answering trips the read deadline — which is how this server
	// learns that a socket it is counting is gone.
	//
	// The page's own watchdog stays where it is. It answers a different question:
	// whether the socket in front of somebody looking at it is worth throwing
	// away now.
	conn.SetReadDeadline(time.Now().Add(pongWait))
	conn.SetPongHandler(func(string) error {
		return conn.SetReadDeadline(time.Now().Add(pongWait))
	})
	pinging := make(chan struct{})
	defer close(pinging)
	go keepAlive(conn, pinging)

	id := nextID.Add(1)
	if o.Presence != nil {
		o.Presence.Watch(target)
		o.Presence.Join(target, id)
		defer o.Presence.Leave(target, id)
	}

	// What the page needs from the server to size a gesture and to know
	// whether it is itself out of date.
	//
	// wheelLines: how far one wheel notch scrolls. Asking tmux beats assuming
	// its default, which is what made the screen move five times faster than
	// the finger.
	//
	// version: the page this binary serves. CI installs a build the moment it
	// arrives, so the unit restarts under whoever is looking and every page
	// reconnects — this frame is that moment, and a page running the previous
	// assets cannot tell on its own that they are previous. Sent on every
	// connect rather than polled for the same reason.
	{
		cfg := struct {
			Type       string `json:"type"`
			WheelLines int    `json:"wheelLines,omitempty"`
			StatusRows int    `json:"statusRows,omitempty"`
			Version    string `json:"version,omitempty"`
			// What the notification switch is set to, and whether its third
			// state exists here. In the same frame as everything else the page
			// cannot know on its own: the button has to be right the moment it
			// is drawn, and a second request for it would show the wrong state
			// for as long as that request took.
			Notify   string `json:"notify,omitempty"`
			Telegram bool   `json:"telegram,omitempty"`
			// When a turn's end is announced, the switch beside the mode.
			NotifyWait string `json:"notifyWait,omitempty"`
			// The nearer door to this server, which the page tries its next
			// socket through (see connect in app.js). Here rather than in the
			// page's sources because it is the host's fact, and it reaches
			// a page opened through either door.
			Direct string `json:"direct,omitempty"`
			// What the page's next socket shows at that door (see Tickets).
			Ticket string `json:"ticket,omitempty"`
		}{Type: "config", Version: o.PageVersion, Direct: o.DirectURL}
		if o.DirectURL != "" && o.Tickets != nil {
			cfg.Ticket = o.Tickets.Mint()
		}
		if o.WheelLines != nil {
			if n := o.WheelLines(); n > 0 {
				cfg.WheelLines = n
			}
		}
		// How many rows at the bottom belong to tmux rather than to the pane.
		// The page shifts the rows to follow a finger, and those must stay put.
		if o.StatusRows != nil {
			cfg.StatusRows = o.StatusRows()
		}
		if o.NotifyMode != nil {
			cfg.Notify, cfg.Telegram = o.NotifyMode()
		}
		if o.NotifyWait != nil {
			cfg.NotifyWait = o.NotifyWait()
		}
		if cfg.WheelLines > 0 || cfg.Version != "" || cfg.StatusRows > 0 || cfg.Notify != "" || cfg.Direct != "" {
			writeMu.Lock()
			conn.WriteJSON(cfg)
			writeMu.Unlock()
		}
	}

	// The watcher's events reach this page the same way everything else does.
	// It fires only for a session nobody has visible, so a frame arriving here is
	// about something the person holding the phone cannot see — which is usually
	// one of the other sessions, not this one. That is why the socket is
	// registered by its id and not under the session it is attached to.
	if o.Notices != nil {
		o.Notices.add(id, func(n Notice) {
			writeMu.Lock()
			defer writeMu.Unlock()
			conn.WriteJSON(n)
		})
		defer o.Notices.remove(id)
	}

	// The size the page reported when it opened the socket, not a default nobody
	// asked for: see requestedSize.
	cols, rows := requestedSize(r)
	t, err := term.Start(o.Attach(id, target), cols, rows)
	if err != nil {
		log.Printf("attach failed: %v", err)
		writeMu.Lock()
		conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"error","error":"attach failed"}`))
		writeMu.Unlock()
		return
	}
	defer t.Close()

	// Tell the client when its pane enters or leaves copy-mode, so prompt
	// buttons can disappear while it is scrolled back into history.
	if o.PaneState != nil {
		done := make(chan struct{})
		defer close(done)
		go pollMode(conn, &writeMu, func() (tmuxcmd.PaneState, error) { return o.PaneState(id) }, done)
	}

	// PTY → WS. On PTY EOF (client killed, tmux server gone) close the
	// socket to unblock the read loop below.
	go func() {
		buf := make([]byte, 32*1024)
		for {
			n, rerr := t.File.Read(buf)
			if n > 0 {
				writeMu.Lock()
				werr := conn.WriteMessage(websocket.BinaryMessage, buf[:n])
				writeMu.Unlock()
				if werr != nil {
					return
				}
			}
			if rerr != nil {
				conn.Close()
				return
			}
		}
	}()

	// WS → PTY.
	for {
		mt, data, err := conn.ReadMessage()
		if err != nil {
			// A read that ran out of time is the one ending worth a line: the far
			// end went away without saying so, and until this fires the socket is
			// counted among the pages a notice was delivered to. Every other error
			// here is a page that closed, which is ordinary.
			var timeout net.Error
			if errors.As(err, &timeout) && timeout.Timeout() {
				log.Printf("socket gone: %s answered no ping for %s — anything sent into it was counted as delivered", target, pongWait)
			}
			return
		}
		// Whatever arrived is proof the far end is there — a pong, a keystroke, a
		// resize. The deadline is about silence, not about pongs.
		conn.SetReadDeadline(time.Now().Add(pongWait))
		switch mt {
		case websocket.BinaryMessage:
			if _, err := t.File.Write(data); err != nil {
				return
			}
		case websocket.TextMessage:
			c, err := proto.Parse(data)
			if err != nil {
				log.Printf("bad control frame: %v", err)
				continue
			}
			switch c.Type {
			case "resize":
				if err := t.Resize(uint16(c.Cols), uint16(c.Rows)); err != nil {
					log.Printf("resize failed: %v", err)
				}
			case "ping":
				writeMu.Lock()
				conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"pong"}`))
				writeMu.Unlock()
			case "leave-mode":
				// Typing into a pane in copy-mode goes nowhere, so an act of
				// typing is what ends the mode — see tmuxcmd.CancelMode. Handled
				// here, in the same loop that writes the keystrokes, so the mode
				// is gone before the bytes that asked for it are delivered.
				if o.LeaveMode != nil {
					if err := o.LeaveMode(id); err != nil {
						// Refused when the pane is not in a mode, which is the
						// common case of a picture a poll out of date.
						log.Printf("leave-mode: %v", err)
					}
				}
			case "scroll-to":
				// The scrollbar was dragged. Handled here for the same reason
				// leave-mode is: this loop is the one that writes the keystrokes,
				// so a scroll asked for by a finger cannot overtake or be
				// overtaken by what is typed next.
				if o.ScrollTo != nil {
					if err := o.ScrollTo(id, c.Back); err != nil {
						log.Printf("scroll-to: %v", err)
					}
				}
			case "capture":
				// The frozen copy selection mode shows. Answered on this socket
				// rather than over an endpoint of its own: the session is the one
				// this socket is attached to, so there is no name to pass and no
				// second way in to guard.
				if o.Capture != nil {
					text, err := o.Capture(id, c.Lines)
					if err != nil {
						log.Printf("capture: %v", err)
						break
					}
					frame, err := json.Marshal(captureFrame{Type: "capture", Text: text})
					if err != nil {
						log.Printf("capture: %v", err)
						break
					}
					writeMu.Lock()
					conn.WriteMessage(websocket.TextMessage, frame)
					writeMu.Unlock()
				}
			case "visible":
				// A backgrounded tab keeps its socket open, so visibility
				// is what decides whether a notification is redundant.
				if o.Presence != nil {
					o.Presence.SetVisible(target, id, c.Visible)
				}
			}
		}
	}
}

// captureFrame carries the pane's history and screen to the page that asked for
// it — the text selection mode freezes. One frame, one answer: the page keeps
// showing the screen it froze until this arrives, so a host that cannot answer
// costs nothing but the scrollback.
type captureFrame struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

// modeFrame is the server→client notification about the pane's mode.
type modeFrame struct {
	Type string `json:"type"`
	In   bool   `json:"in"`
	// How many lines the pane is scrolled back. The page shows its way back to
	// the live end by this rather than by In alone: a pane in copy-mode at the
	// end has nowhere to go back to, and the button offering it was left on
	// screen with nothing behind it.
	Back int `json:"back"`
	// How many lines of history the pane has. The scrollbar needs both numbers:
	// how far back it is and how far back it could go.
	Hist int `json:"hist"`
	// Whether the program in the pane has taken the mouse, in which case tmux
	// hands it the wheel notch instead of entering copy-mode: In and Back then
	// never move, and what scrolling happens is the program's own. The page shows
	// its way forward from this as well, because a way back that the wheel can
	// reach and no way forward is the state that was reported.
	App bool `json:"app"`
	// Whether the pane is on the alternate screen, where tmux keeps no
	// scrollback: Hist is then a leftover from before the program started and a
	// bar drawn from it points into output this screen never had.
	Alt bool `json:"alt"`
}

// pollMode reports the pane's copy-mode state to the client until done is
// closed. The first reading is always sent (a client attaching to a pane
// already scrolled back must not wait for a transition), then only changes;
// a failed reading is skipped rather than reported as "not in mode", so a
// transient tmux error does not make the buttons flash back.
//
// A change in the scroll position is a change worth sending: it is what tells
// the page it has arrived at the end, and tmux does not always leave copy-mode
// when it gets there.
// requestedSize reads the terminal size the page put in the socket's address.
//
// It is there because of what tmux does with a client of the wrong size. Sessions
// here are grouped — one window, several clients — and tmux's own `window-size
// latest` gives the window the size of the newest client. A client attached at a
// default 80x24 and resized a moment later therefore drags the shared window down
// under everyone else looking at that session: they keep drawing at their own
// width while tmux fills lines to 80, which shows as halves of two lines in one
// row and a cursor in the wrong place. It cleared itself when the page's first
// resize message arrived, and came back on the next attach — every tab switch is
// one.
//
// Bounds rather than trust: the value comes from a query string. Anything missing,
// unparsable or absurd falls back to the classic 80x24, which is what this did
// before the size was asked for at all.
func requestedSize(r *http.Request) (cols, rows uint16) {
	return dimension(r.URL.Query().Get("cols"), 80), dimension(r.URL.Query().Get("rows"), 24)
}

// dimension parses one of them. The ceiling is a limit on what this program will
// allocate a grid for, not a guess about screens: the value arrives from a query
// string, and tmux would take a client claiming 60000 columns at its word.
func dimension(v string, fallback uint16) uint16 {
	n, err := strconv.Atoi(v)
	if err != nil || n < 2 || n > 1000 {
		return fallback
	}
	return uint16(n)
}

func pollMode(conn *websocket.Conn, writeMu *sync.Mutex, state func() (tmuxcmd.PaneState, error), done <-chan struct{}) {
	ticker := time.NewTicker(modePoll)
	defer ticker.Stop()
	var last tmuxcmd.PaneState
	known := false
	for {
		select {
		case <-done:
			return
		case <-ticker.C:
			cur, err := state()
			if err != nil {
				continue
			}
			// The history grows with every line the pane prints, so this now
			// changes while output flows and not only when somebody scrolls.
			// That is the point — a bar drawn against a stale total is wrong by
			// however much has been printed since — and it costs one small frame
			// per poll on a busy pane. The page does not write a journal line
			// for it: what it records is the state it *shows* changing.
			if known && cur == last {
				continue
			}
			last, known = cur, true
			writeMu.Lock()
			err = conn.WriteJSON(modeFrame{Type: "mode", In: cur.InMode, Back: cur.Back, Hist: cur.History,
				App: cur.AppWheel, Alt: cur.AltScreen})
			writeMu.Unlock()
			if err != nil {
				return
			}
		}
	}
}

func sessionExists(sessions []tmuxcmd.Session, name string) bool {
	for _, s := range sessions {
		if s.Name == name {
			return true
		}
	}
	return false
}
