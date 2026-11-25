import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/*
 * Headless render test for the bbr dashboard panels.
 *
 * The dashboard module builds its DOM through LuCI's global E() helper and
 * through document.createElementNS() for the topology diagram, so the test
 * runs it against a small element double and asserts the rendered structure.
 */

const dashboardSrc = readFileSync(new URL('../htdocs/luci-static/resources/view/bbr/dashboard.js', import.meta.url), 'utf8');
const panelsSrc = readFileSync(new URL('../htdocs/luci-static/resources/bbr-panels.js', import.meta.url), 'utf8');

/* --- DOM double --------------------------------------------------------- */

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

  /* A stub for the plugin: the second poll returns the same counters, so the
   * rates are zero and every label is rendered. */
  const rpc = { declare: () => async () => stat };

  const dashboard = new Function(
    'view', 'E', 'document', 'L', 'ui', 'lifecycle', 'panels', 'rpc', dashboardSrc
  )(undefined, dom.E, dom.document, dom.L, dom.ui, dom.lifecycle, new Function(panelsSrc)(), rpc);

  const instance = Object.create(dashboard);

  instance.render(data);

  if (!options.poll)
    return { root: instance.__root, instance, dashboard };

  /* A second sample turns the counters into rates. */
  instance.__state.previous = stat;
  instance.__state.at = Date.now() - 2000;

  return instance.pollStat().then(() => ({ root: instance.__root, instance, dashboard }));
}

/* --- Tests -------------------------------------------------------------- */

test('renders one page header with the title, the update time and the actions', () => {
  const { root } = render();

  const header = byClass(root, 'bbr-dashboard-head');
  assert.equal(header.length, 1);
  assert.equal(allText(byClass(header[0], 'bbr-dashboard-title')[0]), 'Dashboard');
  assert.match(allText(byClass(header[0], 'bbr-dashboard-updated')[0]), /^Updated at \d{2}:\d{2}$/);
  assert.equal(byClass(header[0], 'bbr-dashboard-refresh').length, 1);

  const links = byClass(header[0], 'cbi-button')
    .filter(node => node.tag === 'a')
    .map(node => node.attrs.href);
  assert.deepEqual(links.sort(), [
    '/cgi-bin/luci/admin/system/flash',
    '/cgi-bin/luci/admin/system/reboot'
  ]);
});

test('renders the dashboard sections in their reading order', () => {
  const { root } = render();
  const grid = byClass(root, 'bbr-dashboard-grid')[0];

  const order = byClass(grid, 'bbr-panel').map(section =>
    section.attrs.class.replace(/^.*bbr-panel /, ''));

  assert.deepEqual(order, [
    'bbr-panel-strip', 'bbr-panel-traffic', 'bbr-panel-health',
    'bbr-panel-ports', 'bbr-panel-topology', 'bbr-panel-clients',
    'bbr-panel-offload', 'bbr-panel-storage'
  ]);

  /* The old metric cards and the interface table are gone. */
  assert.equal(byClass(root, 'bbr-dashboard-metric').length, 0);
  assert.equal(byClass(root, 'bbr-dashboard-interfaces').length, 0);
});

test('draws the topology with the internet, the device, the network and the client', async () => {
  const { root } = await render(sampleData(), { poll: true });

  const svg = byClass(root, 'bbr-topology')[0];
  assert.ok(svg, 'the topology is an svg');
  assert.equal(svg.tag, 'svg');

  const kinds = byClass(svg, 'bbr-topology-node').map(node => node.attrs.class);
  assert.ok(kinds.some(kind => kind.includes('bbr-topology-internet')));
  assert.ok(kinds.some(kind => kind.includes('bbr-topology-device')));
  assert.ok(kinds.some(kind => kind.includes('bbr-topology-network')));
  assert.ok(kinds.some(kind => kind.includes('bbr-topology-client')));

  assert.ok(byClass(svg, 'bbr-topology-edge').length >= 2);
  assert.match(allText(svg), /Bananapi BPI-R4 Pro 8X/);
  assert.doesNotMatch(allText(svg), /loopback|127\.0\.0\.1/);

  /* Every node carries an icon and the edge rates sit on their own chip. */
  assert.equal(byClass(svg, 'bbr-topology-icon').length, byClass(svg, 'bbr-topology-node').length);
  assert.ok(byClass(svg, 'bbr-topology-chip').length >= 1);
  assert.ok(byClass(svg, 'bbr-topology-arrow-head').length >= 1);

  const rateRows = byClass(svg, 'bbr-topology-rate');
  assert.ok(rateRows.length >= 2, 'each rate direction is rendered in a separate fixed row');
  assert.ok(rateRows.every(row => row.attrs['data-direction'] === 'down' || row.attrs['data-direction'] === 'up'));
});

test('the edge rates sit in fixed slots: a longer value never moves them', () => {
  const dom = createDom();
  const panels = new Function(panelsSrc)();
  const dashboard = new Function(
    'view', 'E', 'document', 'L', 'ui', 'lifecycle', 'panels', 'rpc', dashboardSrc
  )(undefined, dom.E, dom.document, dom.L, dom.ui, dom.lifecycle, panels, { declare: () => async () => null });

  const interfaces = [
    { interface: 'lan', up: true, device: 'br-lan', proto: 'static',
      'ipv4-address': [ { address: '192.168.1.1', mask: 24 } ], route: [] },
    { interface: 'wan', up: true, device: 'wan', proto: 'dhcp',
      'ipv4-address': [ { address: '192.168.10.107', mask: 24 } ],
      route: [ { target: '0.0.0.0', mask: 0 } ] }
  ];

  function draw(rate) {
    const svg = dashboard.buildTopology(panels.buildTopology({
      interfaces,
      clients: [],
      identity: null,
      uptime: null,
      networks: [ { name: 'wan', rxRate: rate, txRate: rate }, { name: 'br-lan', rxRate: rate, txRate: rate } ]
    }));

    return {
      chips: byClass(svg, 'bbr-topology-chip')
        .map(chip => [ chip.attrs.x, chip.attrs.y, chip.attrs.width, chip.attrs.height ]),
      arrows: byClass(svg, 'bbr-topology-rate-arrow')
        .map(arrow => [ arrow.attrs.x, arrow.attrs.y, arrow.attrs['data-direction'], allText(arrow) ]),
      values: byClass(svg, 'bbr-topology-rate')
        .map(value => [ value.attrs.x, value.attrs.y, value.attrs['data-direction'] ])
    };
  }

  const short = draw(1);
  const long = draw(999900000);

  assert.ok(short.values.length >= 4, 'both directions of both edges carry a value');
  assert.deepEqual(short.chips, long.chips);
  assert.deepEqual(short.arrows, long.arrows);
  assert.deepEqual(short.values, long.values);
});

test('the dashboard client panel shows online and known counts with a link to details', async () => {
  const { root } = await render(sampleData(), { poll: true });
  const panel = byClass(root, 'bbr-panel-clients')[0];
  const summary = byClass(panel, 'bbr-clients-summary')[0];

  assert.ok(summary, 'the panel shows the client counts');
  assert.equal(summary.tag, 'a');
  assert.equal(summary.attrs.href, '/cgi-bin/luci/admin/bbr/clients');
  assert.match(allText(summary), /1\s*\/\s*2/);
  assert.match(allText(summary), /online \/ known/);
  assert.match(allText(byClass(summary, 'bbr-clients-action')[0]), /View clients/);

  assert.equal(byClass(panel, 'bbr-client-table').length, 0, 'details live on the clients page');
});

test('the client count shares the narrow column with the offload card', async () => {
  const { root } = await render(sampleData(), { poll: true });
  const grid = byClass(root, 'bbr-dashboard-grid')[0];

  const side = byClass(grid, 'bbr-dashboard-side')[0];
  assert.ok(side, 'the grid has a side column');
  assert.equal(byClass(side, 'bbr-panel-clients').length, 1);
  assert.equal(byClass(side, 'bbr-panel-offload').length, 1);

  /* The strip, the port matrix and the storage row span the full width; the
   * chart and the health card open the first row. */
  for (const name of [ 'bbr-panel-strip', 'bbr-panel-ports', 'bbr-panel-storage' ])
    assert.equal(byClass(grid, name)[0].parent, grid, name);

  assert.equal(byClass(grid, 'bbr-panel-traffic')[0].parent, grid);
  assert.equal(byClass(grid, 'bbr-panel-health')[0].parent, grid);
});

test('draws one cell per port in the front panel strip', () => {
  const { root } = render();
  const panel = byClass(root, 'bbr-panel-ports')[0];

  assert.equal(byClass(panel, 'bbr-ports').length, 1);

  const cells = byClass(panel, 'bbr-port');
  assert.equal(cells.length, 2);
  assert.deepEqual(cells.map(cell => allText(byClass(cell, 'bbr-port-name')[0])), [ 'lan1', 'wan' ]);

  assert.match(allText(cells[0]), /2\.5 Gbit\/s/);
  assert.match(allText(cells[1]), /1 Gbit\/s/);

  /* The cumulative kernel drop counters are diagnostics, not page content. */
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

test('keeps the whole port strip in one panel', () => {
  const data = sampleData();
  data.statResult.value.ports = Array.from({ length: 7 }, (_, index) => ({
    name: index === 6 ? 'wan' : `lan${index + 1}`,
    state: 'up', master: null, speed: 1000,
    rx: index * 1000, tx: index * 2000,
    rxPackets: 0, txPackets: 0, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0
  }));

  const { root } = render(data);
  const panel = byClass(root, 'bbr-panel-ports')[0];

  assert.equal(byClass(panel, 'bbr-ports').length, 1);
  assert.equal(byClass(panel, 'bbr-port').length, 7);
});

test('shows the hardware, software and non-offloaded conntrack counts', () => {
  const { root } = render();
  const panel = byClass(root, 'bbr-panel-offload')[0];

  assert.ok(panel);
  assert.equal(panel.hidden, false);

  const offload = byClass(panel, 'bbr-offload')[0];
  assert.ok(offload);
  assert.equal(allText(byClass(offload, 'bbr-offload-value')[0]), '24%');
  assert.match(allText(byClass(offload, 'bbr-offload-bound')[0]), /Hardware offload 24/);
  assert.match(allText(byClass(offload, 'bbr-offload-unbound')[0]), /Software offload 36/);
  assert.match(allText(byClass(offload, 'bbr-offload-plain')[0]), /Not offloaded 40/);
  assert.match(byClass(offload, 'bbr-offload-caption')[0].attrs.title, /connections the kernel offloads to the hardware/);

  /* The bar shows the composition: hardware and software fill, the rest is
   * the not-offloaded background. */
  const bar = byClass(offload, 'bbr-offload-bar')[0];
  assert.equal(bar.children.length, 3);
  assert.equal(bar.children[0].attrs.style, 'width:24.0%');
  assert.equal(bar.children[1].attrs.style, 'width:36.0%');
  assert.equal(bar.children[2].attrs.style, 'width:40.0%');
});

test('hides the offload card when conntrack data is missing', () => {
  const data = sampleData();
  data.statResult.value.offload = null;

  const { root } = render(data);
  const panel = byClass(root, 'bbr-panel-offload')[0];

  assert.ok(panel, 'the panel keeps its place in the layout');
  assert.equal(panel.hidden, true);
});

test('shows the cpu and the memory in the health panel', () => {
  const { root } = render();
  const panel = byClass(root, 'bbr-panel-health')[0];

  assert.match(allText(panel), /CPU/);
  assert.match(allText(panel), /Memory/);
  assert.ok(byClass(panel, 'bbr-bar').length >= 1, 'memory has a bar');
});

test('shows the storage meters and the firmware identity', () => {
  const { root } = render();
  const panel = byClass(root, 'bbr-panel-storage')[0];

  assert.equal(byClass(panel, 'bbr-system-meter').length, 1);
  assert.match(allText(panel), /6\.18\.64/);
  assert.ok(byClass(panel, 'bbr-bar').length >= 1, 'storage has a bar');
});

test('explains a missing source instead of showing zeroes', () => {
  const { root } = render(sampleData({ statResult: { state: 'error', error: new Error('denied') } }));

  assert.match(allText(root), /Unavailable \(no permission or RPC error\)/);
  assert.equal(byClass(root, 'bbr-port').length, 0);
});
