import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/*
 * Headless render test for the bbr dashboard.
 *
 * The dashboard module builds its DOM through LuCI's global E() helper and
 * through document.createElementNS() for the icons and the chart, so the
 * test runs it against a small element double and asserts the structure.
 */

const dashboardSrc = readFileSync(new URL('../htdocs/luci-static/resources/view/bbr/dashboard.js', import.meta.url), 'utf8');
const panelsSrc = readFileSync(new URL('../htdocs/luci-static/resources/bbr-panels.js', import.meta.url), 'utf8');
const themeSrc = readFileSync(new URL('../htdocs/luci-static/resources/bbr-theme.js', import.meta.url), 'utf8');
const themeApi = new Function(themeSrc)();

import { createDom, walk, byClass, byTag, allText } from './helpers/dom.mjs';

function sampleData(overrides = {}) {
  return {
    slow: {
      board: {
        state: 'available',
        value: {
          hostname: 'OpenWrt', model: 'Bananapi BPI-R4 Pro 8X', kernel: '6.18.64',
          release: { revision: 'r38494', description: 'OpenWrt SNAPSHOT r38494' }
        }
      },
      info: {
        state: 'available',
        value: { load: [ 2621, 1966, 0 ], uptime: 92463 }
      },
      network: {
        state: 'available',
        value: {
          interface: [
            {
              interface: 'lan', up: true, device: 'br-lan', proto: 'static',
              'ipv4-address': [ { address: '192.168.1.1', mask: 24 } ],
              route: []
            },
            {
              interface: 'wan', up: true, device: 'wan', proto: 'dhcp',
              'ipv4-address': [ { address: '192.168.10.107', mask: 24 } ],
              route: [ { target: '0.0.0.0', mask: 0 } ]
            },
            {
              interface: 'loopback', up: true, device: 'lo', proto: 'static',
              'ipv4-address': [ { address: '127.0.0.1', mask: 8 } ],
              route: []
            }
          ]
        }
      }
    },
    statResult: {
      state: 'available',
      value: {
        system: {
          cpu: { all: { busy: 100, total: 1000 }, cores: [ { index: 0, busy: 50, total: 500 } ] },
          temperature: { type: 'cpu-thermal', celsius: 49.5 },
          memory: { total: 8192, available: 7990, cached: 116, free: 7874 },
          storage: [ { mount: '/', fstype: 'overlay', used: 300, total: 1000 } ]
        },
        ports: [
          { name: 'lan1', state: 'up', master: 'br-lan', speed: 2500, rx: 1000, tx: 2000,
            rxPackets: 10, txPackets: 20, rxErrors: 0, txErrors: 0, rxDropped: 3, txDropped: 0 },
          { name: 'wan', state: 'up', master: null, speed: 1000, rx: 5000, tx: 6000,
            rxPackets: 50, txPackets: 60, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 }
        ],
        networks: [
          { name: 'br-lan', rx: 1000, tx: 2000 },
          { name: 'wan', rx: 5000, tx: 6000 }
        ],
        clients: [
          { mac: '58:11:22:49:16:41', ip: '192.168.1.137', name: 'DESKTOP-TPT6NTE', rx: 100, tx: 200, reachable: true, lease: 1795445715 },
          { mac: 'aa:bb:cc:dd:ee:01', ip: '192.168.1.20', name: 'PHONE', rx: 0, tx: 0, reachable: false, lease: 1795445715 },
          { mac: '80:af:ca:b5:2d:e2', ip: '192.168.10.1', name: null, rx: 0, tx: 0, reachable: true, lease: null }
        ],
        offload: { hardware: 24, software: 36, plain: 40, total: 100 },
        truncated: { ports: false, clients: false }
      }
    },
    at: Date.now(),
    ...overrides
  };
}

function render(data = sampleData(), options = {}) {
  const dom = createDom();
  const stat = data.statResult.value;

  /* The poll stub: the same counters by default (rates settle at zero), or a
   * second sample when a test needs a live rate. */
  const rpc = { declare: () => async () => (options.next || stat) };

  const dashboard = new Function(
    'view', 'E', 'document', 'L', 'ui', 'lifecycle', 'panels', 'rpc', 'theme', dashboardSrc
  )(undefined, dom.E, dom.document, dom.L, dom.ui, dom.lifecycle, new Function(panelsSrc)(), rpc, themeApi);

  const instance = Object.create(dashboard);

  instance.render(data);

  if (!options.poll)
    return { root: instance.__root, instance, dashboard };

  instance.__state.previous = stat;
  instance.__state.at = Date.now() - 2000;

  return instance.pollStat().then(() => ({ root: instance.__root, instance, dashboard }));
}

/* --- Tests -------------------------------------------------------------- */

test('renders the verdict, the device line and the actions', () => {
  const { root } = render();
  const header = byClass(root, 'bbr-head')[0];

  assert.ok(header, 'the page has a header');
  assert.equal(allText(byClass(header, 'bbr-verdict-title')[0]), 'All systems normal');
  assert.equal(byClass(header, 'bbr-verdict-ok').length, 1);
  assert.equal(byClass(header, 'bbr-gauge')[0].tag, 'svg');

  const detail = allText(byClass(header, 'bbr-verdict-detail')[0]);
  assert.match(detail, /Bananapi BPI-R4 Pro 8X/);
  assert.match(detail, /192\.168\.1\.1\/24/);
  assert.match(detail, /up 1d 1h 41m/);

  assert.match(allText(byClass(header, 'bbr-updated')[0]), /^Updated at \d{2}:\d{2}$/);
  assert.equal(byClass(header, 'bbr-refresh').length, 1);

  const links = byClass(header, 'cbi-button')
    .filter(node => node.tag === 'a')
    .map(node => node.attrs.href);
  assert.deepEqual(links.sort(), [
    '/cgi-bin/luci/admin/system/flash',
    '/cgi-bin/luci/admin/system/reboot'
  ]);
});

test('the verdict names what needs attention', () => {
  const data = sampleData();
  data.statResult.value.system.temperature.celsius = 82;

  const { root } = render(data);

  assert.equal(allText(byClass(root, 'bbr-verdict-title')[0]), 'Needs attention');
  assert.equal(byClass(root, 'bbr-verdict-warn').length, 1);
  assert.match(allText(byClass(root, 'bbr-verdict-detail')[0]), /Temperature high/);
});

test('renders the page in the console order: header, tiles, path, chart, system, ports', () => {
  const { root } = render();
  const children = root.children.filter(child => typeof child === 'object');

  assert.equal(children[0].tag, 'header');
  assert.ok(String(children[1].attrs.class).includes('bbr-tiles-host'));

  const path = byClass(root, 'bbr-card-path')[0];
  const row = byClass(root, 'bbr-row')[0];
  const ports = byClass(root, 'bbr-card-ports')[0];

  assert.ok(path && row && ports);
  assert.equal(byClass(row, 'bbr-card-chart').length, 1);
  assert.equal(byClass(row, 'bbr-card-sys').length, 1);
});

test('draws six telemetry tiles, each with an icon, a label and a value', () => {
  const { root } = render();
  const tiles = byClass(root, 'bbr-tile');

  assert.equal(tiles.length, 6);

  for (const tile of tiles) {
    assert.equal(byClass(tile, 'bbr-ico').length, 1);
    assert.equal(byClass(tile, 'bbr-tile-label').length, 1);
    assert.equal(byClass(tile, 'bbr-tile-value').length, 1);
  }

  /* Each tile carries its mini-graph. */
  assert.equal(byClass(root, 'bbr-tile-spark').length, 1);
  assert.equal(byClass(root, 'bbr-tile-meter').length >= 4, true);
  assert.equal(byClass(root, 'bbr-tile-offload').length, 1);

  const wan = byClass(root, 'bbr-tile-wan')[0];
  assert.match(allText(wan), /WAN link/);
  assert.match(allText(wan), /1 Gbit\/s/);
});

test('the clients tile links to the roster and counts online hosts', async () => {
  const { root } = await render(sampleData(), { poll: true });
  const tile = byClass(root, 'bbr-tile-clients')[0];

  assert.ok(tile);
  assert.equal(tile.tag, 'a');
  assert.equal(tile.attrs.href, '/cgi-bin/luci/admin/bbr/clients');
  assert.match(allText(tile), /1\s*\/\s*2/);
  assert.match(allText(tile), /online/);
});

test('draws the network path as a chain of stops with rates on the links', async () => {
  const { root } = await render(sampleData(), { poll: true });
  const path = byClass(root, 'bbr-path')[0];

  assert.ok(path, 'the path strip is rendered');

  const nodes = byClass(path, 'bbr-path-node');
  assert.equal(nodes.length, 4);

  for (const kind of [ 'internet', 'device', 'network', 'clients' ])
    assert.equal(byClass(path, `bbr-path-node-${kind}`).length, 1, kind);

  for (const node of nodes)
    assert.equal(byClass(node, 'bbr-path-icon').length, 1);

  assert.equal(byClass(path, 'bbr-path-link').length, 3);
  assert.ok(byClass(path, 'bbr-path-rate-down').length >= 1);
  assert.ok(byClass(path, 'bbr-path-rate-up').length >= 1);

  assert.match(allText(path), /Bananapi BPI-R4 Pro 8X/);
  assert.doesNotMatch(allText(path), /loopback|127\.0\.0\.1/);
});

test('packets move on a link that carries traffic', async () => {
  const data = sampleData();
  const next = structuredClone(data.statResult.value);

  next.networks[0].rx += 4000000;
  next.networks[1].rx += 2000000;

  const { root } = await render(data, { poll: true, next });

  assert.ok(byClass(root, 'bbr-packet-down').length >= 1, 'a busy link has moving packets');
  assert.ok(byClass(root, 'bbr-packet-up').length >= 1);
});

test('keeps network path nodes and packet elements mounted across a poll', async () => {
  const data = sampleData();
  const next = structuredClone(data.statResult.value);

  next.networks[0].rx += 4000000;
  next.networks[1].rx += 2000000;

  const { root, instance } = await render(data, { poll: true, next });

  const path = byClass(root, 'bbr-path')[0];
  const nodes = byClass(path, 'bbr-path-node');
  const packets = byClass(path, 'bbr-packet');

  assert.ok(packets.length >= 2);
  assert.equal(packets[0].hidden, false, 'a busy link shows its packet');

  await instance.pollStat();

  const secondPath = byClass(root, 'bbr-path')[0];

  assert.equal(secondPath, path, 'the path root is not replaced');
  assert.deepEqual(byClass(secondPath, 'bbr-path-node'), nodes, 'node elements are reused');
  assert.deepEqual(byClass(secondPath, 'bbr-packet'), packets, 'packet elements are reused');
});

test('the path shows one client-roster stop regardless of host count', async () => {
  const data = sampleData();

  data.statResult.value.clients = Array.from({ length: 100 }, (_, index) => ({
    mac: `aa:bb:cc:dd:${String(Math.floor(index / 100)).padStart(2, '0')}:${String(index % 100).padStart(2, '0')}`,
    ip: `192.168.1.${50 + index}`,
    name: `host${index}`,
    rx: 100 * (index + 1),
    tx: 10 * (index + 1),
    reachable: index % 2 === 0,
    lease: null
  }));

  const { root } = await render(data, { poll: true });
  const roster = byClass(root, 'bbr-path-node-clients')[0];

  assert.ok(roster, 'the LAN ends in one client entry');
  assert.equal(roster.tag, 'a');
  assert.equal(roster.attrs.href, '/cgi-bin/luci/admin/bbr/clients');
  assert.match(allText(roster), /View all clients/);
  assert.match(allText(roster), /50 \/ 100 online/);
});

test('draws one cell per port in the port bay', () => {
  const { root } = render();
  const card = byClass(root, 'bbr-card-ports')[0];

  assert.equal(byClass(card, 'bbr-ports').length, 1);

  const cells = byClass(card, 'bbr-port');
  assert.equal(cells.length, 2);
  assert.deepEqual(cells.map(cell => allText(byClass(cell, 'bbr-port-name')[0])), [ 'lan1', 'wan' ]);

  assert.match(allText(cells[0]), /2\.5 Gbit\/s/);
  assert.match(allText(cells[1]), /1 Gbit\/s/);

  assert.doesNotMatch(allText(root), /Dropped|丢包/);
});

test('draws a bar per direction on a connected port', () => {
  const { root } = render();
  const cell = byClass(root, 'bbr-port')[0];

  const bars = byClass(cell, 'bbr-port-bar');
  assert.equal(bars.length, 2);

  for (const bar of bars) {
    assert.equal(byClass(bar, 'bbr-port-bar-rail').length, 1);
    assert.equal(byClass(bar, 'bbr-port-bar-value').length, 1);
  }
});

test('marks a port without a carrier as not connected', () => {
  const data = sampleData();
  data.statResult.value.ports.push({
    name: 'lan3', state: 'down', master: 'br-lan', speed: null,
    rx: 0, tx: 0, rxPackets: 0, txPackets: 0, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0
  });

  const { root } = render(data);
  const cells = byClass(root, 'bbr-port');

  assert.equal(cells.length, 3);
  assert.match(allText(cells[2]), /Not connected/);
  assert.ok(String(cells[2].attrs.class).includes('bbr-port-off'));
  assert.equal(byClass(cells[2], 'bbr-port-bar').length, 0);
});

test('keeps the whole port bay in one card', () => {
  const data = sampleData();
  data.statResult.value.ports = Array.from({ length: 7 }, (_, index) => ({
    name: index === 6 ? 'wan' : `lan${index + 1}`,
    state: 'up', master: null, speed: 1000,
    rx: index * 1000, tx: index * 2000,
    rxPackets: 0, txPackets: 0, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0
  }));

  const { root } = render(data);
  const card = byClass(root, 'bbr-card-ports')[0];

  assert.equal(byClass(card, 'bbr-ports').length, 1);
  assert.equal(byClass(card, 'bbr-port').length, 7);
});

test('shows the hardware, software and non-offloaded conntrack counts', () => {
  const { root } = render();
  const system = byClass(root, 'bbr-card-sys')[0];
  const offload = byClass(system, 'bbr-offload-bar')[0];

  assert.ok(offload, 'the system column carries the offload row');
  assert.match(allText(system), /Hardware offload 24/);
  assert.match(allText(system), /Software offload 36/);
  assert.match(allText(system), /Not offloaded 40/);

  assert.equal(offload.children.length, 3);
  assert.equal(offload.children[0].attrs.style, 'width:24.0%');
  assert.equal(offload.children[1].attrs.style, 'width:36.0%');
  assert.equal(offload.children[2].attrs.style, 'width:40.0%');

  /* The sessions tile carries the same split as one thin bar. */
  const tileBar = byClass(root, 'bbr-tile-offload')[0];

  assert.ok(tileBar);
  assert.equal(tileBar.children[0].attrs.style, 'width:24.0%');
});

test('drops the offload row when conntrack data is missing', () => {
  const data = sampleData();
  data.statResult.value.offload = null;

  const { root } = render(data);
  const system = byClass(root, 'bbr-card-sys')[0];

  assert.ok(system, 'the system card stays');
  assert.equal(byClass(system, 'bbr-offload-bar').length, 0);
  assert.equal(byClass(root, 'bbr-tile-offload').length, 0);
});

test('shows the cpu, the memory and the storage as system rows', async () => {
  const { root } = await render(sampleData(), { poll: true });
  const system = byClass(root, 'bbr-card-sys')[0];
  const text = allText(system);

  assert.match(text, /CPU/);
  assert.match(text, /Memory/);
  assert.match(text, /Load 0\.04 0\.03 0\.00/);
  assert.match(text, /300\.0 KiB \/ 1000\.0 KiB/);
  assert.ok(byClass(system, 'bbr-bar').length >= 2, 'the rows have bars');

  /* The identity belongs to the header, not to the storage rows. */
  assert.match(allText(byClass(root, 'bbr-head')[0]), /OpenWrt SNAPSHOT r38494/);
});

test('explains a missing source instead of showing zeroes', () => {
  const { root } = render(sampleData({ statResult: { state: 'error', error: new Error('denied') } }));

  assert.match(allText(root), /Unavailable \(no permission or RPC error\)/);
  assert.equal(byClass(root, 'bbr-port').length, 0);
  assert.match(allText(byClass(root, 'bbr-verdict-title')[0]), /Unavailable/);
});
