import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
/* The theme sits in themes/<name> inside a LuCI tree; standalone (its own
 * repository) there is no sibling menu set to compare against. */
const themeDir = resolve(here, '..');
const root = resolve(here, '../../..');
const insideTree = existsSync(join(root, 'themes', basename(themeDir)));
const shellSource = readFileSync(join(here, '../htdocs/luci-static/resources/bbr-shell.js'), 'utf8');
const routerSource = readFileSync(join(here, '../htdocs/luci-static/resources/bbr-router.js'), 'utf8');
const footerSource = readFileSync(join(here, '../ucode/template/themes/bbr/footer.ut'), 'utf8');
const shell = new Function(shellSource)();

function menuFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return menuFiles(path);
    return entry.name.endsWith('.json') && path.includes('/usr/share/luci/menu.d/') ? [path] : [];
  });
}

test('isAbortedRequestError only recognizes LuCI browser cancellation errors', () => {
  assert.equal(typeof shell.isAbortedRequestError, 'function');
  assert.equal(shell.isAbortedRequestError(new Error('XHR request aborted by browser')), true);
  assert.equal(shell.isAbortedRequestError(new Error('XHR request timed out')), false);
  assert.equal(shell.isAbortedRequestError(new Error('boom')), false);
  assert.equal(shell.isAbortedRequestError(null), false);
  assert.equal(shell.isAbortedRequestError(undefined), false);
});

test('shell module-load catch suppresses aborted request errors without rendering fallback', () => {
  assert.match(shellSource, /catch\(err\s*=>\s*\{[\s\S]*?if \(isAbortedRequestError\(err\)\)\s*return;[\s\S]*?console\.error\('bbr-shell: unable to load the bbr-ia module'/);
});

test('footer boot loader suppresses aborted request errors', () => {
  assert.match(footerSource, /if\s*\(\/aborted by browser\/i\.test\(String\(error\s*&&\s*error\.message\)\)\)\s*return null;/);
});

test('router settles aborted mount failures without assigning but falls back for other failures', async () => {
  const load = () => new Function(routerSource)();

  for (const [error, shouldAssign] of [[ new Error('XHR request aborted by browser'), false ], [ new Error('boom'), true ]]) {
    const router = load();
    const calls = [];
    const location = { href: 'https://router.test/cgi-bin/luci/admin/status', assign(url) { calls.push(url); } };
    const mount = { firstChild: null, childNodes: [], replaceChildren() {}, appendChild() {}, contains() { return false; } };
    const doc = {
      getElementById(id) { return id === 'view' ? mount : null; },
      createElement() { return { nodeType: 1, className: 'spinning' }; },
      querySelector() { return null; },
      addEventListener() {}, removeEventListener() {}
    };
    const win = { location, addEventListener() {}, removeEventListener() {}, clearInterval() {} };
    const life = { beginGeneration() { return 1; }, endGeneration() {}, isCurrent() { return true; }, setIntervalIn() { return 1; } };
    const runtime = router.startRouter({}, life, {
      window: win, document: doc, location,
      L: { require() { return Promise.reject(error); } },
      scriptname: '/cgi-bin/luci'
    });

    const result = await runtime.navigate('/cgi-bin/luci/admin/bbr');

    assert.equal(result, false);
    assert.equal(calls.length > 0, shouldAssign,
      `aborted=${! shouldAssign}: ${calls.length} assign calls`);
  }
});

test('theme menu has the unique lowest order among admin menu entries and registers only admin/bbr', t => {
  const themePath = join(here, '../root/usr/share/luci/menu.d/luci-theme-bbr.json');
  const theme = JSON.parse(readFileSync(themePath, 'utf8'));
  assert.deepEqual(Object.keys(theme).sort(), [
    'admin/bbr',
    'admin/bbr/clients',
    'admin/bbr/dashboard'
  ]);
  assert.equal(theme['admin/bbr'].order, 0);
  assert.ok(theme['admin/bbr/dashboard'].order > theme['admin/bbr'].order);
  assert.ok(theme['admin/bbr/clients'].order > theme['admin/bbr'].order);
  if (!insideTree)
    return t.skip('standalone checkout: no LuCI tree to compare against');

  const others = [];
  for (const path of menuFiles(root)) {
    if (path === themePath) continue;
    const data = JSON.parse(readFileSync(path, 'utf8'));
    for (const [route, entry] of Object.entries(data)) {
      if (route.startsWith('admin/') && entry && typeof entry === 'object')
        others.push({ route, order: Number.isFinite(entry.order) ? entry.order : 10000, path });
    }
  }
  assert.ok(others.every(item => theme['admin/bbr'].order < item.order),
    `admin/bbr order must be lower than all others: ${JSON.stringify(others.filter(item => item.order <= theme['admin/bbr'].order))}`);
});
