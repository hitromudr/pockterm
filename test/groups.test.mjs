import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectOf, groupSessions, groupState, groupBackground, stripSignature, groupRows, groupMember } from '../web/js/groups.js';

test('the project is the first segment of where the pane is', () => {
  assert.equal(projectOf({ dir: 'pockterm' }), 'pockterm');
  assert.equal(projectOf({ dir: 'pockterm/web/js' }), 'pockterm');
  // Sibling worktree directories (<project>-wt/<branch>) belong to <project>,
  // and any other git worktree carries the repository's own project from the
  // server (`yarr-any-order` → `yarr`, `ana-wt/belt` → `anabasis`).
  assert.equal(projectOf({ dir: 'contellect-wt/layers' }), 'contellect');
  assert.equal(projectOf({ dir: '~/contellect-wt/repo-layers' }), '~/contellect');
  assert.equal(projectOf({ dir: 'yarr-any-order', project: 'yarr' }), 'yarr');
  assert.equal(projectOf({ dir: 'ana-wt/belt', project: 'anabasis' }), 'anabasis');
  // A project folder is the same project on every host (owner, 2026-12-01:
  // «группируем вкладки одного проекта на разных машинах»); home and absolute
  // paths are not projects, so they stay apart per host.
  assert.equal(projectOf({ dir: 'yarr-any-order', project: 'yarr', host: 'ser8' }), 'yarr');
  assert.equal(projectOf({ dir: 'anabasis/src', host: 's8' }), 'anabasis');
  assert.equal(projectOf({ dir: '~/notes/x', host: 's8' }), '~/notes@s8');
  assert.equal(projectOf({ dir: '~', host: 's8' }), '~@s8');
  assert.equal(projectOf({ dir: '/tmp/a', host: 's8' }), '/tmp/a@s8');
  assert.equal(projectOf({ dir: '~/notes/x' }), '~/notes');
  assert.equal(projectOf({ dir: '~' }), '~');
  // Absolute is kept whole: a first segment would make one group of all of /tmp.
  assert.equal(projectOf({ dir: '/tmp/a' }), '/tmp/a');
  assert.equal(projectOf({ dir: '' }), '');
  assert.equal(projectOf({}), '');
});

// The owner's own strip on 2026-10-29: the names do not say which project, the
// directories do.
const strip = [
  { name: 'exante', dir: 'exante' },
  { name: 'anabasis', dir: 'anabasis' },
  { name: 'xnt-lr-845', dir: 'exante' },
  { name: 'pockterm', dir: 'pockterm' },
  { name: 'anabasis-t-dozer', dir: 'anabasis/src' },
  { name: 'xnt-lr-tdebt-527', dir: 'exante' },
  { name: 'loose' },
];

test('sessions of one project fold into the place of the first of them', () => {
  const items = groupSessions(strip);
  assert.deepEqual(items.map((it) => [it.key, it.group, it.sessions.map((s) => s.name)]), [
    ['exante', true, ['exante', 'xnt-lr-845', 'xnt-lr-tdebt-527']],
    ['anabasis', true, ['anabasis', 'anabasis-t-dozer']],
    ['pockterm', false, ['pockterm']],
    ['', false, ['loose']],
  ]);
});

test('sessions with no directory never fold together', () => {
  const items = groupSessions([{ name: 'a' }, { name: 'b' }]);
  assert.equal(items.length, 2);
  assert.ok(items.every((it) => !it.group));
});

test('a group says the most urgent state of its tabs', () => {
  assert.equal(groupState([{ state: 'done' }, { state: 'asking' }, { state: 'error' }, { state: 'working' }]), 'asking');
  assert.equal(groupState([{ state: 'done' }, { state: 'error' }, { state: 'working' }]), 'error');
  assert.equal(groupState([{ state: 'done' }, { state: 'working' }]), 'working');
  assert.equal(groupState([{ state: 'done' }, {}]), 'done');
  assert.equal(groupState([{}, { state: '' }]), '');
});

test('a group carries the sum of what runs in its tabs', () => {
  assert.deepEqual(groupBackground([
    { shells: 1, monitors: 2 },
    { shells: 2, agents: 3, workflows: 1 },
    {},
  ]), { shells: 3, monitors: 2, agents: 3, workflows: 1 });
});

test('a session moving into a project changes the signature only when folded', () => {
  const before = [{ name: 'a', dir: 'x' }, { name: 'b', dir: 'y' }];
  const after = [{ name: 'a', dir: 'x' }, { name: 'b', dir: 'x/sub' }];
  assert.equal(stripSignature(before, false), stripSignature(after, false));
  assert.notEqual(stripSignature(before, true), stripSignature(after, true));
  // A cd inside one project is not a new row.
  const inside = [{ name: 'a', dir: 'x' }, { name: 'b', dir: 'x/other' }];
  assert.equal(stripSignature(after, true), stripSignature(inside, true));
});

const shown = (rows) => rows.map((r) => {
  if (r.head) return `[${r.head}]`;
  if (r.parent) return `[${r.s.name}]`;
  return r.child ? `  ${r.s.name}` : r.s.name;
});

test('the drawer folds a project into the session named after it', () => {
  // "лишняя сущность": a head named exante with a row exante under it is one
  // thing twice, so the session is the head.
  const rows = groupRows(strip);
  assert.deepEqual(shown(rows), [
    '[exante]', '  xnt-lr-845', '  xnt-lr-tdebt-527',
    '[anabasis]', '  anabasis-t-dozer',
    'pockterm',
    'loose',
  ]);
  assert.equal(rows[0].parent, 'exante');
  assert.equal(rows[0].s.name, 'exante');
  assert.deepEqual(rows[0].members, ['exante', 'xnt-lr-845', 'xnt-lr-tdebt-527']);
});

test('a project with no session named after it is led by its first session', () => {
  // anabasis@a6 held only anabasis-t-* and the drawer drew a head "4 вкладки"
  // with no pencil and no cross (2026-11-30): the owner wants a tab there.
  const rows = groupRows([
    { name: 'one', dir: 'x' }, { name: 'other', dir: 'y' }, { name: 'two', dir: 'x/a' },
  ]);
  assert.deepEqual(shown(rows), ['[one]', '  two', 'other']);
  assert.equal(rows[0].s.name, 'one');
  assert.equal(rows[0].parent, 'x');
  assert.ok(rows.every((r) => !r.head));
  assert.deepEqual(rows[0].members, ['one', 'two']);
  // The session named after it leads its rows even when it is not first.
  assert.deepEqual(shown(groupRows([{ name: 'x-1', dir: 'x' }, { name: 'x', dir: 'x' }])), ['[x]', '  x-1']);
});

test('a numbered session named after the project is its row, as the exact name is', () => {
  // contellect was closed, contellect-2@s8 stayed beside the con-* workers: the
  // drawer drew a head "7 вкладок" over it, while anabasis@s8 was its own row.
  const rows = groupRows([
    { name: 'con-glm@s8', dir: 'contellect-wt/glm', host: 's8' },
    { name: 'contellect-2@s8', dir: 'contellect', host: 's8' },
    { name: 'con-audit@s8', dir: 'contellect-wt/audit', host: 's8' },
  ]);
  assert.deepEqual(shown(rows), ['[contellect-2@s8]', '  con-glm@s8', '  con-audit@s8']);
  assert.equal(rows[0].parent, 'contellect');
  assert.deepEqual(rows[0].members, ['con-glm@s8', 'contellect-2@s8', 'con-audit@s8']);
  // The exact name wins over a numbered one.
  assert.deepEqual(shown(groupRows([{ name: 'x-2', dir: 'x' }, { name: 'x', dir: 'x' }])), ['[x]', '  x-2']);
});

test('a group wears the mark of its chosen tab, its project tab (numbered included), or its first tab', () => {
  const members = ['con-audit@s8', 'con-bench@s8', 'con-clean@s8', 'con-split@s8', 'contellect-2@s8'];
  // Nothing visited yet, and contellect was closed leaving contellect-2@s8 beside
  // the con-* workers: contellect-2@s8 is the project's own session.
  assert.equal(groupMember(members, 'contellect', ''), 'contellect-2@s8');
  assert.equal(groupMember(members, 'contellect', 'con-bench@s8'), 'con-bench@s8');
  assert.equal(groupMember(['alpha-2', 'alpha', 'xnt-1'], 'alpha', ''), 'alpha');
  assert.equal(groupMember(['xnt-1', 'xnt-2'], 'exante', ''), 'xnt-1');
});

// The owner's strip on 2026-12-01: anabasis tabs on this host, on s8 and on a6
// stood as three folded tabs, contellect on two. One project, one tab.
const fleet = [
  { name: 'anabasis-t-gate', dir: 'ana-wt/gate', project: 'anabasis' },
  { name: 'pockterm', dir: 'pockterm' },
  { name: 'contellect@s8', dir: 'contellect', host: 's8' },
  { name: 'anabasis-t-dock@s8', dir: 'anabasis', host: 's8' },
  { name: 'con-audit@s8', dir: 'contellect-wt/audit', host: 's8' },
  { name: 'anabasis@a6', dir: 'anabasis', host: 'a6' },
  { name: 'notes@s8', dir: '~/notes', host: 's8' },
  { name: 'notes', dir: '~/notes' },
];

test('tabs of one project on different hosts fold into one', () => {
  const items = groupSessions(fleet);
  assert.deepEqual(items.map((it) => [it.key, it.group, it.sessions.map((s) => s.name)]), [
    ['anabasis', true, ['anabasis-t-gate', 'anabasis-t-dock@s8', 'anabasis@a6']],
    ['pockterm', false, ['pockterm']],
    ['contellect', true, ['contellect@s8', 'con-audit@s8']],
    ['~/notes@s8', false, ['notes@s8']],
    ['~/notes', false, ['notes']],
  ]);
});

test('the session named after the project leads it whichever host it is on', () => {
  assert.deepEqual(shown(groupRows(fleet)), [
    '[anabasis@a6]', '  anabasis-t-gate', '  anabasis-t-dock@s8',
    'pockterm',
    '[contellect@s8]', '  con-audit@s8',
    'notes@s8',
    'notes',
  ]);
  // This host's own copy first, then the exact name anywhere, then a numbered one.
  assert.equal(groupMember(['x-2', 'x@s8', 'x'], 'x', ''), 'x');
  assert.equal(groupMember(['x-2', 'x@s8'], 'x', ''), 'x@s8');
  assert.equal(groupMember(['y', 'x-3@a6'], 'x', ''), 'x-3@a6');
  // A suffix is a host only after the name: `xy@s8` is not `x`.
  assert.equal(groupMember(['xy@s8', 'z'], 'x', ''), 'xy@s8');
  assert.equal(groupMember(['z', 'xy@s8'], 'x', ''), 'z');
});

test('a folded row is one strip whichever order its hosts list its tabs in', () => {
  // A group across hosts gathers tabs that stand apart in the merged list; the
  // folded row is the same either way, and a rebuild would take the keyboard.
  const polled = [
    { name: 'a', dir: 'x' }, { name: 'b', dir: 'y' }, { name: 'c@s8', dir: 'x', host: 's8' },
  ];
  const saved = [polled[0], polled[2], polled[1]];
  assert.equal(stripSignature(polled, true), stripSignature(saved, true));
  assert.notEqual(stripSignature(polled, false), stripSignature(saved, false));
});

// Имя называет проект там, где его не называет каталог (слово владельца 04.12:
// «надо чтоб и по имени тоже группировало»): вкладки dev-<тема> — работа
// devops, где бы их каталог ни лежал.
test('a dev- tab is the devops project whatever its directory says', () => {
  assert.equal(projectOf({ name: 'dev-studio', dir: 'RPi5' }), 'devops');
  assert.equal(projectOf({ name: 'dev-gweb', dir: '~/wt/devops-gweb', project: 'devops' }), 'devops');
  assert.equal(projectOf({ name: 'dev-kimi', dir: '/home/dms/wt/x', host: 's8' }), 'devops');
  // The far side's name carries its host; it is the same project.
  assert.equal(projectOf({ name: 'dev-studio@s8', dir: 'RPi5', host: 's8' }), 'devops');
  // Names that only start like it are read off their directory, as before.
  assert.equal(projectOf({ name: 'devops', dir: 'devops' }), 'devops');
  assert.equal(projectOf({ name: 'developers', dir: 'notes' }), 'notes');
});

test('the strip folds a dev- tab into devops', () => {
  const items = groupSessions([
    { name: 'devops', dir: 'devops' },
    { name: 'dev-studio', dir: 'RPi5' },
    { name: 'qa-2', dir: 'qa' },
  ]);
  assert.deepEqual(items.map((it) => [it.key, it.sessions.map((s) => s.name)]),
    [['devops', ['devops', 'dev-studio']], ['qa', ['qa-2']]]);
  // The folded row is the session named after the project, as for any group.
  const rows = groupRows([
    { name: 'devops', dir: 'devops' },
    { name: 'dev-studio', dir: 'RPi5' },
  ]);
  assert.deepEqual(rows.map((r) => [r.s.name, r.child, r.parent]),
    [['devops', '', 'devops'], ['dev-studio', 'devops', undefined]]);
});
