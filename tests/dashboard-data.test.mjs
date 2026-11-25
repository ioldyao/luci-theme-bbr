import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const dashboardSrc = readFileSync(new URL('../htdocs/luci-static/resources/view/bbr/dashboard.js', import.meta.url), 'utf8');
const clientsSrc = readFileSync(new URL('../htdocs/luci-static/resources/view/bbr/clients.js', import.meta.url), 'utf8');
const dashboard = new Function(dashboardSrc)();
const { normalizeLoad, formatUptime, normalizeBoard } = dashboard;
const acl = JSON.parse(readFileSync(new URL('../root/usr/share/rpcd/acl.d/luci-theme-bbr.json', import.meta.url), 'utf8'))['luci-theme-bbr'];
const menu = JSON.parse(readFileSync(new URL('../root/usr/share/luci/menu.d/luci-theme-bbr.json', import.meta.url), 'utf8'));
const dashboardCss = readFileSync(new URL('../htdocs/luci-static/bbr/cascade.css', import.meta.url), 'utf8');

test('normalizes fixed-point load averages', () => assert.deepEqual(normalizeLoad([65535, 32768, 0]), [ 1, 32768 / 65535, 0 ]));
test('refuses load averages that are not a list of three numbers', () => {
  assert.equal(normalizeLoad(null), null);
  assert.equal(normalizeLoad([ 1, 2 ]), null);
  assert.equal(normalizeLoad([ 1, 2, 'x' ]), null);
});
test('formats uptime', () => assert.equal(formatUptime(39707), '11h 1m 47s'));
test('extracts board identity from device payload', () => assert.deepEqual(normalizeBoard({ hostname: 'OpenWrt', model: 'Bananapi', kernel: '6.18.64', release: { revision: 'r123', description: 'OpenWrt SNAPSHOT r123' } }), {
  hostname: 'OpenWrt',
  model: 'Bananapi',
  kernel: '6.18.64',
  description: 'OpenWrt SNAPSHOT r123',
  revision: 'r123'
}));
test('declared view RPCs are covered by ACL and no writes are granted', () => {
  const declared = [ dashboardSrc, clientsSrc ];
  const calls = declared.flatMap(source =>
    [...source.matchAll(/rpc\.declare\(\{\s*object:\s*['"]([^'"]+)['"]\s*,\s*method:\s*['"]([^'"]+)['"]/g)]
      .map(([, object, method]) => `${object}.${method}`));
  const used = [ ...new Set(calls) ].sort();

  assert.deepEqual(used, [
    'luci.bbr.stat',
    'network.interface.dump',
    'system.board',
    'system.info'
  ]);
  for (const call of used) {
    const at = call.lastIndexOf('.');
    const object = call.slice(0, at);
    const method = call.slice(at + 1);

    assert.ok((acl.read?.ubus?.[object] || []).includes(method), `ACL lacks read ${call}`);
  }
  assert.ok((acl.read?.ubus?.uci || []).includes('changes'), 'ACL lacks read uci.changes');
  /* No grant beyond what the views and the shell actually call. */
  const granted = Object.entries(acl.read.ubus)
    .flatMap(([object, methods]) => methods.map(method => `${object}.${method}`)).sort();
  assert.deepEqual(granted, used.concat('uci.changes').sort());
  assert.deepEqual(Object.keys(acl.read).sort(), ['ubus']);
  assert.deepEqual(acl.write || {}, {});
  /* The bbr is a section: a dashboard page and a clients page. */
  assert.deepEqual(menu['admin/bbr'].action, { type: 'firstchild' });
  assert.deepEqual(menu['admin/bbr'].depends, { acl: ['luci-theme-bbr'] });
  assert.deepEqual(menu['admin/bbr/dashboard'].action, { type: 'view', path: 'bbr/dashboard' });
  assert.deepEqual(menu['admin/bbr/clients'].action, { type: 'view', path: 'bbr/clients' });
  assert.deepEqual(menu['admin/bbr/clients'].depends, { acl: ['luci-theme-bbr'] });
  assert.match(clientsSrc, /POLL_INTERVAL = 2000/);

  /* The dashboard surfaces the plugin's conntrack offload classes. */
  assert.match(dashboardSrc, /Flow offload/);
  assert.match(dashboardSrc, /Hardware offload/);
  assert.match(dashboardSrc, /Software offload/);
  assert.match(dashboardSrc, /Not offloaded/);
  assert.match(dashboardSrc, /stat\.offload/);
});

test('the dashboard polls the counters every two seconds and links to system actions', () => {
  assert.match(dashboardSrc, /POLL_INTERVAL = 2000/);
  assert.match(dashboardSrc, /admin\/system\/reboot/);
  assert.match(dashboardSrc, /admin\/system\/flash/);
  assert.doesNotMatch(dashboardSrc, /method:\s*['"](?:set|add|delete|commit|reboot|upgrade)['"]/);
});

test('dashboard classes are styled and stay responsive', () => {
  for (const selector of [
    '.bbr-dashboard', '.bbr-dashboard-head', '.bbr-dashboard-toolbar',
    '.bbr-dashboard-grid', '.bbr-panel', '.bbr-panel-body',
    '.bbr-topology', '.bbr-clients-summary', '.bbr-clients-table',
    '.bbr-ports', '.bbr-port', '.bbr-port-bar-rail',
    '.bbr-strip', '.bbr-chart-plot', '.bbr-chart-line', '.bbr-chart-scale',
    '.bbr-storage', '.bbr-system', '.bbr-system-block', '.bbr-system-value', '.bbr-bar'
  ])
    assert.ok(dashboardCss.includes(selector), `missing style for ${selector}`);
  assert.match(dashboardCss, /\.bbr-dashboard-grid\s*\{[^}]*grid-template-columns/);
  assert.match(dashboardCss, /max-width:\s*48rem[\s\S]*\.bbr-dashboard-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  /* The strip, the port matrix and the storage row span both columns. */
  assert.match(dashboardCss, /\.bbr-panel-strip,\s*\.bbr-panel-ports,\s*\.bbr-panel-storage\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/);
  assert.doesNotMatch(dashboardCss, /\.bbr-panel-(?:traffic|clients|offload)\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/);
  assert.match(dashboardCss, /\.bbr-dashboard-side\s*\{[^}]*display:\s*grid/);
  /* The health blocks share one row instead of stacking into a tall column. */
  assert.match(dashboardCss, /\.bbr-system\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit/);
  assert.match(dashboardCss, /\.bbr-clients-summary\s*\{[^}]*display:\s*flex/);
  /* The port strip lays its cells out in one row and wraps on a phone. */
  assert.match(dashboardCss, /\.bbr-ports\s*\{[^}]*grid-auto-flow:\s*column/);
  assert.match(dashboardCss, /prefers-reduced-motion/);
});

test('exports the panel polling and visibility integration', async () => {
  assert.equal(typeof dashboard.refresh, 'function');
  assert.equal(typeof dashboard.loadSlow, 'function');
  assert.equal(typeof dashboard.loadStat, 'function');
  assert.match(dashboardSrc, /visibilitychange/);
});
