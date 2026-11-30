import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const dashboardSrc = readFileSync(new URL('../htdocs/luci-static/resources/view/bbr/dashboard.js', import.meta.url), 'utf8');
const clientsSrc = readFileSync(new URL('../htdocs/luci-static/resources/view/bbr/clients.js', import.meta.url), 'utf8');
const dashboard = new Function(dashboardSrc)();
const { normalizeLoad, formatUptime, normalizeBoard } = dashboard;
const acl = JSON.parse(readFileSync(new URL('../root/usr/share/rpcd/acl.d/luci-theme-bbr.json', import.meta.url), 'utf8'))['luci-theme-bbr'];
const menu = JSON.parse(readFileSync(new URL('../root/usr/share/luci/menu.d/luci-theme-bbr.json', import.meta.url), 'utf8'));
const dashboardCss = readFileSync(new URL('../htdocs/luci-static/bbr/dashboard.css', import.meta.url), 'utf8');
const cascadeCss = readFileSync(new URL('../htdocs/luci-static/bbr/cascade.css', import.meta.url), 'utf8');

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
    '.bbr-dashboard', '.bbr-head', '.bbr-verdict', '.bbr-verdict-title', '.bbr-verdict-detail',
    '.bbr-gauge', '.bbr-head-actions', '.bbr-updated', '.bbr-refresh',
    '.bbr-tiles', '.bbr-tile', '.bbr-tile-head', '.bbr-tile-label', '.bbr-tile-value',
    '.bbr-tile-sub', '.bbr-tile-spark', '.bbr-tile-meter', '.bbr-tile-offload',
    '.bbr-ico', '.bbr-card', '.bbr-card-head', '.bbr-card-title', '.bbr-card-body', '.bbr-row',
    '.bbr-card-path-body', '.bbr-path', '.bbr-path-node', '.bbr-path-icon', '.bbr-path-title',
    '.bbr-path-link', '.bbr-path-track', '.bbr-packet', '.bbr-path-rate',
    '.bbr-traffic', '.bbr-legend', '.bbr-traffic-value', '.bbr-traffic-meta',
    '.bbr-chart', '.bbr-chart-plot', '.bbr-chart-grid', '.bbr-chart-line', '.bbr-chart-scale',
    '.bbr-chart-xticks', '.bbr-chart-cursor', '.bbr-chart-tip', '.bbr-chart-end',
    '.bbr-sys', '.bbr-sys-row', '.bbr-sys-value', '.bbr-bar', '.bbr-spark',
    '.bbr-offload-bar', '.bbr-offload-legend',
    '.bbr-ports', '.bbr-port', '.bbr-port-bar-rail'
  ])
    assert.ok(dashboardCss.includes(selector), `missing style for ${selector}`);

  /* The page is one capped column; the tiles are six across and the row is
   * the chart beside the system column. */
  assert.match(dashboardCss, /\.bbr-dashboard\s*\{[^}]*max-width:\s*1320px/);
  assert.match(dashboardCss, /\.bbr-tiles\s*\{[^}]*grid-template-columns:\s*repeat\(6/);
  assert.match(dashboardCss, /\.bbr-row\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*2fr\)/);
  assert.match(dashboardCss, /\.bbr-ports\s*\{[^}]*grid-auto-flow:\s*column/);
  /* The path canvas is dotted and the packets move. */
  assert.match(dashboardCss, /\.bbr-card-path-body\s*\{[^}]*radial-gradient/);
  assert.match(dashboardCss, /@keyframes bbr-packet/);
  assert.match(dashboardCss, /\.bbr-packet\s*\{[^}]*animation-name:\s*bbr-packet/);
  /* Below 900px the row collapses and the tiles wrap to three. */
  assert.match(dashboardCss, /max-width:\s*900px[\s\S]*\.bbr-row\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(dashboardCss, /max-width:\s*1180px[\s\S]*\.bbr-tiles\s*\{[^}]*grid-template-columns:\s*repeat\(3/);
  /* The shared content column and the form controls live in the shell sheet. */
  assert.match(cascadeCss, /#maincontent\s*\{[^}]*width:\s*100%/);
  assert.match(cascadeCss, /\.cbi-value label\.cbi-value-title\s*\{\s*color:/);
  assert.match(cascadeCss, /prefers-reduced-motion/);
});

test('exports the panel polling and visibility integration', async () => {
  assert.equal(typeof dashboard.refresh, 'function');
  assert.equal(typeof dashboard.loadSlow, 'function');
  assert.equal(typeof dashboard.loadStat, 'function');
  assert.match(dashboardSrc, /visibilitychange/);
});
