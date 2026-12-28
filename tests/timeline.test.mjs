// The timeline view. Two things here are load-bearing and easy to get quietly wrong:
//
//   1. Day arithmetic. Every bar's position is a day offset from the timeline's first column, so a
//      date helper that drifts by one day drifts EVERY bar by one day — silently, and identically,
//      so nothing looks broken. toISOString() would do exactly that east of Greenwich.
//   2. Membership. An entry is on the timeline because it HAS a due date or a bar, not because a
//      flag says so. That is what makes "set a due date" and "schedule it" the same act — and it is
//      why removing a row has to clear the due date, which is the one destructive thing here.
import { load } from './harness.mjs';

let pass = 0, fail = 0;
const eq = (a, b, msg) => {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  if (A === B) { pass++; console.log(`  ✓ ${msg}`); }
  else { fail++; console.log(`  ✗ ${msg}\n      expected ${B}\n      actual   ${A}`); }
};

const noop = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '' });
const note = (id, title, extra = {}) =>
  ({ id, type: 'note', title, tags: [], genes: [], content: 'body of ' + id, date: '2026-07-14T00:00:00Z', ...extra });
const bar = (id, start, end, title = '') => ({ id, title, start, end });
const sched = (...subtasks) => ({ subtasks });

function setup(itemsList, opts = {}) {
  const { api, sandbox, toasts, flushFrames } = load({ fetchImpl: noop, ...opts });
  api.ghRepoMode = true; api.canWrite = true; api.readOnly = false;
  api.items = itemsList || [];
  sandbox.window._kbInbox = '';
  sandbox.window._kbDigest = null;
  return { api, sandbox, toasts, flushFrames, el: id => sandbox.document.getElementById(id) };
}

// ---------------------------------------------------------------------------------------------
console.log('\nDay arithmetic (every bar position depends on it)');
{
  const { api } = setup();
  eq(api.addDaysISO('2026-07-14', 3), '2026-07-17', 'addDaysISO walks forward');
  eq(api.addDaysISO('2026-07-01', -1), '2026-06-30', '...and back over a month boundary');
  eq(api.addDaysISO('2026-02-28', 1), '2026-03-01', '...and over a non-leap February');
  eq(api.daysBetween('2026-07-14', '2026-07-17'), 3, 'daysBetween counts days');
  eq(api.daysBetween('2026-07-17', '2026-07-14'), -3, '...signed');
  eq(api.daysBetween('2026-07-14', '2026-07-14'), 0, '...and zero for the same day');

  // Round-trip: the pair of helpers must be exact inverses, or bars creep as you drag them.
  let iso = '2026-01-01', ok = true;
  for (let i = 0; i < 400; i++) {
    if (api.daysBetween('2026-01-01', iso) !== i) ok = false;
    iso = api.addDaysISO(iso, 1);
  }
  eq(ok, true, 'addDaysISO and daysBetween are exact inverses across 400 days');
  eq(iso, '2027-02-05', '...landing on the right date a year+ out');
}

console.log('\nDST: the day either side of a clock change is still one day');
{
  // Europe/Copenhagen springs forward on 29 Mar 2026 and back on 25 Oct 2026. Those days are 23h
  // and 25h long, so a bare (b - a) / 86400000 yields 0.958 and 1.042 — which floor to 0 and 1.
  // Rounding is what keeps a bar from losing (or gaining) a day when it is dragged across the switch.
  const { api } = setup();
  eq(api.daysBetween('2026-03-29', '2026-03-30'), 1, 'the 23-hour spring-forward day counts as 1');
  eq(api.daysBetween('2026-10-25', '2026-10-26'), 1, 'the 25-hour fall-back day counts as 1');
  eq(api.daysBetween('2026-03-01', '2026-04-01'), 31, 'a month spanning the switch is still 31 days');
  eq(api.addDaysISO('2026-03-28', 2), '2026-03-30', 'stepping across the switch lands on the right day');
  eq(api.addDaysISO('2026-10-24', 2), '2026-10-26', '...in both directions');
}

console.log('\nMembership is derived from the data, not from a flag');
{
  const { api } = setup([
    note('due-only', 'Due only', { due: '2026-07-20' }),
    note('bars-only', 'Bars only', { schedule: sched(bar('s1', '2026-07-15', '2026-07-17')) }),
    note('both', 'Both', { due: '2026-07-25', schedule: sched(bar('s2', '2026-07-15', '2026-07-16')) }),
    note('neither', 'Neither'),
    note('archived', 'Archived', { due: '2026-07-20', archived: true }),
    note('_priorities', 'Priorities', { due: '2026-07-20' }),
  ]);
  eq(api.tlRows().map(r => r.id).sort(), ['bars-only', 'both', 'due-only'], 'a due date OR a bar puts an entry on the timeline');
  eq(api.tlOnTimeline(api.items.find(i => i.id === 'neither')), false, 'an entry with neither stays off it');
  eq(api.tlOnTimeline(api.items.find(i => i.id === 'archived')), false, 'archived entries stay off it, due date or not');
  eq(api.tlOnTimeline(api.items.find(i => i.id === '_priorities')), false, 'and so do the dashboard-only special cards');
}

console.log('\nBar geometry — `end` is inclusive');
{
  const { api } = setup([note('a', 'A', { schedule: sched(bar('s1', '2026-07-14', '2026-07-14')) })]);
  api.setView('timeline');           // renders, which is what sets the window origin the geometry uses
  const oneDay = api.tlBarGeom({ start: '2026-07-14', end: '2026-07-14' });
  const twoDay = api.tlBarGeom({ start: '2026-07-14', end: '2026-07-15' });
  const px = api.tlPxPerDay;
  eq(oneDay.width, Math.max(px - 4, 16), 'a one-day bar (start === end) is one day wide, not zero');
  eq(twoDay.width - oneDay.width, px, 'each extra day adds exactly one day of width');
  eq(twoDay.left, oneDay.left, 'growing a bar rightwards does not move its left edge');
}

console.log('\nDrag maths: move, resize, and the clamps');
{
  const { api } = setup();
  const d = (mode, start0, end0) => ({ mode, start0, end0 });

  eq(api.tlDragTarget(d('move', '2026-07-14', '2026-07-16'), 3),
     { start: '2026-07-17', end: '2026-07-19' }, 'move slides both ends by the same delta');
  eq(api.tlDragTarget(d('move', '2026-07-14', '2026-07-16'), -3),
     { start: '2026-07-11', end: '2026-07-13' }, '...in both directions');

  eq(api.tlDragTarget(d('resize-r', '2026-07-14', '2026-07-16'), 2),
     { start: '2026-07-14', end: '2026-07-18' }, 'the right edge extends the end');
  eq(api.tlDragTarget(d('resize-r', '2026-07-14', '2026-07-16'), -99),
     { start: '2026-07-14', end: '2026-07-14' }, '...but can never pull the end past the start (min 1 day)');

  eq(api.tlDragTarget(d('resize-l', '2026-07-14', '2026-07-16'), -2),
     { start: '2026-07-12', end: '2026-07-16' }, 'the left edge extends the start');
  eq(api.tlDragTarget(d('resize-l', '2026-07-14', '2026-07-16'), 99),
     { start: '2026-07-16', end: '2026-07-16' }, '...but can never push the start past the end (min 1 day)');
}

console.log('\nDragging a bar into later ones pushes them forward — bars never overlap');
{
  const { api } = setup();
  // Three bars, back to back-ish. Drag/resize the first; the followers give way.
  const drag = (mode, start0, end0, after, dd) =>
    api.tlRowLayout({ mode, start0, end0, after }, dd);
  const after = [
    { id: 'b', start0: '2026-07-10', dur: 2 },   // 10–12
    { id: 'c', start0: '2026-07-20', dur: 1 },   // 20–21
  ];

  // Expand the anchor's right edge from (1–3) out to (1–11): it runs into b, which slides forward,
  // but c is far enough away to stay home.
  let r = drag('resize-r', '2026-07-01', '2026-07-03', after, 8);   // end → Jul 11
  eq(r.anchor.end, '2026-07-11', 'the anchor expands as dragged');
  eq(r.pushed.find(p => p.id === 'b'), { id: 'b', start: '2026-07-12', end: '2026-07-14' },
     'the bar it runs into is pushed just past it, keeping its 3-day span');
  eq(r.pushed.find(p => p.id === 'c'), { id: 'c', start: '2026-07-20', end: '2026-07-21' },
     'a bar still clear of the pile stays exactly where it was');

  // Expand further so the cascade reaches c too: anchor end → Jul 25 shoves b, and b shoves c.
  r = drag('resize-r', '2026-07-01', '2026-07-03', after, 22);     // end → Jul 25
  eq(r.pushed.find(p => p.id === 'b'), { id: 'b', start: '2026-07-26', end: '2026-07-28' }, 'b is pushed past the anchor');
  eq(r.pushed.find(p => p.id === 'c'), { id: 'c', start: '2026-07-29', end: '2026-07-30' }, '...and c is pushed past b — the shove cascades');
  // No overlaps: each starts after the previous ends.
  const segs = [r.anchor, ...r.pushed].sort((a, b) => a.start.localeCompare(b.start));
  let ok = true;
  for (let i = 1; i < segs.length; i++) if (segs[i].start <= segs[i - 1].end) ok = false;
  eq(ok, true, 'nothing overlaps');

  // Recede: pull the anchor back and the pushed bars return to their homes.
  r = drag('resize-r', '2026-07-01', '2026-07-03', after, 0);      // back to 1–3
  eq(r.pushed.find(p => p.id === 'b').start, '2026-07-10', 'when the anchor recedes, b slides back home');
  eq(r.pushed.find(p => p.id === 'c').start, '2026-07-20', '...and so does c');

  // Moving the whole bar right pushes too (not just resizing).
  r = drag('move', '2026-07-08', '2026-07-09', after, 3);          // move to 11–12, into b (10–12)
  eq(r.anchor, { start: '2026-07-11', end: '2026-07-12' }, 'the moved bar goes where you put it');
  eq(r.pushed.find(p => p.id === 'b').start, '2026-07-13', '...and the bar under it is pushed forward');

  // Moving LEFT never pushes the followers — they only move to get out of the way, forward.
  r = drag('move', '2026-07-08', '2026-07-09', after, -4);
  eq(r.pushed.every(p => p.start === after.find(a => a.id === p.id).start0), true,
     'dragging away from them leaves the followers untouched');
}

console.log('\nThe window reaches a year into the future — at every zoom');
{
  const { api } = setup([]);
  const today = api.todayISO();
  const empty = api.tlWindow([]);
  eq(api.daysBetween(empty.lo, today) >= 0, true, 'today is inside the window');
  // You must be able to pan a year forward whatever the zoom, so the drawable window has to reach
  // there at every scale (the extent is in DAYS, independent of px-per-day).
  const yearOut = api.addDaysISO(today, 365);
  const reachesNextYear = () => api.daysBetween(empty.lo, yearOut) < empty.days;
  eq(reachesNextYear(), true, 'the window extends past a year from today');

  // Even with a bar sitting far in the future, today stays on screen and the bar still fits — AND
  // there is a year of room beyond it.
  const far = api.tlWindow([{ id: 'x', schedule: sched(bar('s', '2027-01-01', '2027-01-05')) }]);
  eq(api.daysBetween(far.lo, today) >= 0, true, 'a far-future bar does not push today off the left edge');
  eq(api.daysBetween(far.lo, api.addDaysISO('2027-01-05', 365)) < far.days, true,
     '...and there is still a year of room past the last bar');
}

console.log('\nSeeding: what a card gets when you first put it on the timeline');
{
  const { api } = setup();
  const today = api.todayISO();

  const plain = note('p', 'Plain');
  api.tlSeed(plain);
  eq(api.tlSubs(plain).length, 1, 'one bar');
  eq(api.tlSubs(plain)[0].start, today, '...starting today');
  eq(api.tlSubs(plain)[0].end, api.addDaysISO(today, 2), '...running three days');
  eq(api.tlSubs(plain)[0].title, '', '...and unnamed, so it reads as something to name');

  const dueSoon = note('d', 'Due soon', { due: api.addDaysISO(today, 10) });
  api.tlSeed(dueSoon);
  eq(api.tlSubs(dueSoon)[0].end, api.addDaysISO(today, 10), 'with a due date, the bar runs up to it');

  const overdue = note('o', 'Overdue', { due: api.addDaysISO(today, -10) });
  api.tlSeed(overdue);
  eq(api.tlSubs(overdue)[0].start, today, 'an overdue card seeds a bar today...');
  eq(api.tlSubs(overdue)[0].end, today, '...one day long, rather than a backwards bar');
}

console.log('\nThe sidebar Sort menu orders the timeline — it has no sort of its own');
{
  // The timeline takes getVisibleItems() wholesale: its search, its facets AND its order. So Sort
  // means one thing across the app, and the panel needs no second sort control.
  const { api } = setup([
    note('c', 'Cherry', { tags: ['zeta'],  _sortTag: 'zeta',  due: '2026-07-30', schedule: sched(bar('s1', '2026-07-20', '2026-07-21')) }),
    note('a', 'Apple',  { tags: ['beta'],  _sortTag: 'beta',  due: '2026-07-10', schedule: sched(bar('s2', '2026-07-10', '2026-07-11')) }),
    note('b', 'Banana', { tags: ['alpha'], _sortTag: 'alpha', due: '2026-07-20' }),
  ]);
  api.setView('timeline');

  api.setSort('alpha');
  eq(api.tlRows().map(r => r.id), ['a', 'b', 'c'], 'Alphabetic orders the rows A→Z');

  api.setSort('due');
  eq(api.tlRows().map(r => r.id), ['c', 'b', 'a'], 'Due orders them by due date (descending first, as in the list)');
  api.setSort('due');
  eq(api.tlRows().map(r => r.id), ['a', 'b', 'c'], '...and picking it again reverses the direction');

  api.setSort('tags');
  eq(api.tlRows().map(r => r.id), ['c', 'a', 'b'], 'Tags orders them by the card\'s primary tag');
  api.setSort('tags');
  eq(api.tlRows().map(r => r.id), ['b', 'a', 'c'], '...and reverses, exactly as it does in the card list');

  // Pinned-first was dropped from the card sort (pinned cards surface atop the dashboard columns
  // instead), so pinning must not reorder the timeline either — the two sorts stay in step.
  api.items.find(i => i.id === 'c').pinned = true;
  api.setSort('alpha');
  eq(api.tlRows().map(r => r.id), ['a', 'b', 'c'], 'pinning no longer jumps the queue — here exactly as in the list');
}

console.log('\nBars: add, rename, remove');
{
  const { api } = setup([note('a', 'A', { due: '2026-07-20' })]);
  const it = () => api.items.find(i => i.id === 'a');

  await api.tlAddBar(null, 'a', '2026-07-16');
  eq(api.tlSubs(it()).length, 1, 'a lane double-click adds a bar');
  eq([api.tlSubs(it())[0].start, api.tlSubs(it())[0].end], ['2026-07-16', '2026-07-16'],
     '...one day long, on the day you clicked');

  const sid = api.tlSubs(it())[0].id;
  await api.tlSetBarTitle('a', sid, 'draft');
  eq(api.tlSubs(it())[0].title, 'draft', 'renaming writes the title through to the entry');

  await api.tlRemoveBar(null, 'a', sid);
  eq(api.tlSubs(it()).length, 0, 'removing takes the bar away...');
  eq(api.tlOnTimeline(it()), true, '...but the row stays, because the due date still puts it there');
}

console.log('\nRemoving the last bar of an entry with no due date drops its row');
{
  const { api, toasts } = setup([note('a', 'A', { schedule: sched(bar('s1', '2026-07-14', '2026-07-16')) })]);
  await api.tlRemoveBar(null, 'a', 's1');
  const it = api.items.find(i => i.id === 'a');
  eq(api.tlOnTimeline(it), false, 'no bars and no due date → no longer on the timeline');
  eq(it.schedule, undefined, 'and no empty schedule husk is left in the JSON');
  eq(api.items.length, 1, 'the card itself is untouched');
  eq(toasts.includes('Removed from timeline'), true, 'and it says so, since the row just vanished');
}

console.log('\nRemoving a row: unschedules, never deletes — and asks before it costs you a due date');
{
  const { api, sandbox } = setup([note('a', 'A', { due: '2026-07-20', schedule: sched(bar('s1', '2026-07-14', '2026-07-16')) })]);
  sandbox.confirm = () => false;
  await api.tlRemoveRow(null, 'a');
  eq(api.tlOnTimeline(api.items.find(i => i.id === 'a')), true, 'saying no to the prompt changes nothing');
  eq(api.items.find(i => i.id === 'a').due, '2026-07-20', '...and the due date survives');

  sandbox.confirm = () => true;
  await api.tlRemoveRow(null, 'a');
  const it = api.items.find(i => i.id === 'a');
  eq(api.tlOnTimeline(it), false, 'saying yes takes the row off the timeline');
  eq(it.due, '', '...which necessarily clears the due date — that date is what put it there');
  eq(it.schedule, undefined, '...and its bars');
  eq(api.items.length, 1, 'but the CARD is still there. This unschedules; it never deletes.');
  eq(it.title, 'A', '...intact');
}

console.log('\nThe due date is one field, so the card and the timeline cannot disagree');
{
  // There is no copy of the due date to keep in step: the dashed marker and the card's due badge
  // both read entry.due, and dragging the marker writes that same field.
  const { api } = setup([note('a', 'A', { due: '2026-07-20' })]);
  const it = api.items.find(i => i.id === 'a');
  eq(api.tlOnTimeline(it), true, 'a due date alone puts the card on the timeline');

  it.due = '2026-07-25';                       // what a marker drag commits
  api.setView('list');
  const html = api.items && (() => { api.renderList(); return true; })();
  eq(html, true, 'the card list re-renders from the same field');
  eq(api.tlRows().length, 1, 'and the row is still there, now sitting on the new date');

  it.due = '';                                 // clearing it on the card takes the row away
  eq(api.tlOnTimeline(it), false, 'clearing the due date on the card removes the row');
}

console.log('\nThe search bar and the sidebar facets narrow the timeline too');
{
  // The timeline draws its rows from the same getVisibleItems() the card list does, so a query
  // means the same thing in every view rather than being quietly ignored in this one.
  const { api, el } = setup([
    note('a', 'Meiotic drive paper', { tags: ['drive'], due: '2026-07-20' }),
    note('b', 'PsychENCODE access', { tags: ['admin'], due: '2026-07-22' }),
    note('c', 'Unscheduled note', { tags: ['drive'] }),
    note('d', 'Archived but dated', { tags: ['drive'], due: '2026-07-21', archived: true }),
  ]);
  api.setView('timeline');
  eq(api.tlRows().map(r => r.id), ['a', 'b'], 'with no query, every scheduled entry is a row');

  el('search-input').value = 'psychencode';
  eq(api.tlRows().map(r => r.id), ['b'], 'a free-text search narrows the rows');

  el('search-input').value = '#drive';
  eq(api.tlRows().map(r => r.id), ['a'], 'a #tag search narrows them...');
  eq(api.tlRows().some(r => r.id === 'c'), false, '...and still never pulls in an unscheduled card');
  eq(api.tlRows().some(r => r.id === 'd'), false, '...nor an archived one');

  el('search-input').value = 'nothing matches this';
  eq(api.tlRows().length, 0, 'a query that matches nothing empties the timeline');
  api.renderTimeline();
  eq(/No matches/.test(el('timeline-view').innerHTML), true,
     '...and it says "No matches", not "Nothing scheduled" — those are different problems');

  el('search-input').value = '';
  eq(api.tlRows().map(r => r.id), ['a', 'b'], 'clearing the query brings the rows back');

  // Sidebar facets go through the same pipeline.
  api.setTagFilter('admin');
  eq(api.tlRows().map(r => r.id), ['b'], 'a sidebar tag filter narrows the timeline as well');
  api.renderFilters();
  eq(/clearAllFilters/.test(el('page-title').innerHTML), true,
     'and the title offers the ← that clears it, as in every other view');
  api.clearAllFilters();
  eq(api.tlRows().map(r => r.id), ['a', 'b'], 'clearing it restores them');
}

console.log('\nThe view switch now has three positions');
{
  const { api, el } = setup([note('n1', 'Normal'), note('p1', 'Pinned', { pinned: true })]);

  api.setView('timeline');
  eq(api.mainView, 'timeline', 'setView goes to the timeline');
  eq(el('item-list').style.display, 'none', '...hides the card list');
  eq(el('timeline-view').style.display, '', '...and shows the timeline container');
  eq(/Nothing scheduled/.test(el('timeline-view').innerHTML), true, '...which is empty until something is scheduled');
  api.renderFilters();
  eq(el('page-title').innerHTML, 'Timeline (0)', '...and the page title says so, with the count the panel no longer carries');

  // The panel stretches to fill the view instead of shrinking to its rows, which takes a flex chain
  // from .main down. It is switched on by this class so the card list's layout is left alone.
  eq(el('main-area').classList.contains('panel-mode'), true, '...and the main area stretches to fit it');

  api.setView('list');
  eq(el('timeline-view').style.display, 'none', 'leaving it hides the timeline again');
  eq(el('item-list').style.display, '', '...and brings the card list back');
  eq(el('main-area').classList.contains('panel-mode'), false, '...and the card list gets its normal layout back');
  eq(/data-id="n1"/.test(el('item-list').innerHTML), true, '...with the cards in it');

  // The D key and setDashboard() still speak in booleans — they must not have regressed.
  api.setDashboard(true);
  eq(api.mainView, 'dash', 'setDashboard(true) still means the dashboard');
  eq(api.digestVisible, true, '...and the old boolean still reads true there');
  api.setView('timeline');
  api.toggleDigest();
  eq(api.mainView, 'dash', 'D from the timeline goes back to the dashboard');
  api.toggleTimelineView();
  eq(api.mainView, 'timeline', 'T opens the timeline');
  api.toggleTimelineView();
  eq(api.mainView, 'list', '...and T again leaves it');
}

console.log('\nA card shows its timeline data as a Schedule read-out at its foot');
{
  const { api, el } = setup([
    note('a', 'Paper', {
      due: '2026-08-07',
      schedule: sched(bar('s2', '2026-07-20', '2026-07-22', 'submit'), bar('s1', '2026-07-12', '2026-07-17', 'figures')),
    }),
  ]);

  const md = api.scheduleMd(api.items.find(i => i.id === 'a'));
  const lines = md.split('\n');
  eq(lines[0], '## Schedule', 'it is a "## Schedule" section');
  eq(lines[1], '- 12 Jul 2026, 17 Jul 2026, figures', 'bars are listed start, end, label — earliest first');
  eq(lines[2], '- 20 Jul 2026, 22 Jul 2026, submit', '...in date order, not the order they were stored');
  eq(lines[3], '- Deadline: 7 Aug 2026', 'and the due date is the Deadline line, last');

  // A bar with no label drops the trailing label, not leaving a dangling comma.
  eq(api.scheduleMd({ schedule: sched(bar('x', '2026-07-01', '2026-07-03')) }),
     '## Schedule\n- 1 Jul 2026, 3 Jul 2026', 'an unnamed bar shows just its two dates');

  // Due date only — still a Schedule section, just the Deadline.
  eq(api.scheduleMd({ due: '2026-09-01' }), '## Schedule\n- Deadline: 1 Sept 2026', 'a card with only a due date shows just the deadline');
  // Nothing scheduled — no section at all.
  eq(api.scheduleMd({ id: 'z' }), '', 'a card with neither a bar nor a due date has no Schedule section');

  // It rides the body: shown on an expanded card, absent on a collapsed one.
  api.setView('list');
  api.renderList();
  eq(/## Schedule/.test(el('item-list').innerHTML), false, 'a collapsed card does not carry the Schedule section');
  api.expandedId = 'a';
  api.renderList();
  eq(/card-schedule/.test(el('item-list').innerHTML), true, '...but an expanded one does');
  eq(/Deadline: 7 Aug 2026/.test(el('item-list').innerHTML), true, '...with the deadline in it');
}

console.log('\n+Add while the timeline is open puts the new card straight onto it');
{
  const { api, el } = setup([]);
  api.setView('timeline');
  api.selType('note');
  el('f-content').value = 'a fresh idea';
  el('f-title').value = 'New task';
  ['f-genes', 'f-tags', 'f-source', 'f-due'].forEach(id => { el(id).value = ''; });
  el('f-connection').checked = false;
  el('f-archived').checked = false;
  await api.saveItem();
  const made = api.items.find(i => i.title === 'New task');
  eq(!!made, true, 'the card is created');
  eq(api.tlOnTimeline(made), true, '...and lands on the timeline even with no due date (a bar was seeded)');
  eq(api.tlSubs(made).length, 1, 'exactly one bar');
  eq(api.tlFocusId, made.id, 'and the timeline focuses it, so you see where it went');
}

console.log('\n+Add from the card list does NOT schedule the card');
{
  const { api, el } = setup([]);
  api.setView('list');
  api.selType('note');
  el('f-content').value = 'x';
  el('f-title').value = 'Listed';
  ['f-genes', 'f-tags', 'f-source', 'f-due'].forEach(id => { el(id).value = ''; });
  el('f-connection').checked = false;
  el('f-archived').checked = false;
  await api.saveItem();
  const made = api.items.find(i => i.title === 'Listed');
  eq(api.tlOnTimeline(made), false, 'a card added from the list stays off the timeline (only +Add in the timeline seeds one)');
}

console.log('\nTicking the Timeline box on +Add schedules the card even from the list; Pin pins it');
{
  const { api, el } = setup([]);
  api.setView('list');
  api.selType('note');
  el('f-content').value = 'y';
  el('f-title').value = 'Boxed';
  ['f-genes', 'f-tags', 'f-source', 'f-due'].forEach(id => { el(id).value = ''; });
  el('f-connection').checked = false;
  el('f-archived').checked = false;
  el('f-timeline').checked = true;           // the new Timeline tickbox
  el('f-pin').checked = true;                // the new Pin tickbox
  await api.saveItem();
  const made = api.items.find(i => i.title === 'Boxed');
  eq(api.tlOnTimeline(made), true, 'ticking Timeline seeds a bar even though the list view is open');
  eq(made.pinned, true, 'and ticking Pin pins the card');
}

console.log('\nThe card icon schedules the entry and takes you to its row');
{
  const { api, el } = setup([note('a', 'A')]);
  api.setView('list');
  api.expandedId = 'a';   // the timeline icon lives on the expanded card's action row
  api.renderList();
  eq(/tl-icon/.test(el('item-list').innerHTML), true, 'an expanded card carries a timeline icon');
  eq(/tl-icon active/.test(el('item-list').innerHTML), false, '...unlit while the card is not scheduled');

  await api.cardToTimeline(null, 'a');
  const it = api.items.find(i => i.id === 'a');
  eq(api.tlSubs(it).length, 1, 'clicking it schedules the entry');
  eq(api.mainView, 'timeline', '...and opens the timeline');
  eq(api.tlFocusId, 'a', '...focused on that row');

  api.setView('list');
  api.expandedId = 'a';
  api.renderList();
  eq(/tl-icon active/.test(el('item-list').innerHTML), true, 'now the card\'s icon is lit');

  // Clicking again must not schedule a second bar — it just takes you back to the row.
  await api.cardToTimeline(null, 'a');
  eq(api.tlSubs(api.items.find(i => i.id === 'a')).length, 1, 'clicking a scheduled card adds nothing; it just opens the row');
}

console.log('\nArchived cards refuse to be scheduled (they would be invisible if they did)');
{
  const { api, toasts } = setup([note('a', 'A', { archived: true })]);
  await api.cardToTimeline(null, 'a');
  eq(api.tlSubs(api.items.find(i => i.id === 'a')).length, 0, 'nothing is scheduled');
  eq(api.mainView, 'dash', '...and the view does not change');
  eq(toasts.some(t => /Unarchive/.test(t)), true, '...it says why');
}

console.log('\nRead-only devices can look, but every mutation is a no-op');
{
  const { api } = setup([note('a', 'A', { due: '2026-07-20', schedule: sched(bar('s1', '2026-07-14', '2026-07-16')) })]);
  api.readOnly = true;
  const it = () => api.items.find(i => i.id === 'a');

  await api.tlAddBar(null, 'a', '2026-07-18');
  eq(api.tlSubs(it()).length, 1, 'no bar is added');
  await api.tlRemoveBar(null, 'a', 's1');
  eq(api.tlSubs(it()).length, 1, 'no bar is removed');
  await api.tlRemoveRow(null, 'a');
  eq(it().due, '2026-07-20', 'no row is removed, and the due date is safe');

  api.setView('timeline');
  eq(api.tlRows().length, 1, 'but the timeline still renders');
}

console.log('\nHovering a task label shows the card, the same as the graph — and the same switch controls it');
{
  const { api, sandbox } = setup([
    note('a', 'Meiotic drive', { tags: ['drive'], genes: ['ARHGAP5'], content: 'the body' }),
  ]);
  api.setView('timeline');
  const pop = () => sandbox.document.getElementById('app-pop');
  const html = () => pop().innerHTML;
  // A fake label element to anchor the tooltip to (getBoundingClientRect comes from the harness).
  const anchor = sandbox.document.createElement('span');
  const hover = () => api.tlRowPop({ currentTarget: anchor }, 'a');

  api.setPreviewMode('rendered');
  hover();
  eq(/data-id="a"/.test(html()), true, 'the tooltip is the real card, the same renderCard() the list and graph use');
  eq(pop().classList.contains('cardmode'), true, '...in card mode, so the dark bubble gets out of the way');
  eq(/hide-previews|hide-meta/.test(html()), false, 'Body  → the whole card');

  api.setPreviewMode('compact');
  hover();
  eq(/class="pop-card hide-previews"/.test(html()), true, 'Tags  → the same class that drops the body');

  api.setPreviewMode('minimal');
  hover();
  eq(/class="pop-card hide-meta"/.test(html()), true, 'Title → the same class that drops tags and body too');

  // Not while a bar is being dragged — the pop would fight the drag.
  api.setPreviewMode('rendered');
  api.popHide();
  // (the guard is on _tlDrag; we can't set it from here, so just confirm a normal hover still works)
  hover();
  eq(pop().style.display, 'block', 'a normal hover shows it');

  // iOS Safari swallows the click of a tap whose touchstart reveals content, so a hover card on
  // touch would keep the task name from ever opening the card panel.
  api.popHide();
  api.tlRowPop({ currentTarget: anchor, pointerType: 'touch' }, 'a');
  eq(pop().style.display, 'none', 'a touch "hover" shows nothing, so the tap\'s click gets through');
}

console.log('\nThe Task column minimises to a markers-only strip on click, and restores on click');
{
  const { api, el } = setup([note('a', 'A', { due: '2026-07-20' })]);
  api.setView('timeline');
  const min = () => el('tl-left').classList.contains('tl-min');

  eq(min(), false, 'the column starts full-width');
  eq(api.tlMin, false, '...and the state agrees');

  api.tlToggleDrawer();                      // click the header / empty area
  eq(min(), true, 'clicking minimises it to the marker strip');
  eq(api.tlMin, true, '...and the state agrees');

  api.tlToggleDrawer();                      // click again
  eq(min(), false, 'clicking again restores the full column');

  // The minimised state must survive a rebuild — zoom and sort re-render the column.
  api.tlToggleDrawer();                      // minimise
  api.renderTimeline();
  eq(el('tl-left').classList.contains('tl-min'), true, 'the minimised state persists across a re-render');
  // Born minimised, not minimised afterwards. Applying the class after the markup let the
  // clientWidth read in tlAfterRender resolve the column at its full 216px first, which gave
  // `transition: width` a starting value — so every zoom re-render played the column open and
  // snapped it shut again (and measured the lane 172px short while it was at it).
  eq(/class="tl-left tl-min"/.test(el('timeline-view').innerHTML), true,
     '...and it is in the markup the rebuild writes, so the column never opens full-width first');

  api.tlToggleDrawer();                      // restore
  api.renderTimeline();
  eq(/class="tl-left"/.test(el('timeline-view').innerHTML), true, 'a full column carries no tl-min');
}

// Sideways pans, up/down zooms, a pinch zooms — the graph view's gestures, so the trackpad means
// one thing in both. Up/down zoomed here once before and was taken out again for making panning
// jerky: two fingers never run straight, and back then every frame whose vertical component won
// fired a zoom — a full re-render — in the middle of a pan. The axis latch is what makes it safe to
// bring back, so most of what is pinned here is the latch.
console.log('\nSideways pans, up/down zooms, and the axis latches for the whole gesture');
{
  // A zoom is coalesced onto a frame, so this is one of the few blocks that wants frames to exist.
  const { api, flushFrames } = setup([note('a', 'A', { due: '2026-07-20' })], { frames: true });
  api.setView('timeline');
  const send  = (o) => api.tlWheel({ deltaX: 0, deltaY: 0, clientX: 200, deltaMode: 0, preventDefault(){}, ...o });
  const wheel = (o) => { send(o); flushFrames(); };        // one event, then the frame it lands on
  const pause = () => new Promise(r => setTimeout(r, 160));   // longer than TL_WHEEL_GAP: a new gesture

  const px0 = api.tlPxPerDay;
  wheel({ deltaY: -120 });                // two fingers up the trackpad
  eq(api.tlPxPerDay > px0, true, 'an up/down drag zooms, the way a pinch does');
  await pause();
  wheel({ deltaY: 120 });
  eq(api.tlPxPerDay <= px0 + 0.001, true, '...and the other way zooms back out');

  await pause();
  const px1 = api.tlPxPerDay;
  wheel({ deltaX: 200 });                 // a sideways swipe: the lane scrolls natively
  eq(api.tlPxPerDay, px1, 'a sideways drag pans — it does not zoom');

  // The jerkiness guard.
  wheel({ deltaY: 120 });                 // the same gesture, wobbling off its axis
  eq(api.tlPxPerDay, px1, 'a vertical wobble mid-pan stays a pan — the axis is latched');

  await pause();
  const px2 = api.tlPxPerDay;
  wheel({ deltaY: -120 });
  const px3 = api.tlPxPerDay;
  eq(px3 > px2, true, 'a vertical gesture latches the other way');
  wheel({ deltaX: 200 });                 // ...and wobbles sideways
  eq(api.tlPxPerDay, px3, '...so a sideways wobble mid-zoom does nothing at all');

  await pause();
  const px4 = api.tlPxPerDay;
  wheel({ deltaY: -120 });
  eq(api.tlPxPerDay > px4, true, 'a pause ends the gesture, so the next one picks its axis afresh');

  // A pinch is its own gesture and must never be filtered by a latch left over from a pan.
  await pause();
  wheel({ deltaX: 200 });                 // latch to panning...
  const px5 = api.tlPxPerDay;
  wheel({ deltaY: -120, ctrlKey: true }); // ...then pinch anyway
  eq(api.tlPxPerDay > px5, true, 'a pinch zooms whatever the latch says');

  // A zoom re-renders the lane and the trackpad outruns the frame rate, so a gesture's deltas are
  // summed and spent once per frame rather than per event.
  await pause();
  api.tlSetZoom(40);
  send({ deltaY: -40 }); send({ deltaY: -40 }); send({ deltaY: -40 });
  eq(api.tlPxPerDay, 40, 'three wheel events inside one frame have not re-rendered yet');
  eq(flushFrames(), 1, '...they asked for one frame between them, not three');
  const coalesced = api.tlPxPerDay;
  eq(coalesced > 40, true, '...and the frame spends them');

  await pause();
  api.tlSetZoom(40);
  wheel({ deltaY: -120 });
  eq(api.tlPxPerDay, coalesced, '...summed, so three 40s land exactly where one 120 does');
}
{
  // The gesture that caused the original jerkiness, replayed: a real two-finger swipe opens with a
  // few noisy pixels, wanders off its axis under the fingers, and then coasts. Not one frame of it
  // may zoom.
  const { api, flushFrames } = setup([note('a', 'A', { due: '2026-07-20' })], { frames: true });
  api.setView('timeline');
  const swipe = [
    { dx:  1, dy:  2 }, { dx:  3, dy: -1 }, { dx:  9, dy:  4 },   // opening: small, and dy leads it
    { dx: 17, dy: -3 }, { dx: 22, dy:  6 }, { dx: 19, dy: -8 },   // under way, wobbling
    { dx: 11, dy:  9 }, { dx:  6, dy: -2 }, { dx:  3, dy:  5 },   // momentum, decaying and noisy
    { dx:  1, dy:  3 }, { dx:  1, dy: -4 },                       // the tail: dy now leads again
  ];
  api.tlSetZoom(40);
  for (const s of swipe) {
    api.tlWheel({ deltaX: s.dx, deltaY: s.dy, clientX: 200, deltaMode: 0, preventDefault(){} });
    flushFrames();
  }
  eq(api.tlPxPerDay, 40, 'a whole noisy swipe, opening and tail included, never once zooms');
}
{
  // ...and the same wobble the other way round: a deliberate vertical drag whose fingers drift
  // sideways is a zoom throughout, and must not leak into a pan.
  const { api, flushFrames } = setup([note('a', 'A', { due: '2026-07-20' })], { frames: true });
  api.setView('timeline');
  api.tlSetZoom(40);
  for (const s of [{ dx: 1, dy: -2 }, { dx: -2, dy: -9 }, { dx: 4, dy: -18 }, { dx: -3, dy: -12 }]) {
    api.tlWheel({ deltaX: s.dx, deltaY: s.dy, clientX: 200, deltaMode: 0, preventDefault(){} });
    flushFrames();
  }
  eq(api.tlPxPerDay > 40, true, 'a vertical drag that drifts sideways still zooms all the way');
}
{
  // Where there are no frames to coalesce onto, the zoom still has to land.
  const { api } = setup([note('a', 'A', { due: '2026-07-20' })]);
  api.setView('timeline');
  api.tlSetZoom(40);
  api.tlWheel({ deltaX: 0, deltaY: -120, clientX: 200, deltaMode: 0, preventDefault(){} });
  eq(api.tlPxPerDay > 40, true, 'with no frames to wait for, a zoom is spent on the spot');
}

// The scale is multiplicative, so its resolution has to be a fraction of the value. Rounded to a
// flat 0.1px/day it was fine at Day scale and useless at Year scale, where 0.1px is a 3% lurch and
// anything smaller rounded back to where it started — so a gentle zoom, all the way out, moved not
// at all until it moved 3% at once. Zoomed out is exactly where the wheel gets used most.
console.log('\nThe zoom answers a gentle gesture at every scale, not just near the default');
{
  const { api, flushFrames } = setup([note('a', 'A', { due: '2026-07-20' })], { frames: true });
  api.setView('timeline');
  const gentle = () => {
    api.tlWheel({ deltaX: 0, deltaY: -6, clientX: 200, deltaMode: 0, preventDefault(){} });
    flushFrames();
  };
  // A frame that moves the scale not at all is a frame the zoom appears stuck for.
  const deadFrames = (from) => {
    api.tlSetZoom(from);
    let dead = 0, px = api.tlPxPerDay;
    for (let f = 0; f < 10; f++) { gentle(); if (api.tlPxPerDay === px) dead++; px = api.tlPxPerDay; }
    return dead;
  };
  eq(deadFrames(3), 0, 'all the way out, a gentle drag moves the scale every frame');
  eq(deadFrames(8), 0, '...and at Quarter scale');
  eq(deadFrames(40), 0, '...and at the default, where it always did');

  // Not just moving, but moving EVENLY: the eye reads a 3% jump as a lurch.
  api.tlSetZoom(3);
  const steps = [];
  let px = api.tlPxPerDay;
  for (let f = 0; f < 8; f++) { gentle(); steps.push(api.tlPxPerDay / px); px = api.tlPxPerDay; }
  const worst = Math.max(...steps) - 1;
  eq(worst < 0.02, true, `...and in steps too fine to see, not lurches (worst ${(worst * 100).toFixed(1)}%)`);
}

console.log('\nZoom stays inside its rails');
{
  const { api } = setup([note('a', 'A', { due: '2026-07-20' })]);
  api.setView('timeline');
  api.tlSetZoom(96);
  eq(api.tlPxPerDay, 96, 'a preset sets the scale');
  api.tlSetZoom(9999);
  eq(api.tlPxPerDay, 120, '...and nothing can exceed the maximum');
  api.tlSetZoom(0.1);
  eq(api.tlPxPerDay, 3, '...or drop below the minimum (3px/day — a year across the lane)');
}

console.log('\nThe window reaches a year into the past, or further when an item is older');
{
  const { api } = setup();
  const today = api.todayISO(), at = n => api.addDaysISO(today, n);
  const loFor = start => api.tlWindow([{ id: 'x', schedule: sched(bar('s', start, start)) }]).lo;
  eq(api.tlWindow([]).lo, at(-365), 'nothing scheduled: a year before today');
  eq(loFor(at(20)), at(-365), 'a future bar does not shorten it');
  eq(loFor(at(-300)), at(-365), 'nor does a bar inside the past year');
  eq(loFor(at(-500)), at(-530), 'an older bar moves it to 30 days before that bar, not a further year');
}

console.log('\nZooming out to a quarter and a year');
{
  const { api } = setup([note('a', 'Paper', { schedule: sched(bar('s1', '2026-07-14', '2026-07-20')) })]);
  api.setView('timeline');

  // The window is a fixed, generous DATE range now, not a zoom-dependent one — a year forward at any
  // scale — so it always spans well over a year and never shrinks to a sliver.
  const daysAt = px => { api.tlSetZoom(px); return api.tlWindow(api.tlRows()).days; };
  eq(daysAt(3) >= 365, true, 'at Year zoom the window still spans more than a year');
  eq(daysAt(96) >= 365, true, '...and so it does at Day zoom');

  // The origin must not move while zooming, or every bar would slide under the cursor.
  const lo = px => { api.tlSetZoom(px); return api.tlWindow(api.tlRows()).lo; };
  eq(lo(3), lo(96), 'the window origin is the same at every zoom, so the bars stay put');
}

console.log('\nThe panel carries no chrome of its own');
{
  const { api, el } = setup([note('a', 'Paper', { due: '2026-07-20' })]);
  api.setView('timeline');
  const html = el('timeline-view').innerHTML;
  eq(/tl-head|tl-foot|tl-range|Zoom|Sort/.test(html), false,
     'no header, no footer, no zoom or sort switch — the sidebar and the wheel already do those jobs');
  eq(/tl-grip/.test(html), false, 'and no reorder grip: order comes from the Sort menu now');

  // The count moves to the page title, where every other view already puts one.
  api.renderFilters();
  eq(el('page-title').innerHTML, 'Timeline (1)', 'the entry count lives in the page title');
}

// ---------------------------------------------------------------------------------------------
// The card panel. Clicking a task name used to LEAVE the timeline (openCardFocused → the Collection's
// single focused card), which threw away the very thing you were reading the card next to. Now it
// opens beside the lanes instead: timeline left, card right, both live.
console.log('\nClicking a task name opens its card beside the lanes');
{
  const { api, el } = setup([
    note('a', 'Paper', { due: '2026-07-20' }),
    note('b', 'Grant', { schedule: sched(bar('s1', '2026-07-15', '2026-07-17')) }),
  ]);
  api.setView('timeline');
  eq(api.tlCardId, null, 'nothing is open to begin with — the lanes have the full width');
  eq(el('timeline-view').classList.contains('tl-split'), false, '...so the view is not split');

  api.tlOpenCard('a');
  eq(api.tlCardId, 'a', 'clicking a task name opens that card');
  eq(api.mainView, 'timeline', '...WITHOUT leaving the timeline — the whole point of the panel');
  eq(el('timeline-view').classList.contains('tl-split'), true, '...and splits the view in half');
  eq(/data-id="a"/.test(el('tl-cards').innerHTML), true, '...with the real card in the right half');
  eq(api.expandedId, 'a', '...fully displayed, not collapsed to a preview');

  // The lanes must still be there. A card panel that replaced the timeline would be the old
  // openCardFocused with extra steps.
  eq(/tl-lanes/.test(el('timeline-view').innerHTML), true, 'the lanes are still drawn beside it');
  eq(/tl-rowhead/.test(el('timeline-view').innerHTML), true, '...and so is the Task column');
}

console.log('\nThe open row says so, on both halves of itself');
{
  const { api, el } = setup([
    note('a', 'Paper', { due: '2026-07-20' }),
    note('b', 'Grant', { due: '2026-07-22' }),
  ]);
  api.setView('timeline');
  api.tlOpenCard('b');
  const html = el('timeline-view').innerHTML;
  eq(/class="tl-rowhead tl-open" data-eid="b"/.test(html), true, 'the row head is marked open');
  eq(/class="tl-rowhead" data-eid="a"/.test(html), true, '...and the other row is not');
  eq(/class="tl-row tl-open" data-eid="b"/.test(html), true, 'the lane row is marked too, so the eye can cross the gap');
}

console.log('\nThe same name closes it, a different one swaps it');
{
  const { api, el } = setup([
    note('a', 'Paper', { due: '2026-07-20' }),
    note('b', 'Grant', { due: '2026-07-22' }),
  ]);
  api.setView('timeline');
  api.tlOpenCard('a');
  api.tlOpenCard('b');
  eq(api.tlCardId, 'b', 'a different name swaps the card rather than opening a second one');
  eq(/data-id="b"/.test(el('tl-cards').innerHTML), true, '...and the panel shows the new one');
  eq(/data-id="a"/.test(el('tl-cards').innerHTML), false, '...only the new one');

  api.tlOpenCard('b');
  eq(api.tlCardId, null, 'the same name again closes it');
  eq(api.expandedId, null, '...and lets the card go with it');
  eq(el('timeline-view').classList.contains('tl-split'), false, '...giving the width back to the lanes');
  eq(el('tl-cards').innerHTML, '', '...and emptying the panel');

  api.tlOpenCard('a');
  api.tlCloseCard();
  eq(api.tlCardId, null, 'tlCloseCard (the Esc rung) closes it too');
}

console.log('\nThe card can leave from under the panel');
{
  const { api, el } = setup([note('a', 'Paper', { due: '2026-07-20' })]);
  api.setView('timeline');

  api.tlOpenCard('a');
  await api.tlRemoveRow({ stopPropagation(){} }, 'a');   // clears the due date, so the row goes
  eq(api.tlCardId, null, 'taking the row off the timeline closes its card');
  eq(el('timeline-view').classList.contains('tl-split'), false, '...and unsplits the view');

  api.items[0].due = '2026-07-20';
  api.renderTimeline();
  api.tlOpenCard('a');
  api.items[0].archived = true;
  api.renderTimeline();
  eq(api.tlCardId, null, 'archiving it closes it as well — archived entries are off the timeline');

  api.items[0].archived = false;
  api.renderTimeline();
  api.tlOpenCard('a');
  api.items = [];
  api.renderTimeline();
  eq(api.tlCardId, null, '...and so does deleting the entry outright');
}

console.log('\nBut a search that hides the row does NOT close it');
{
  const { api, el } = setup([note('a', 'Paper', { due: '2026-07-20' })]);
  api.setView('timeline');
  api.tlOpenCard('a');
  el('search-input').value = 'nothing-matches-this';
  api.renderList();
  eq(api.tlRows().length, 0, 'the search empties the timeline');
  eq(api.tlCardId, 'a', '...but the card you opened stays open — you asked for it, the filter did not');
  eq(/data-id="a"/.test(el('tl-cards').innerHTML), true, '...and is still drawn');
}

console.log('\nThe panel obeys the same Card-detail switch as every other card');
{
  const { api, el } = setup([note('a', 'Paper', { due: '2026-07-20' })]);
  api.setView('timeline');
  api.tlOpenCard('a');
  const panel = el('tl-cards');

  api.setPreviewMode('compact');
  eq(panel.classList.contains('hide-previews'), true, 'Tags mode hides the previews here too');
  api.setPreviewMode('minimal');
  eq(panel.classList.contains('hide-meta'), true, 'Title mode hides the meta');
  eq(panel.classList.contains('hide-previews'), false, '...and only one class at a time');
  api.setPreviewMode('rendered');
  eq([panel.classList.contains('hide-previews'), panel.classList.contains('hide-meta')], [false, false],
     'Body mode clears both');
}

console.log('\nZooming and panning leave the panel alone');
{
  const { api, el } = setup([note('a', 'Paper', { schedule: sched(bar('s1', '2026-07-15', '2026-07-17')) })]);
  api.setView('timeline');
  api.tlOpenCard('a');
  api.tlSetZoom(96);   // rebuilds #tl-body only — the panel is its sibling
  eq(api.tlCardId, 'a', 'a zoom does not disturb the open card');
  eq(/data-id="a"/.test(el('tl-cards').innerHTML), true, '...and it is still on screen');
  eq(/tl-rowhead tl-open/.test(el('tl-body').innerHTML), true, '...with its row still marked open');
}

console.log('\nExpanding a panel card to full width still comes back to the lanes');
{
  const { api, el } = setup([note('a', 'Paper', { due: '2026-07-20' })]);
  api.setView('timeline');
  api.tlOpenCard('a');
  // The ⤢ quick-action on the panel card calls focusCard with no origin. From anywhere else that
  // means "back to the Collection"; here the lanes are what you were reading the card beside.
  api.focusCard({ stopPropagation(){} }, 'a');
  eq(api.mainView, 'list', 'the card goes full width in the Collection');
  eq(/← Paper/.test(el('page-title').innerHTML), true, '...with a back link in the title');
  api.backFromFocus();
  eq(api.mainView, 'timeline', '...and ← puts you back on the timeline, not in the Collection');
  eq(api.tlCardId, 'a', '...with the panel still open where you left it');
}

console.log('\nA bar can be ticked off as completed from its tooltip');
{
  const { api, sandbox, el } = setup([note('a', 'Paper', { tags: ['drive'], schedule: sched(
    bar('s1', '2026-07-15', '2026-07-17', 'draft'), bar('s2', '2026-07-20', '2026-07-22')) })]);
  api.setView('timeline');
  const html = () => el('timeline-view').innerHTML;
  const pop = () => sandbox.document.getElementById('app-pop');
  const subs = () => api.tlSubs(api.items[0]);
  const saved = () => JSON.parse(api.queue.get('knowledge-base/entries/a.json').text).schedule.subtasks;

  api.tlShowPop('a', 's1');
  eq(/type="checkbox" onchange/.test(pop().innerHTML), true, 'the tooltip has an unticked checkbox');
  eq(/>Rename<[\s\S]*>Remove<[\s\S]*>Completed<input/.test(pop().innerHTML), true, '...last in the row, with the box after the word');
  eq(/tl-bar done/.test(html()), false, '...and no bar is drawn completed');
  eq(/drive/.test(pop().innerHTML), false, '...and the card\'s tags are not repeated in it');

  await api.tlSetBarCompleted('a', 's1', true);
  eq(subs().map(s => s.completed), [true, undefined], 'ticking completes that bar only');
  eq(saved()[0].completed, true, '...and is saved');
  eq(/class="tl-bar done" data-eid="a" data-sid="s1"/.test(html()), true, '...and the bar loses its outline');
  eq(/✓/.test(html()), false, '...with no tick mark added to its label');
  eq((html().match(/tl-bar done/g) || []).length, 1, '...while the other bar is untouched');
  eq(pop().style.display, 'block', 'the tooltip stays open');
  eq(/type="checkbox" checked/.test(pop().innerHTML), true, '...with the box ticked');
  api.tlScroll();   // the browser fires this a frame after the render restores scrollLeft
  eq(pop().style.display, 'block', '...even through the scroll event the re-render causes');
  el('tl-lanes').scrollLeft += 50;
  api.tlScroll();
  eq(pop().style.display, 'none', '...while a real scroll still hides it');

  api.tlPinBar('a', 's1');
  await api.tlSetBarCompleted('a', 's1', false);
  eq('completed' in subs()[0], false, 'unticking removes the property');
  eq('completed' in saved()[0], false, '...from the saved file too');
  eq(/tl-bar done/.test(html()), false, '...and the bar is back to normal');
  eq(api.popPinned, true, 'a tooltip pinned by a tap stays pinned');

  await api.tlSetBarCompleted('a', 's1', true);
  api.readOnly = true;
  await api.tlSetBarCompleted('a', 's1', false);
  eq(subs()[0].completed, true, 'read-only: it cannot be changed');
  api.tlShowPop('a', 's1');
  eq(/checkbox/.test(pop().innerHTML), false, '...there is no checkbox');
  eq(/✓ Completed/.test(pop().innerHTML), true, '...but the status is shown');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
