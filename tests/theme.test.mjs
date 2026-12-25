// Dark mode (VS Code "Dark Modern"). The palette is CSS variables keyed off html[data-theme="dark"]:
// the sidebar button and ⇧D flip the attribute and store the choice; a tiny #theme-boot script in
// <head> re-applies it before first paint. Plain D must stay the Dashboard key.
import { load } from './harness.mjs';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let pass = 0, fail = 0;
const eq = (a, b, msg) => {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  if (A === B) { pass++; console.log(`  ✓ ${msg}`); }
  else { fail++; console.log(`  ✗ ${msg}\n      expected ${B}\n      actual   ${A}`); }
};
const ok = (cond, msg) => { if (cond) { pass++; console.log(`  ✓ ${msg}`); } else { fail++; console.log(`  ✗ ${msg}`); } };

const SRC = readFileSync(new URL('../memento.html', import.meta.url), 'utf8');
const noop = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '' });

// The two metas are pinned so the test can read back what setTheme wrote into them.
const fakeMeta = content => ({ attrs: { content }, setAttribute(k, v) { this.attrs[k] = v; } });
function setup(storage = {}) {
  const color = fakeMeta('#F5F4EF'), bar = fakeMeta('default');
  const ctx = load({ fetchImpl: noop, storage, selectorSeed: [
    ['meta[name="theme-color"]', color], ['meta[name="apple-mobile-web-app-status-bar-style"]', bar]] });
  const { sandbox } = ctx;
  return { ...ctx, color, bar, root: sandbox.document.documentElement, el: id => sandbox.document.getElementById(id) };
}

console.log('\nThe #theme-boot script applies a stored theme before first paint');
{
  const m = SRC.match(/<script id="theme-boot">([\s\S]*?)<\/script>/);
  ok(m && SRC.indexOf(m[0]) < SRC.indexOf('</head>'), 'it exists, inside <head>');
  ok(SRC.indexOf(m[0]) > SRC.indexOf('<meta name="theme-color"'), '...after the theme-color meta it updates');
  ok(SRC.indexOf(m[0]) > SRC.indexOf('<meta name="apple-mobile-web-app-status-bar-style"'), '...and after the iOS status-bar meta');
  const run = stored => {
    const metas = { 'meta[name="theme-color"]': { content: '#F5F4EF' },
                    'meta[name="apple-mobile-web-app-status-bar-style"]': { content: 'default' } };
    const document = { documentElement: { dataset: {} }, querySelector: sel => metas[sel] };
    const localStorage = { getItem: k => (k === 'theme' ? stored : null) };
    vm.runInNewContext(m[1], { document, localStorage });
    return { theme: document.documentElement.dataset.theme, meta: metas['meta[name="theme-color"]'].content,
             bar: metas['meta[name="apple-mobile-web-app-status-bar-style"]'].content };
  };
  eq(run('dark'), { theme: 'dark', meta: '#181818', bar: 'black' }, "stored 'dark' -> dark before paint, title bar #181818, iOS status bar black");
  eq(run('light'), { meta: '#F5F4EF', bar: 'default' }, "stored 'light' -> untouched");
  eq(run(null), { meta: '#F5F4EF', bar: 'default' }, 'nothing stored (first visit) -> light');
  // A browser that throws on localStorage (private mode, blocked storage) must still render.
  const document = { documentElement: { dataset: {} }, querySelector: () => ({}) };
  let threw = false;
  try { vm.runInNewContext(m[1], { document, localStorage: { getItem() { throw new Error('blocked'); } } }); } catch { threw = true; }
  ok(!threw, 'a throwing localStorage is swallowed');
}

console.log('\n⇧D toggles dark mode and remembers it');
{
  const { press, root, sandbox, el, color, bar } = setup();
  ok(el('theme-row').innerHTML.includes('Dark mode'), 'the sidebar row starts as "Dark mode"');
  const ev = press('D', { shiftKey: true });
  eq(root.dataset.theme, 'dark', '⇧D switches to dark');
  ok(ev.defaultPrevented, '...and swallows the key');
  eq(sandbox.localStorage.getItem('theme'), 'dark', '...and stores it');
  ok(el('theme-row').innerHTML.includes('Light mode'), '...and the row now offers "Light mode"');
  eq([color.attrs.content, bar.attrs.content], ['#181818', 'black'], '...and the title bar and iOS status bar go dark');
  press('D', { shiftKey: true });
  eq(root.dataset.theme, undefined, 'a second ⇧D goes back to light');
  eq(sandbox.localStorage.getItem('theme'), 'light', '...and stores that');
  ok(el('theme-row').innerHTML.includes('Dark mode'), '...and the row reads "Dark mode" again');
  eq([color.attrs.content, bar.attrs.content], ['#F5F4EF', 'default'], '...and both bars go back to light');
}

console.log('\nPlain D is still the Dashboard; modified D and typing are left alone');
{
  const { press, root, api } = setup();
  api.mainView = 'list';
  press('D');
  eq(api.mainView, 'dash', 'D opens the Dashboard');
  eq(root.dataset.theme, undefined, '...without touching the theme');
  press('D', { shiftKey: true, metaKey: true });
  eq(root.dataset.theme, undefined, '⌘⇧D does nothing to the theme');
  press('D', { shiftKey: true, altKey: true });
  eq(root.dataset.theme, undefined, '⌥⇧D does nothing to the theme');
}
{
  const { press, root, sandbox, el } = setup();
  const search = el('search-input');
  search.tagName = 'INPUT';
  sandbox.document.activeElement = search;
  const ev = press('D', { shiftKey: true });
  eq(root.dataset.theme, undefined, '⇧D in a text field types a D instead');
  ok(!ev.defaultPrevented, '...and the key is not swallowed');
}

console.log('\nThe button is the same toggle');
{
  const { root, sandbox, el } = setup();
  ok(/onclick="toggleTheme\(\)"/.test(el('theme-row').innerHTML), 'the row button calls toggleTheme()');
  sandbox.toggleTheme();
  eq(root.dataset.theme, 'dark', 'clicking it switches to dark');
  sandbox.toggleTheme();
  eq(root.dataset.theme, undefined, 'clicking again switches back');
}
{
  // The boot script already set dark: the row must describe the way back, not the way in.
  const { root, sandbox, el } = setup({ theme: 'dark' });
  root.dataset.theme = 'dark';
  sandbox.updateThemeRow();
  ok(el('theme-row').innerHTML.includes('Light mode'), 'booted dark -> the row offers "Light mode"');
}

console.log('\nThe palette is complete');
{
  const css = SRC.slice(SRC.indexOf('<style>'), SRC.indexOf('</style>'));
  const rootBlock = css.match(/:root \{([\s\S]*?)\n\}/)[1];
  const darkBlock = css.match(/html\[data-theme="dark"\] \{([\s\S]*?)\n\}/)[1];
  const declared = b => new Set([...b.matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1]));
  const lightVars = declared(rootBlock), darkVars = declared(darkBlock);
  const strays = [...darkVars].filter(v => !lightVars.has(v));
  eq(strays, [], 'every variable the dark block sets has a light value in :root');
  // Every var() the app uses is declared somewhere (a typo'd name silently falls back to nothing).
  const everywhere = new Set([...SRC.matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1]));
  // Set at runtime from JS (style.setProperty) or inline style="--x:…" — not CSS declarations.
  const runtime = /^--(r|tc|tbg|ge-|gr-|chrom-)/;
  const undeclared = [...new Set([...SRC.matchAll(/var\((--[\w-]+)/g)].map(m => m[1]))]
    .filter(v => !everywhere.has(v) && !runtime.test(v));
  eq(undeclared, [], 'every var(--…) the app reads is declared');
  // White surfaces were the bulk of the work: a new hardcoded one would glow in dark mode.
  const rules = css.replace(/:root \{[\s\S]*?\n\}/, '');
  const whites = [...rules.matchAll(/background(?:-color)?:\s*(#fff(?:fff)?|white)\b/gi)].map(m => m[0]);
  eq(whites, [], 'no hardcoded white backgrounds in the stylesheet (use var(--surface) / var(--input-bg))');
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'}: ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);   // the app's own intervals would otherwise keep node alive
