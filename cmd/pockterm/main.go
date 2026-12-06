// Command pockterm serves a mobile web terminal that attaches to a
// user-chosen tmux session. It lists sessions but never creates them.
//
// Without arguments it runs the server. The subcommands exist so installation
// needs no second tool: they print the pieces the install script assembles.
package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/hitromudr/pockterm"
	"github.com/hitromudr/pockterm/internal/config"
	"github.com/hitromudr/pockterm/internal/push"
	"github.com/hitromudr/pockterm/internal/server"
	"github.com/hitromudr/pockterm/internal/session"
	"github.com/hitromudr/pockterm/internal/setup"
	"github.com/hitromudr/pockterm/internal/telegram"
	"github.com/hitromudr/pockterm/internal/tmuxcmd"
	"github.com/hitromudr/pockterm/internal/uplink"
	"github.com/hitromudr/pockterm/internal/upload"
	"github.com/hitromudr/pockterm/internal/watch"
)

const usage = `pockterm — mobile web terminal for your tmux sessions

  pockterm                 run the server (configured through the environment)
  pockterm token           print a fresh shared token
  pockterm unit [flags]    print a systemd unit
  pockterm qr [url]        print the client URL as a QR code for your phone
  pockterm tg-setup        find your chat id and write the notification config
  pockterm version         print the version of this binary

Environment: POCKTERM_LISTEN, POCKTERM_TOKEN, POCKTERM_PUBLIC_URL,
POCKTERM_TG_*, POCKTERM_IDLE, POCKTERM_NOTIFY_FILE, POCKTERM_PRESETS_FILE,
POCKTERM_VAPID_FILE, POCKTERM_PUSH_FILE, POCKTERM_PUSH_SUBJECT,
POCKTERM_UPLOAD_DIR
and POCKTERM_SESSION_DIR.
See the README.
`

func main() {
	if len(os.Args) > 1 {
		if err := subcommand(os.Args[1], os.Args[2:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	serve()
}

// subcommand runs everything that is not the server itself.
func subcommand(name string, args []string) error {
	switch name {
	case "token":
		tok, err := setup.Token()
		if err != nil {
			return err
		}
		fmt.Println(tok)
		return nil

	case "unit":
		fs := flag.NewFlagSet("unit", flag.ExitOnError)
		user := fs.String("user", os.Getenv("USER"), "account the terminal runs as")
		listen := fs.String("listen", "127.0.0.1:8130", "listen address")
		envFile := fs.String("env-file", "/etc/pockterm/pockterm.env", "file with the token and other secrets")
		binary := fs.String("binary", "/usr/local/bin/pockterm", "installed binary path")
		if err := fs.Parse(args); err != nil {
			return err
		}
		fmt.Print(setup.Unit(setup.UnitOptions{
			User: *user, Listen: *listen, EnvFile: *envFile, Binary: *binary,
		}))
		return nil

	case "qr":
		url := ""
		if len(args) > 0 {
			url = args[0]
		} else {
			// Fall back to the environment so `pockterm qr` alone works on a
			// configured machine.
			base := os.Getenv("POCKTERM_PUBLIC_URL")
			if base == "" {
				listen := orDefault(os.Getenv("POCKTERM_LISTEN"), "127.0.0.1:8130")
				host := ""
				// A wildcard listener is reachable from the network but says
				// nothing about how; the phone needs an address it can dial.
				if setup.IsWildcard(listen) {
					h, err := setup.LANAddress()
					if err != nil {
						return fmt.Errorf("%w — pass the address instead: pockterm qr http://<host>:<port>", err)
					}
					host = h
				}
				base = setup.ListenURL(listen, host)
			}
			url = setup.ClientURL(base, os.Getenv("POCKTERM_TOKEN"))
		}
		code, err := setup.QR(url)
		if err != nil {
			return err
		}
		fmt.Print(code)
		fmt.Println(url)
		return nil

	case "tg-setup":
		return tgSetup(args)

	case "version", "--version", "-v":
		fmt.Println(pockterm.Version())
		return nil

	case "-h", "--help", "help":
		fmt.Print(usage)
		return nil
	}
	return fmt.Errorf("unknown command %q\n\n%s", name, usage)
}

func orDefault(v, def string) string {
	if v == "" {
		return def
	}
	return v
}

// tgSetup turns the manual half of switching notifications on — create a bot,
// then find your own chat id by reading getUpdates in a browser — into one
// command. The token still comes from @BotFather; everything after that is
// mechanical, and doing it by hand is where the instructions used to lose
// people.
func tgSetup(args []string) error {
	fs := flag.NewFlagSet("tg-setup", flag.ExitOnError)
	token := fs.String("token", os.Getenv("POCKTERM_TG_TOKEN"), "bot token from @BotFather")
	chat := fs.String("chat", "", "chat id, when the bot has spoken to more than one")
	link := fs.String("link", os.Getenv("POCKTERM_TG_LINK"), "URL to append to each message")
	write := fs.String("write", "", "env file to update instead of printing the lines")
	api := fs.String("api", os.Getenv("POCKTERM_TG_API"), "Bot API root")
	if err := fs.Parse(args); err != nil {
		return err
	}

	if *token == "" {
		fmt.Print("bot token from @BotFather: ")
		line, err := bufio.NewReader(os.Stdin).ReadString('\n')
		if err != nil {
			return fmt.Errorf("reading the token: %w", err)
		}
		*token = strings.TrimSpace(line)
	}
	if *token == "" {
		return errors.New("no bot token — create a bot with @BotFather first, it takes a minute")
	}

	client := &telegram.Client{Token: *token, API: *api}
	if *chat == "" {
		chats, err := client.Chats()
		if err != nil {
			return err
		}
		switch len(chats) {
		case 0:
			// Telegram tells a bot nothing until somebody writes to it, so
			// this is the normal first answer rather than a failure.
			return errors.New("the bot has no messages yet — write anything to it in Telegram, then run this again")
		case 1:
			*chat = chats[0].ID
			fmt.Printf("chat: %s (%s)\n", chats[0].Title, chats[0].ID)
		default:
			fmt.Println("this bot has been written to from several chats:")
			for _, c := range chats {
				fmt.Printf("  %-12s %s\n", c.ID, c.Title)
			}
			return errors.New("pick one and pass it: pockterm tg-setup --chat <id>")
		}
	}

	client.Chat = *chat
	if err := client.Send("pockterm: notifications are on"); err != nil {
		return err
	}
	fmt.Println("sent a test message — check that it arrived")

	kv := [][2]string{
		{"POCKTERM_TG_TOKEN", *token},
		{"POCKTERM_TG_CHAT", *chat},
	}
	if *link != "" {
		kv = append(kv, [2]string{"POCKTERM_TG_LINK", *link})
	}
	if *write == "" {
		fmt.Println("\nadd these to /etc/pockterm/pockterm.env (0600) and restart the service:")
		for _, pair := range kv {
			fmt.Printf("%s=%s\n", pair[0], pair[1])
		}
		return nil
	}
	if err := setup.UpdateEnvFile(*write, kv); err != nil {
		return err
	}
	fmt.Printf("written to %s — restart the service to pick it up\n", *write)
	return nil
}

func serve() {
	cfg, err := config.FromEnv(os.Getenv)
	if err != nil {
		log.Fatal(err)
	}
	static, err := pockterm.Static()
	if err != nil {
		log.Fatal(err)
	}
	notices := server.NewNotices()
	pref := notifyPref(cfg)
	wait := notifyWait(cfg)
	buttons := customButtons(cfg)
	pusher := pushChannel(cfg)
	way, err := uplinkReporter(cfg)
	if err != nil {
		log.Fatal(err)
	}
	var tickets *server.Tickets
	if cfg.DoorListen != "" {
		tickets = server.NewTickets()
	}
	opts := server.Options{
		Token:          cfg.Token,
		DirectURL:      cfg.DirectURL,
		TrustedOrigins: cfg.TrustedOrigins,
		Tickets:        tickets,
		HostName:       cfg.HostName,
		Peers:          peersOf(cfg),
		ListSessions:   sessionLister(cfg, buttons),
		Attach: func(id int64, target string) []string {
			return tmuxcmd.Attach(target, tmuxcmd.ClientName(id))
		},
		PaneState:  paneState,
		LeaveMode:  leaveMode,
		ScrollTo:   scrollTo,
		Capture:    capture,
		Presence:   notifier(cfg, notices, pref, wait, pusher),
		Notices:    notices,
		NotifyMode: func() (string, bool) { return string(pref.Mode()), cfg.Notify() },
		SetNotifyMode: func(m string) error {
			mode, ok := watch.ParseMode(m)
			if !ok {
				return fmt.Errorf("unknown notification mode %q", m)
			}
			if err := pref.Set(mode); err != nil {
				// Stored or not, the mode is in force — the page is told the
				// truth about what is set, and the journal about what was lost.
				log.Printf("notifications: %v", err)
			}
			log.Printf("notifications: %s", mode)
			return nil
		},
		NotifyWait: func() string { return string(wait.Wait()) },
		SetNotifyWait: func(v string) error {
			w, ok := watch.ParseWait(v)
			if !ok {
				return fmt.Errorf("unknown notification wait %q", v)
			}
			if err := wait.Set(w); err != nil {
				log.Printf("notifications: %v", err)
			}
			log.Printf("notifications wait: %s", w)
			return nil
		},
		PushKey: func() string {
			if pusher == nil {
				return ""
			}
			return pusher.keys.Public
		},
		Subscribe: func(sub push.Subscription) error {
			if pusher == nil {
				return errors.New("push is off on this host")
			}
			if err := pusher.store.Add(sub); err != nil {
				return err
			}
			log.Printf("push: subscribed %s, %d device(s)", short(sub.Endpoint), pusher.store.Count())
			return nil
		},
		Unsubscribe: func(endpoint string) error {
			if pusher == nil {
				return errors.New("push is off on this host")
			}
			if err := pusher.store.Remove(endpoint); err != nil {
				return err
			}
			log.Printf("push: unsubscribed %s, %d device(s) left", short(endpoint), pusher.store.Count())
			return nil
		},
		PushTest: func(delay time.Duration) error {
			if pusher == nil {
				return errors.New("push is off on this host")
			}
			if pusher.store.Count() == 0 {
				return errors.New("no device is subscribed")
			}
			// After the delay and not now: the failure this channel exists for
			// happens while the app is off screen, so the probe has to arrive
			// then. AfterFunc rather than a goroutine with a sleep — the same
			// thing, said in one line, and it needs no shutdown of its own since
			// the process is the lifetime of the probe.
			time.AfterFunc(delay, func() {
				pusher.send(watch.Done, "проверка", "🔔 pockterm", "Проверка push-канала. Это сообщение прислал сервер.")
			})
			log.Printf("push: probe in %s to %d device(s)", delay, pusher.store.Count())
			return nil
		},
		PushDevices: func(endpoint string) (bool, int) {
			if pusher == nil {
				return false, 0
			}
			return endpoint != "" && pusher.store.Has(endpoint), pusher.store.Count()
		},
		PageVersion: pockterm.Version(),
		WheelLines:  wheelLines,
		StatusRows:  statusRows,
		Uplink:      way,
		Static:      http.FileServer(http.FS(static)),
		SaveUpload:  uploader(cfg),
		// The browser has no console anyone can open on the phone this
		// serves; its own words land here instead.
		LogClient:     func(line string) { log.Printf("client: %s", line) },
		StartSession:  starter(cfg, buttons),
		Folders:       folders(cfg),
		RenameSess:    renamer,
		KillSession:   killer,
		OrderSessions: orderer,
		Buttons:       buttons.List,
		SetButtons: func(list []session.Custom) ([]session.Custom, error) {
			saved, err := buttons.Set(list)
			if err != nil && saved == nil {
				return nil, err // refused: nothing was changed
			}
			if err != nil {
				// In force but not written down: the page is told what is set,
				// the journal what was lost.
				log.Printf("custom buttons: %v", err)
			}
			log.Printf("custom buttons: %d", len(saved))
			return saved, nil
		},
		ResetButtons: func() ([]session.Custom, error) {
			restored, err := buttons.Reset()
			if err != nil && restored == nil {
				return nil, err
			}
			if err != nil {
				log.Printf("session buttons: %v", err)
			}
			log.Printf("session buttons back to the defaults: %d", len(restored))
			return restored, nil
		},
	}
	h := server.Handler(opts)
	if cfg.DoorListen != "" {
		door := server.DoorHandler(opts)
		go func() {
			log.Printf("door listening on %s", cfg.DoorListen)
			log.Fatal(http.ListenAndServe(cfg.DoorListen, door))
		}()
	}
	log.Printf("pockterm %s listening on %s", pockterm.Version(), cfg.Listen)
	log.Fatal(http.ListenAndServe(cfg.Listen, h))
}

// uploader wires the store for what is pasted, dropped or picked in the
// browser, or returns nil to leave /api/upload absent. Files land in the
// user's cache directory: a screenshot or a document handed to an agent is a
// scratch file, not something to keep next to the service's own data.
func uploader(cfg config.Config) func(io.Reader, string) (string, error) {
	dir := cfg.UploadDir
	if dir == "off" {
		return nil
	}
	if dir == "" {
		cache, err := os.UserCacheDir()
		if err != nil {
			log.Printf("no cache directory, uploads are off: %v", err)
			return nil
		}
		dir = filepath.Join(cache, "pockterm", "uploads")
	}
	log.Printf("uploads on, saving to %s", dir)
	return upload.Store{Dir: dir}.Save
}

// starter runs one of the fixed presets through the same Makefile the owner
// uses by hand, or returns nil to leave the endpoint absent.
//
// Through the Makefile and not directly: it is the one place that knows how a
// session is launched here — the claude-safe sandbox wrapper, a free session
// number, and its own systemd scope so the tmux server never lands in this
// service's cgroup. Two launchers would drift apart, and the day they do,
// somebody loses their sessions.
func starter(cfg config.Config, buttons *session.Buttons) func(preset, folder string) error {
	dir, on, err := cfg.SessionDir()
	if err != nil {
		log.Printf("%v, starting sessions is off", err)
		return nil
	}
	if !on {
		return nil
	}
	if _, err := os.Stat(filepath.Join(dir, "Makefile")); err != nil {
		log.Printf("no Makefile in %s, starting sessions is off "+
			"(POCKTERM_SESSION_DIR points at one; deploy/sessions.mk.example is a starting point)", dir)
		return nil
	}
	log.Printf("starting sessions on, via make -C %s", dir)
	return func(preset, folder string) error {
		// What a button runs is the store's answer, not this file's: a default
		// with a command of its own goes through the same `custom` target as any
		// other, and a button the owner removed cannot be started at all. Either
		// way the Makefile is what launches it, which is the rule this
		// indirection keeps.
		target, cmd, err := buttons.Resolve(preset)
		if err != nil {
			return err
		}
		// The projects root is the Makefile's own directory: one setting, and
		// the same value in every deployment this was written for.
		startIn, err := session.ResolveDir(dir, folder)
		if err != nil {
			return err
		}
		// Which button asked goes along, for the Makefile to stamp on the session
		// it names: a tab can then say what it is, which its name no longer can
		// — sessions are named after their folder, so two buttons in the same
		// project read alike.
		argv := session.Start(dir, target, startIn, session.Prefix(dir, folder), cmd, session.Kind(preset))
		out, err := exec.Command(argv[0], argv[1:]...).CombinedOutput()
		if err != nil {
			log.Printf("start %s in %s: %v: %s", preset, startIn, err, out)
			return fmt.Errorf("could not start: %s", firstLine(string(out)))
		}
		log.Printf("started %s in %s: %s", preset, startIn, firstLine(string(out)))
		return nil
	}
}

// folders lists what the drawer offers to start a session in, or returns nil to
// leave /api/dirs absent. The root is the same directory the presets run in —
// `POCKTERM_SESSION_DIR`, ~/work here — read on every request rather than once:
// projects are cloned and removed while the service runs for weeks.
func folders(cfg config.Config) func() (string, []string, error) {
	dir, on, err := cfg.SessionDir()
	if err != nil || !on {
		return nil
	}
	root := filepath.Base(filepath.Clean(dir))
	return func() (string, []string, error) {
		dirs, err := session.Folders(dir)
		if err != nil {
			return "", nil, err
		}
		return root, dirs, nil
	}
}

// killer closes a session, and with it the client sessions holding its windows
// open. Everything it touches has already been checked against the list the
// server itself produced.
//
// Why the second half exists — an agent going on working in a window with no tab
// anywhere — is in session.Close, which does the sequencing. This is only the
// runner and the journal line: a phone has nothing to open when a close half
// works, so the host says what it closed.
func killer(name string) error {
	// The list with this server's own client sessions still in it: they are what
	// holds the window, and listSessions takes them out.
	sessions, err := listAllSessions()
	if err != nil {
		return fmt.Errorf("could not read the sessions")
	}
	done, err := session.Close(name, sessions, func(argv []string) error {
		out, err := exec.Command(argv[0], argv[1:]...).CombinedOutput()
		if err != nil {
			return fmt.Errorf("could not close: %s", firstLine(string(out)))
		}
		return nil
	})
	for _, client := range done.Clients {
		log.Printf("closing %s: closed the client session %s that held its window", name, client)
	}
	for _, client := range done.Stuck {
		log.Printf("closing %s: client session %s would not close (usually already gone with its page's socket)", name, client)
	}
	if err != nil {
		return err
	}
	log.Printf("closed session %s", name)
	return nil
}

// orderer writes the order the owner dragged the tabs into onto the sessions
// themselves, one option per session, and answers with the names it could not
// stamp.
//
// Every name is checked against the list this server just produced, not trusted
// from the page: the value reaches a tmux command line. An unknown name is skipped
// rather than fatal — a session can be closed between the drag and the save, and
// the strip is redrawn from tmux on the next poll regardless.
//
// **The gate is session.SafeName and not ValidName**, which is the whole of
// 2026-09-09: ValidName bounds what the owner may type into the rename field at 24
// characters, and a session another tool started is not bound by that. The one
// named `ana-gate-window-authority` (25) was dropped here without a word, so its
// tab came back to the end of the row on the next poll while the page reported the
// drag saved. What is skipped now says so — in the journal, and to the page, which
// is what a save that did not happen owes whoever made it.
func orderer(names []string) ([]string, error) {
	sessions, err := listSessions()
	if err != nil {
		return nil, fmt.Errorf("could not read the sessions")
	}
	known := map[string]bool{}
	for _, s := range sessions {
		known[s.Name] = true
	}
	skipped := []string{}
	placed := 0
	for i, name := range names {
		// A session that has gone, another host's placeholder, or this server's
		// own client session: none of them is a tab on this host, and skipping
		// it while keeping i+1 preserves this host's places in a strip shared
		// across hosts.
		if !known[name] || tmuxcmd.IsClientSession(name) {
			continue
		}
		if err := session.SafeName(name); err != nil {
			log.Printf("tab order: %s keeps its place — %v", name, err)
			skipped = append(skipped, name)
			continue
		}
		placed++
		argv := tmuxcmd.SetOrder(name, i+1)
		if out, err := exec.Command(argv[0], argv[1:]...).CombinedOutput(); err != nil {
			return nil, fmt.Errorf("could not order %s: %s", name, firstLine(string(out)))
		}
	}
	log.Printf("tab order: %d of %d sessions", placed, len(names))
	return skipped, nil
}

// renamer renames a session. The name is checked here rather than trusted
// from the page: it reaches a command line.
func renamer(from, to string) error {
	if err := session.ValidName(to); err != nil {
		return err
	}
	// A name freed by an earlier rename can still exist as a session group,
	// and handing it out again makes this session's tab open somebody else's
	// window — permanently, since attaching merges the two. tmuxcmd.NameConflict
	// has the details; this is the one place that can catch it.
	sessions, err := listSessions()
	if err == nil {
		if err := tmuxcmd.NameConflict(to, sessions); err != nil {
			return err
		}
	}
	argv := session.Rename(from, to)
	out, err := exec.Command(argv[0], argv[1:]...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("could not rename: %s", firstLine(string(out)))
	}
	log.Printf("renamed %s to %s", from, to)
	return nil
}

// firstLine keeps an error message to one line: it ends up in a toast on a
// phone screen.
func firstLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	if len(s) > 120 {
		s = s[:120]
	}
	if s == "" {
		return "no output"
	}
	return s
}

// notifier wires the one watcher both channels use: Telegram for a session
// nobody has open, and a frame down the socket for a page that is open but in
// the background. Telegram is optional; the watcher is not, because the page
// no longer works out on its own when a run ended — it renders what it is
// told, and there has to be someone to tell it.
func notifier(cfg config.Config, notices *server.Notices, pref *watch.Pref, wait *watch.WaitPref, pusher *pushOut) server.Presence {
	var bot *telegram.Client
	if cfg.Notify() {
		bot = &telegram.Client{Token: cfg.TGToken, Chat: cfg.TGChat, API: cfg.TGAPI}
	}
	viewers := watch.NewViewers()
	w := watch.New(watch.Options{
		Capture: capturePane,
		Title:   paneTitle,
		// What it decided and why, in the journal: `journalctl -u pockterm | grep
		// watch:`. The watcher's state is per process and nothing else records it,
		// so a tab that went green for no visible reason is otherwise unanswerable
		// an hour later.
		Log: func(line string) { log.Print(line) },
		// Everything tmux has, so a tab is coloured for a session this phone has
		// never opened — the watcher's state is per process and CI replaces the
		// binary several times a day, which left every strip neutral after a
		// deploy. Notifications stay with the sessions a page has attached to; see
		// Watcher.Watch for why the two are not the same claim.
		Sessions: func() []string {
			list, err := listSessions()
			if err != nil {
				return nil
			}
			names := make([]string, 0, len(list))
			for _, s := range list {
				names = append(names, s.Name)
			}
			return names
		},
		Notify: func(e watch.Event) {
			// The switch is read at the event and not at the attach: it is
			// changed from a page that may not be the one attached, and the
			// answer has to be the one in force now.
			// The end of a turn that left shells or monitors running, or the later
			// end when they have gone: one of the two is wanted, and which is the
			// owner's switch, read at the event like the mode.
			if w := wait.Wait(); !watch.Wanted(e, w) {
				log.Printf("notify: %s %s not sent: waiting for %s", e.Kind, e.Session, w)
				return
			}
			page, tg := watch.DeliverFor(e.Kind, pref.Mode(), bot != nil)
			if page {
				title, body := watch.Notice(e)
				// To every page that is open except the ones showing this very
				// session. Being on screen used to silence the notice for
				// everybody, which is a rule that cannot hold with two devices in
				// the house: a phone open on one session heard nothing about the
				// one next to it, because the laptop had that one visible.
				sent, skipped := notices.Send(server.Notice{
					Type:    "notify",
					Kind:    string(e.Kind),
					Session: e.Session,
					Title:   title,
					Body:    body,
				}, func(id int64) bool { return viewers.Watching(e.Session, id) })
				log.Printf("notify: %s %s to %d page(s), %d showing it", e.Kind, e.Session, sent, skipped)
				// And to the devices themselves, which is the half a suspended
				// page cannot do: the frame above reaches a page that is running,
				// the push reaches the phone in a pocket. Being on screen is the
				// same question it is for Telegram — a notice about what the owner
				// is looking at is noise — and the send is a goroutine because it
				// is the one part of this path that talks to the internet.
				if pusher != nil && !e.OnScreen {
					go pusher.send(e.Kind, cfg.PushSession(e.Session), title, body)
				}
			}
			// Telegram is one recipient, and for it being on screen is the whole
			// question: a message about what the owner is looking at is noise.
			if !tg || e.OnScreen {
				return
			}
			if err := bot.Send(watch.Format(e, cfg.TGLink, cfg.TGPreview)); err != nil {
				log.Printf("telegram: %v", err)
			}
		},
		Viewing:   viewers.Viewing,
		IdleAfter: cfg.Idle,
	})
	go w.Run(context.Background())
	if bot != nil {
		log.Printf("notifications %s (page + telegram available), idle threshold %s", pref.Mode(), cfg.Idle)
	} else {
		log.Printf("notifications %s (page only, telegram not configured), idle threshold %s", pref.Mode(), cfg.Idle)
	}
	return watch.Presence{Watcher: w, Viewers: viewers}
}

// notifyPref loads the switch both channels obey. It defaults to everything the
// host can deliver, because that is what this binary did before the switch
// existed: an install must not silence a phone that was being notified.
//
// The file is under the user's config directory rather than the cache: a cache
// is scratch, and this is the answer to "do not notify me". Nowhere to write is
// not fatal — the switch then works until the next restart, and says so.
// customButtons is where the owner's own session buttons are kept — next to the
// notification mode, and for the same reasons: CI restarts this binary several
// times on a working day, and a list held in memory would be gone with it.
func customButtons(cfg config.Config) *session.Buttons {
	path := cfg.PresetsFile
	switch path {
	case "off":
		log.Printf("custom buttons are not remembered: POCKTERM_PRESETS_FILE=off")
		return session.LoadButtons("")
	case "":
		dir, err := os.UserConfigDir()
		if err != nil {
			log.Printf("no config directory, custom buttons will not survive a restart: %v", err)
			return session.LoadButtons("")
		}
		path = filepath.Join(dir, "pockterm", "buttons.json")
	}
	b := session.LoadButtons(path)
	if n := len(b.List()); n > 0 {
		log.Printf("custom buttons: %d, from %s", n, path)
	}
	return b
}

// pushOut is the Web Push half of the notification path: the one that reaches a
// device whose page is not running.
//
// It exists because the socket half cannot. A backgrounded PWA on Android is
// suspended — it stops answering the server's ping, the socket is closed a
// minute later, and everything written into it in between was counted as
// delivered and drawn nowhere. See internal/push for the measurement.
//
// Nil means push is off on this host, and the page is told so by a 404 on
// /api/push. That is not a failure state: it is what this program did before,
// and a page that knows push is unavailable keeps drawing notices from the
// frame itself.
type pushOut struct {
	keys  *push.Keys
	store *push.Store
	cli   *push.Client
}

// pushChannel loads the key pair and the subscriptions, both from the user's
// config directory beside the notification switch — and for the same reason:
// they outlive the process, and CI installs a new binary several times a day.
// A new key pair would quietly invalidate every subscription there is.
func pushChannel(cfg config.Config) *pushOut {
	if cfg.VapidFile == "off" || cfg.PushFile == "off" {
		log.Printf("push is off: POCKTERM_%s_FILE=off", map[bool]string{true: "VAPID", false: "PUSH"}[cfg.VapidFile == "off"])
		return nil
	}
	keysPath, subsPath := cfg.VapidFile, cfg.PushFile
	if keysPath == "" || subsPath == "" {
		dir, err := os.UserConfigDir()
		if err != nil {
			// Without somewhere to keep the key pair there is no push at all: one
			// generated per start is one every device would have to subscribe to
			// again, and none of them would know to.
			log.Printf("no config directory, push is off: %v", err)
			return nil
		}
		if keysPath == "" {
			keysPath = filepath.Join(dir, "pockterm", "vapid.json")
		}
		if subsPath == "" {
			subsPath = filepath.Join(dir, "pockterm", "push.json")
		}
	}
	keys, err := push.LoadKeys(keysPath)
	if err != nil {
		log.Printf("push is off: %v", err)
		return nil
	}
	store, err := push.OpenStore(subsPath)
	if err != nil {
		log.Printf("push is off: %v", err)
		return nil
	}
	log.Printf("push on, %d device(s) subscribed, keys in %s", store.Count(), keysPath)
	return &pushOut{keys: keys, store: store, cli: &push.Client{Keys: keys, Subject: cfg.PushSubject}}
}

// send delivers one event to every subscribed device.
//
// Called from a goroutine, because this is the one part of the notification
// path that talks to the internet: a push service that takes twenty seconds to
// answer must not hold up the watcher's next poll.
//
// A subscription the service calls gone is forgotten here rather than retried
// forever — a browser hands out a new endpoint whenever it renews, and the old
// one answers 410 from then on.
func (p *pushOut) send(kind watch.Kind, session, title, body string) {
	subs := p.store.List()
	if len(subs) == 0 {
		return
	}
	payload, err := push.Payload{
		Title: title,
		Body:  body,
		// The same tag the page would have used, so a notice raised by the
		// worker replaces the one a page raised and not the other way round.
		Tag:     "pockterm-" + string(kind) + ":" + session,
		Session: session,
	}.JSON()
	if err != nil {
		log.Printf("push: %v", err)
		return
	}
	sent, gone := 0, 0
	for _, sub := range subs {
		switch err := p.cli.Send(sub, payload); {
		case err == nil:
			sent++
		case push.Gone(err):
			gone++
			if err := p.store.Remove(sub.Endpoint); err != nil {
				log.Printf("push: %v", err)
			}
		default:
			log.Printf("push: %v", err)
		}
	}
	log.Printf("push: %s %s to %d device(s), %d gone", kind, session, sent, gone)
}

// short names a subscription in the journal without printing the whole
// endpoint: the tail is what distinguishes two subscriptions, and the head is
// the same push service every time.
func short(endpoint string) string {
	if i := strings.LastIndex(endpoint, "/"); i >= 0 && i+1 < len(endpoint) {
		tail := endpoint[i+1:]
		if len(tail) > 12 {
			tail = tail[:12] + "…"
		}
		return tail
	}
	return endpoint
}

func notifyPref(cfg config.Config) *watch.Pref {
	path := cfg.NotifyFile
	switch path {
	case "off":
		log.Printf("notification mode is not remembered: POCKTERM_NOTIFY_FILE=off")
		return watch.LoadPref("", watch.ModeBoth)
	case "":
		dir, err := os.UserConfigDir()
		if err != nil {
			log.Printf("no config directory, the notification mode will not survive a restart: %v", err)
			return watch.LoadPref("", watch.ModeBoth)
		}
		path = filepath.Join(dir, "pockterm", "notify")
	}
	return watch.LoadPref(path, watch.ModeBoth)
}

// notifyWait loads when a turn's end is announced, kept beside the mode and
// forgotten with it: POCKTERM_NOTIFY_FILE=off keeps both in memory only. The
// default is the end of every turn, which is what this binary did before the
// switch existed.
func notifyWait(cfg config.Config) *watch.WaitPref {
	path := cfg.NotifyFile
	switch path {
	case "off":
		return watch.LoadWaitPref("", watch.WaitTurn)
	case "":
		dir, err := os.UserConfigDir()
		if err != nil {
			return watch.LoadWaitPref("", watch.WaitTurn)
		}
		path = filepath.Join(dir, "pockterm", "notify")
	}
	return watch.LoadWaitPref(path+"-wait", watch.WaitTurn)
}

// wheelLines asks tmux how many lines its copy-mode wheel binding scrolls.
// Read once per attach: a binding can change while the server runs, and the
// answer costs one tmux call against a page that will be open for hours.
// statusRows asks tmux how many rows its status line takes. The page keeps them
// still while it shifts the rest to follow a finger — see StatusLines.
// uplinkReporter reads the default route each time it is asked — the page asks
// only while the drawer is open — and writes a change of it to the journal,
// which is where a fallback the owner did not see is looked for afterwards.
// nil when POCKTERM_UPLINKS is empty.
func uplinkReporter(cfg config.Config) (func() (string, string), error) {
	if cfg.Uplinks == "" {
		return nil, nil
	}
	names, err := uplink.ParseNames(cfg.Uplinks)
	if err != nil {
		return nil, fmt.Errorf("POCKTERM_UPLINKS: %w", err)
	}
	var prober *uplink.Prober
	if urls := strings.FieldsFunc(cfg.PublicIPURLs, func(r rune) bool { return r == ',' || r == ' ' }); len(urls) > 0 {
		prober = uplink.NewProber(urls)
	}
	var mu sync.Mutex
	var last uplink.Route
	seen := false
	return func() (string, string) {
		f, err := os.Open("/proc/net/route")
		if err != nil {
			return "", ""
		}
		rt, ok := uplink.DefaultRoute(f)
		f.Close()
		mu.Lock()
		if !seen || rt != last {
			if ok {
				log.Printf("uplink: %s via %s (%s)", rt.Dev, rt.Gateway, names.Label(rt))
			} else {
				log.Printf("uplink: no default route")
			}
			last, seen = rt, true
		}
		mu.Unlock()
		if !ok {
			return "", ""
		}
		addr := ""
		if prober != nil {
			addr = prober.Address(rt)
		}
		return names.Label(rt), addr
	}, nil
}

func statusRows() int {
	argv := tmuxcmd.StatusLines()
	out, err := exec.Command(argv[0], argv[1:]...).Output()
	if err != nil {
		return 0
	}
	return tmuxcmd.ParseStatusLines(string(out))
}

func wheelLines() int {
	modeKeys := ""
	if argv := tmuxcmd.ModeKeys(); true {
		if out, err := exec.Command(argv[0], argv[1:]...).Output(); err == nil {
			modeKeys = string(out)
		}
	}
	argv := tmuxcmd.WheelLines(tmuxcmd.CopyModeTable(modeKeys))
	out, err := exec.Command(argv[0], argv[1:]...).Output()
	if err != nil {
		return tmuxcmd.ParseWheelLines("")
	}
	return tmuxcmd.ParseWheelLines(string(out))
}

// watchTarget is the pane the watcher reads a session from: the session itself
// (its active pane) unless that is a shell and an agent runs in another window,
// in which case that pane's id. See session.AgentPane.
//
// Remembered for a moment because the watcher asks twice per poll, once for the
// screen and once for the title, and both must come off the same pane.
func watchTarget(name string) string {
	targetMu.Lock()
	if t, ok := targets[name]; ok && time.Since(t.at) < time.Second {
		targetMu.Unlock()
		return t.id
	}
	targetMu.Unlock()
	id := name
	argv := tmuxcmd.SessionPanes(name)
	if out, err := exec.Command(argv[0], argv[1:]...).Output(); err == nil {
		if ps := tmuxcmd.ParsePanes(string(out))[name]; len(ps) > 1 {
			sp := make([]session.Pane, len(ps))
			for j, p := range ps {
				sp[j] = session.Pane{Start: p.Start, PID: p.PID}
			}
			if i := session.AgentPane(session.ProcFS{}, sp); i > 0 && ps[i].ID != "" {
				id = ps[i].ID
			}
		}
	}
	targetMu.Lock()
	targets[name] = paneTarget{id: id, at: time.Now()}
	targetMu.Unlock()
	return id
}

type paneTarget struct {
	id string
	at time.Time
}

var (
	targetMu sync.Mutex
	targets  = map[string]paneTarget{}
)

// capturePane reads the visible text of the pane a session's state is read from.
func capturePane(session string) (string, error) {
	argv := tmuxcmd.CapturePane(watchTarget(session))
	out, err := exec.Command(argv[0], argv[1:]...).Output()
	if err != nil {
		return "", err
	}
	return string(out), nil
}

// paneTitle is "" when tmux cannot answer: no title says nothing about a turn.
func paneTitle(session string) string {
	argv := tmuxcmd.PaneTitle(watchTarget(session))
	out, err := exec.Command(argv[0], argv[1:]...).Output()
	if err != nil {
		return ""
	}
	return strings.TrimRight(string(out), "\n")
}

// paneState asks tmux what the client's own grouped session is showing: whether
// it is in copy-mode (the browser scrolled back into history), how far back it
// is scrolled, how much history there is behind it, and whether the program in
// the pane has taken the wheel or the alternate screen from tmux. The client
// session is the one to ask: its current window is what that browser tab
// displays.
func paneState(id int64) (tmuxcmd.PaneState, error) {
	argv := tmuxcmd.PaneMode(tmuxcmd.ClientName(id))
	out, err := exec.Command(argv[0], argv[1:]...).Output()
	if err != nil {
		return tmuxcmd.PaneState{}, err
	}
	return tmuxcmd.ParsePaneMode(string(out)), nil
}

// scrollTo puts this client's pane at back lines from the live end.
//
// The delta is worked out here rather than in the page, and against a reading
// taken now: the page asks for a place ("put me 400 lines back"), because its
// own picture of where the pane is can be a poll old and a delta computed from
// a stale position lands somewhere else. A pane that has scrolled under the
// finger — a second client on the shared pane, the page's own glide — is then
// simply corrected by the next drag rather than compounded.
func scrollTo(id int64, back int) error {
	session := tmuxcmd.ClientName(id)
	argv := tmuxcmd.PaneMode(session)
	out, err := exec.Command(argv[0], argv[1:]...).Output()
	if err != nil {
		return err
	}
	st := tmuxcmd.ParsePaneMode(string(out))
	if back > st.History {
		back = st.History
	}
	if back == st.Back {
		return nil
	}
	argv = tmuxcmd.ScrollHistory(session, back-st.Back)
	return exec.Command(argv[0], argv[1:]...).Run()
}

// capture reads this client's pane — the history behind the screen as well as
// the screen — for the frozen copy text is selected from on a phone.
//
// It is read here rather than in the page because the page has nothing to read:
// tmux repaints its pane instead of letting lines scroll off it, so the terminal
// in the browser sits at the top of an empty buffer however much output has gone
// past. The copy window was one screen tall and could not be scrolled at all.
func capture(id int64, lines int) (string, error) {
	argv := tmuxcmd.CaptureHistory(tmuxcmd.ClientName(id), lines)
	out, err := exec.Command(argv[0], argv[1:]...).Output()
	if err != nil {
		return "", err
	}
	return string(out), nil
}

// leaveMode takes this client's pane out of copy-mode. tmux refuses with a
// message when the pane is not in one, which is exactly the case a page acting
// on a picture one poll old runs into — the error is returned and logged, and
// nothing is typed into the program.
func leaveMode(id int64) error {
	argv := tmuxcmd.CancelMode(tmuxcmd.ClientName(id))
	return exec.Command(argv[0], argv[1:]...).Run()
}

// listSessions runs `tmux list-sessions`. With no server running tmux
// exits non-zero and prints nothing to stdout; that is not an error here,
// just an empty list, so the parse result is returned regardless.
func listSessions() ([]tmuxcmd.Session, error) {
	all, err := listAllSessions()
	if err != nil {
		return nil, err
	}
	var visible []tmuxcmd.Session
	for _, s := range all {
		if !tmuxcmd.IsClientSession(s.Name) {
			visible = append(visible, s)
		}
	}
	return visible, nil
}

// listAllSessions is the same list with this server's own client sessions still
// in it. Everything the page is shown goes through listSessions above, which
// takes them out; the one caller that needs them is the one closing a session,
// because a client session is what keeps that session's window — and the process
// in it — alive after the session itself is gone. See tmuxcmd.ClientsHolding.
func listAllSessions() ([]tmuxcmd.Session, error) {
	argv := tmuxcmd.ListSessions()
	out, _ := exec.Command(argv[0], argv[1:]...).Output()
	return tmuxcmd.ParseSessions(string(out)), nil
}

// sessionLister is the list the page gets: the same sessions, with each pane's
// directory shortened to what a drawer row can carry.
//
// Shortened here and not in the page because the two paths it is measured
// against are the host's: the projects root and the home directory. /api/dirs
// tells the page what the root is *called*, never where it is — and a page
// guessing at that would print a path that is wrong in a way nobody could see.
//
// The raw listSessions stays for the callers that check a name against what
// exists; none of them cares where a pane is.
func sessionLister(cfg config.Config, buttons *session.Buttons) func() ([]tmuxcmd.Session, error) {
	root, on, err := cfg.SessionDir()
	if err != nil || !on {
		// No projects root on this host: a path still shortens against $HOME.
		root = ""
	}
	home, _ := os.UserHomeDir()
	return func() ([]tmuxcmd.Session, error) {
		list, err := listSessions()
		if err != nil {
			return nil, err
		}
		var btns []session.Custom
		if buttons != nil {
			btns = buttons.List()
		}
		// Every pane, for the sessions with more than one window: an agent can
		// stand behind the active one (see session.SessionKind). One call for
		// the whole list, and none when no session has a second window.
		var panes map[string][]tmuxcmd.Pane
		for _, s := range list {
			if s.Windows > 1 {
				argv := tmuxcmd.ListPanes()
				out, _ := exec.Command(argv[0], argv[1:]...).Output()
				panes = tmuxcmd.ParsePanes(string(out))
				break
			}
		}
		for i := range list {
			procs := session.ProcFS{}
			capture := list[i].Name
			if ps := panes[list[i].Name]; len(ps) > 1 {
				sp := make([]session.Pane, len(ps))
				for j, p := range ps {
					sp[j] = session.Pane{Start: p.Start, PID: p.PID}
				}
				agent := session.AgentPane(procs, sp)
				if ps[agent].ID != "" {
					capture = ps[agent].ID
				}
				list[i].Kind = session.SessionKind(btns, procs, list[i].Kind, sp)
			} else {
				list[i].Kind = session.LiveKind(btns, procs, list[i].Kind, list[i].Start, list[i].PanePID)
			}
			// /model changes Claude Code inside the same process: the wrapper and
			// pane_start_command still say GLM after the footer says DeepSeek.
			// Read that footer only for the buttons that can switch this way.
			if session.ModelAwareKind(btns, list[i].Kind) {
				argv := tmuxcmd.CapturePane(capture)
				out, _ := exec.Command(argv[0], argv[1:]...).Output()
				list[i].Kind = session.MatchModelKind(btns, list[i].Kind, string(out))
			}
			list[i].Project = session.PaneProject(root, home, list[i].Dir, list[i].StartDir,
				session.RelayDir(procs, list[i].PanePID),
				session.NameDir(root, list[i].Name))
			list[i].Dir = session.ShortDir(root, home, list[i].Dir)
		}
		return list, nil
	}
}

// peersOf hands the configured hosts to the server in its own type: the server
// package does not read the configuration, it is handed what it serves.
func peersOf(cfg config.Config) []server.Peer {
	var out []server.Peer
	for _, p := range cfg.Peers {
		out = append(out, server.Peer{Name: p.Name, URL: p.URL, Direct: p.Direct})
	}
	return out
}
