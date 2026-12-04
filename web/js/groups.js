// Tabs of one project, folded into one tab (a setting, #tab-groups).
//
// The project is read off where the pane is, not off the name. Names were the
// first guess and the owner's own strip refutes it: `xnt-lr-845` and
// `xnt-lr-tdebt-527` are sessions in ~/work/exante beside one called `exante`,
// and nothing in their names says so. The server already hands the directory
// over (`dir`, shortened against the projects root by `session.ShortDir`), so
// the project is its first segment.

// projectOf answers which project a session is in, or '' for one the server
// gave no directory for — that one stands alone, since a guess here would put a
// tab where nobody would look for it.
//
// `dir` comes in three shapes (see ShortDir): relative to the projects root
// (`pockterm/web` → `pockterm`; the root itself arrives as its own base name),
// under home (`~/notes/x` → `~/notes`), or absolute, which is kept whole — a
// first segment of `/` would put every such session in one group called `tmp`.
// When the pane is in a git worktree outside its repository (`yarr-any-order`,
// `ana-wt/belt`), the server also sends `project` from its `.git` file, since
// the folder name alone cannot name `yarr` or `anabasis`.
//
// A session of another host (`host`, see js/hosts.js) is in that host's copy of
// the project, and it is the same project: `anabasis` here, `anabasis-t-dock@s8`
// and `anabasis@a6` are one group (owner, 2026-12-01: «группируем вкладки одного
// проекта на разных машинах»; until then each host had a group of its own, and
// the strip carried three anabasis tabs). The rows in the list keep `@host`, so
// which machine a tap goes to is still said. Home and absolute paths are not
// projects — `~` here and `~` on s8 have nothing in common — so they keep the host.
// Имя тоже называет проект — когда каталог его не называет. С 04.12 вкладки
// работы devops зовутся `dev-<тема>` (`dev-studio`, `dev-gweb`) и стоят в
// каталогах разных проектов — Студия в `RPi5`, шлюз в worktree devops, — а в
// группе должны быть devops (слово владельца 04.12: «надо чтоб и по имени тоже
// группировало»). Поэтому имя решает раньше каталога, а не после него: иначе
// правило не решает ничего — каталог есть всегда. Хост к ключу не приписывается:
// проект один на всех машинах, как у anabasis.
const NAME_PROJECTS = [[/^dev-/, 'devops']];

function nameProject(name) {
  const base = String(name || '').split('@')[0];
  const hit = NAME_PROJECTS.find(([re]) => re.test(base));
  return hit ? hit[1] : '';
}

export function projectOf(s) {
  const named = nameProject(s && s.name);
  if (named) return named;
  const key = dirProject((s && (s.project || s.dir)) || '');
  if (!key || !s.host) return key;
  return key.startsWith('~') || key.startsWith('/') ? `${key}@${s.host}` : key;
}

function dirProject(dir) {
  if (!dir) return '';
  if (dir.startsWith('/')) return dir;
  if (dir === '~') return dir;
  if (dir.startsWith('~/')) return '~/' + dir.slice(2).split('/')[0].replace(/-wt$/, '');
  return dir.split('/')[0].replace(/-wt$/, '');
}

// groupSessions lays the strip out: one item per tab, in the order the sessions
// came in. A group stands where its first member stood, which is the owner's
// order — a carried tab is saved as a run of names, so the run stays together.
// A project with one session is a plain tab: a group of one is a tap that opens a
// list with the tab already in it.
export function groupSessions(sessions) {
  const items = [];
  const at = new Map();
  for (const s of sessions) {
    const key = projectOf(s);
    if (key && at.has(key)) {
      at.get(key).sessions.push(s);
      continue;
    }
    const item = { key, sessions: [s] };
    if (key) at.set(key, item);
    items.push(item);
  }
  for (const it of items) it.group = it.sessions.length > 1;
  return items;
}

// What a tab answers about a session, which a group has to answer for all of
// its members at once: the state as one value, the background as sums.
//
// The state is the most urgent of the members', in the order a person would want
// to be told: a question first (it is waiting for somebody), then work going on,
// then a finish. A group that is green while one of its tabs asks would hide the
// one thing the strip exists to show.
const URGENCY = ['asking', 'error', 'working', 'done'];

export function groupState(sessions) {
  for (const st of URGENCY) {
    if (sessions.some((s) => s.state === st)) return st;
  }
  return '';
}

// Summed rather than collected: the plates and the heads already read a number,
// so the group's tab draws exactly what one tab with all of that running would.
const SUMMED = ['shells', 'monitors', 'agents', 'workflows'];

export function groupBackground(sessions) {
  const sum = {};
  for (const f of SUMMED) sum[f] = sessions.reduce((n, s) => n + (s[f] || 0), 0);
  return sum;
}

// The strip's signature: what, if it changed, means the row has to be rebuilt
// rather than repainted. Names alone while the tabs stand apart, and the groups
// as well when they are folded — a session moving into a project is a tab that
// disappears.
//
// Folded, the names are taken in the order the strip draws them — a group's
// tabs together where the first of them stands. A group across hosts gathers
// tabs that need not stand together in the merged list (each host keeps its own
// order, see mergeLists), and the same folded row is the same strip whichever
// way they arrive: comparing the raw order rebuilt it for nothing.
export function stripSignature(sessions, grouped) {
  if (!grouped) return sessions.map((s) => s.name).join('\u0000');
  const items = groupSessions(sessions);
  const names = items.flatMap((it) => it.sessions.map((s) => s.name)).join('\u0000');
  const shape = items
    .map((it) => (it.group ? `${it.key}\u0002${it.sessions.length}` : ''))
    .join('\u0003');
  return `${names}\u0001${shape}`;
}

// The drawer's rows: a project's sessions collapsed into one row, which opens to
// show the others under it. That row is named as the project ("только там имя
// проекта пусть будет отображаться а не вкладка", 2026-10-29), and where a session
// is named after it — `exante` over the `xnt-lr-*` it starts, `anabasis` over
// `anabasis-t-*` — that session *is* the row: a head named `anabasis` with a row
// `anabasis` under it was one thing twice ("лишняя сущность"). A project with
// no such session is led by its first session (2026-11-30; it had a head that
// was not a session). The row stands where the first of the project stood. A numbered one (`contellect-2@s8`,
// left once `contellect` was closed) is the project's session as well: without
// it the drawer drew a head "7 вкладок" over it where `anabasis` had a row.
//
// Each row is one of:
// - a session that stands alone — `s`, `child: ''`;
// - a session that is its project's row — `s`, `parent` (the project), `members`;
// - a session under one of those — `s`, `child` (the project).
// `members` is every session of the project, the row's own included: what the
// collapsed row sums.
export function groupRows(sessions) {
  const rows = [];
  for (const it of groupSessions(sessions)) {
    if (!it.group) {
      rows.push({ s: it.sessions[0], child: '' });
      continue;
    }
    const members = it.sessions.map((s) => s.name);
    // With no session named after the project the first one is the row: a head
    // that is not a session had neither the pencil nor the cross (owner,
    // 2026-11-30: «верхняя вкладка в группе это обычная вкладка с
    // редактированием и крестом закрытия а не название группы»).
    const name = projectMember(members, it.key) || members[0];
    const own = it.sessions.find((s) => s.name === name);
    rows.push({ s: own, child: '', parent: it.key, members });
    for (const s of it.sessions) {
      if (s !== own) rows.push({ s, child: it.key });
    }
  }
  return rows;
}

// groupMember(members, key, picked) → the member whose kind a folded tab or
// head row wears: the one chosen in it (`picked`), else the session named
// after the project (`contellect`, or `contellect-2` once the first was
// closed), else the first member.
export function groupMember(members, key, picked) {
  if (!members || !members.length) return '';
  if (picked && members.includes(picked)) return picked;
  return projectMember(members, key) || members[0];
}

// projectMember(members, key) → the session named after the project: the exact
// name first, this host's before another's (`contellect`, then `contellect@s8`),
// else a numbered one (`contellect-2@s8`); '' when there is none. A key that
// carries a host (`~/notes@s8`, see projectOf) matches on that host alone.
export function projectMember(members, key) {
  if (!members || !members.length) return '';
  const base = String(key || '').split('/').pop();
  if (!base) return '';
  const exact = members.find((n) => n === base);
  if (exact) return exact;
  const at = base.lastIndexOf('@');
  const proj = at > 0 ? base.slice(0, at) : base;
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const host = at > 0 ? esc(base.slice(at)) : '(?:@[^@]+)?';
  const named = new RegExp(`^${esc(proj)}${host}$`);
  const num = new RegExp(`^${esc(proj)}-\\d+${host}$`);
  return members.find((n) => named.test(n)) || members.find((n) => num.test(n)) || '';
}
