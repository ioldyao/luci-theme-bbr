import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../htdocs/luci-static/resources/bbr-panels.js', import.meta.url), 'utf8');
const panels = new Function(src)();
const {
  counterRate, cpuPercent, formatBytes, formatRate, rateValue, niceCeil, formatLinkSpeed,
  formatClock, usageLevel,
  inSubnet, networkOf, uplinkDevice, buildPortRows, buildNetworkRows,
  buildClientRows, clientCounts, buildOffloadModel,
  createTrafficHistory, pushTrafficSample, trafficSeries, uplinkSummary, createRateWindow, withSmoothedRates,
  buildTopology, createHistory, pushHistory, historySeries
} = panels;

function sample(overrides = {}) {
  return {
    system: {
      cpu: { all: { busy: 100, total: 1000 }, cores: [ { index: 0, busy: 50, total: 500 } ] },
      temperature: { type: 'cpu-thermal', celsius: 49.5 },
      memory: { total: 1000, available: 700, cached: 100, free: 600 },
      storage: [ { mount: '/', fstype: 'overlay', used: 300, total: 1000 } ]
    },
    ports: [
      { name: 'lan1', state: 'up', master: 'br-lan', speed: 2500, rx: 1000, tx: 2000,
        rxPackets: 10, txPackets: 20, rxErrors: 0, txErrors: 0, rxDropped: 3, txDropped: 0 },
      { name: 'wan', state: 'up', master: null, speed: 1000, rx: 5000, tx: 6000,
        rxPackets: 50, txPackets: 60, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
      { name: 'lan2', state: 'lowerlayerdown', master: 'br-lan', speed: null, rx: 0, tx: 0,
        rxPackets: 0, txPackets: 0, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 }
    ],
    clients: [
      { mac: '58:11:22:49:16:41', ip: '192.168.1.137', name: 'DESKTOP-TPT6NTE', rx: 100, tx: 200 },
      { mac: '80:af:ca:b5:2d:e2', ip: '192.168.10.1', name: null, rx: 0, tx: 0 }
    ],
    truncated: { ports: false, clients: false },
    ...overrides
  };
}

function previous(overrides = {}) {
  return {
    ports: [
      { name: 'lan1', rx: 900, tx: 1900 },
      { name: 'wan', rx: 4900, tx: 5900 },
      { name: 'lan2', rx: 0, tx: 0 }
    ],
    clients: [
      { mac: '58:11:22:49:16:41', ip: '192.168.1.137', rx: 90, tx: 190 },
      { mac: '80:af:ca:b5:2d:e2', ip: '192.168.10.1', rx: 0, tx: 0 }
    ],
    ...overrides
  };
}

const interfaces = [
  { interface: 'lan', up: true, device: 'br-lan', proto: 'static',
    'ipv4-address': [ { address: '192.168.1.1', mask: 24 } ],
    route: [] },
  { interface: 'wan', up: true, device: 'wan', proto: 'dhcp',
    'ipv4-address': [ { address: '192.168.10.107', mask: 24 } ],
    route: [ { target: '0.0.0.0', mask: 0 } ] },
  { interface: 'loopback', up: true, device: 'lo', proto: 'static',
    'ipv4-address': [ { address: '127.0.0.1', mask: 8 } ],
    route: [] }
];

const hostHints = {
  '58:11:22:49:16:41': { name: 'DESKTOP-TPT6NTE.lan', ipaddrs: [ '192.168.1.137' ] }
};

test('derives a rate from two counter samples', () => {
  assert.equal(counterRate(1000, 2000, 2000), 500);
  assert.equal(counterRate(1000, 1000, 2000), 0);
});

test('discards a rate when the counter reset or the sample is incomplete', () => {
  assert.equal(counterRate(2000, 1000, 2000), null);
  assert.equal(counterRate(null, 1000, 2000), null);
  assert.equal(counterRate(1000, 2000, 0), null);
  assert.equal(counterRate(1000, 2000, null), null);
});

test('turns tick deltas into a CPU percentage', () => {
  assert.equal(cpuPercent({ busy: 100, total: 1000 }, { busy: 200, total: 1100 }), 100);
  assert.equal(cpuPercent({ busy: 100, total: 1000 }, { busy: 150, total: 1100 }), 50);
  assert.equal(cpuPercent({ busy: 100, total: 1000 }, { busy: 100, total: 1000 }), null);
  assert.equal(cpuPercent(null, { busy: 150, total: 1100 }), null);
});

test('formats byte amounts with binary units and rates with decimal units', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1536), '1.5 KiB');
  assert.equal(formatBytes(8 * 1024 * 1024 * 1024), '8.0 GiB');
  assert.equal(formatBytes(null), null);

  assert.equal(formatRate(0), '0 B/s');
  assert.equal(formatRate(155000), '155.0 kB/s');
  assert.equal(formatRate(2500000), '2.5 MB/s');
  assert.equal(formatRate(null), null);
});

test('marks the warning level of a used percentage', () => {
  assert.equal(usageLevel(2.5), 'ok');
  assert.equal(usageLevel(75), 'warn');
  assert.equal(usageLevel(95), 'danger');
  assert.equal(usageLevel(null), 'ok');
});

test('formats the update time', () => {
  assert.equal(formatClock(new Date(2026, 10, 23, 14, 3, 7)), '14:03');
  assert.equal(formatClock(null), null);
});

test('formats the negotiated link speed', () => {
  assert.equal(formatLinkSpeed(2500), '2.5 Gbit/s');
  assert.equal(formatLinkSpeed(1000), '1 Gbit/s');
  assert.equal(formatLinkSpeed(-1), null);
  assert.equal(formatLinkSpeed(null), null);
});

test('matches addresses against a subnet', () => {
  assert.equal(inSubnet('192.168.1.137', '192.168.1.1', 24), true);
  assert.equal(inSubnet('192.168.2.137', '192.168.1.1', 24), false);
  assert.equal(inSubnet('192.168.1.137', '192.168.1.1', 16), true);
  assert.equal(inSubnet('not-an-address', '192.168.1.1', 24), false);
});

test('finds the interface of an address and the uplink device', () => {
  assert.equal(networkOf(interfaces, '192.168.1.137').interface, 'lan');
  assert.equal(networkOf(interfaces, '10.0.0.5'), null);
  assert.equal(uplinkDevice(interfaces), 'wan');
  assert.equal(uplinkDevice([ interfaces[0] ]), null);
});

test('builds the port rows with the state, the speed and the uplink marker', () => {
  const rows = buildPortRows(sample(), interfaces);

  assert.equal(rows.length, 3);

  const lan1 = rows.find(row => row.name === 'lan1');
  assert.equal(lan1.speed, 2500);
  assert.equal(lan1.up, true);
  assert.equal(lan1.uplink, false);
  assert.equal(lan1.rxDropped, 3);
  assert.equal(lan1.rxRate, undefined);

  const wan = rows.find(row => row.name === 'wan');
  assert.equal(wan.uplink, true);

  const lan2 = rows.find(row => row.name === 'lan2');
  assert.equal(lan2.up, false);
  assert.equal(lan2.speed, null);
});

test('builds one row per bridge for the counters of the whole network', () => {
  const withBridge = sample({
    networks: [ { name: 'br-lan', rx: 500, tx: 700 } ]
  });
  const rows = buildNetworkRows(withBridge);

  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'br-lan');
  assert.equal(rows[0].rx, 500);
});

test('attaches the smoothed rates of two counter samples', () => {
  const window = createRateWindow(10);
  const rows = buildPortRows(sample(), interfaces);

  const rated = withSmoothedRates(rows, buildPortRows(previous(), interfaces), 2000, window, row => row.name);
  const lan1 = rated.find(row => row.name === 'lan1');

  assert.equal(lan1.rxRate, 50);
  assert.equal(lan1.txRate, 50);
});

test('a rate needs a previous sample and never goes negative', () => {
  const window = createRateWindow(10);
  const rows = buildPortRows(sample(), interfaces);

  const first = withSmoothedRates(rows, null, 2000, window, row => row.name);
  assert.equal(first.find(row => row.name === 'lan1').rxRate, null);

  const reset = withSmoothedRates(rows, buildPortRows({ ports: [ { name: 'lan1', rx: 999999, tx: 999999 } ] }, interfaces),
    2000, window, row => row.name);
  assert.equal(reset.find(row => row.name === 'lan1').rxRate, null);
});

test('smooths the rate over the last samples', () => {
  const window = createRateWindow(2);
  const rows = buildPortRows(sample(), interfaces);

  withSmoothedRates(rows, buildPortRows(previous(), interfaces), 2000, window, row => row.name);
  const second = withSmoothedRates(rows, buildPortRows({ ports: [ { name: 'lan1', rx: 800, tx: 1800 } ] }, interfaces),
    2000, window, row => row.name);

  /* The window keeps the last two samples: 50 B/s and 100 B/s average to 75. */
  assert.equal(second.find(row => row.name === 'lan1').rxRate, 75);
});

test('lists only the clients of the local networks', () => {
  const data = sample();
  data.clients[0].reachable = true;
  data.clients[0].lease = 1795445715;
  const rows = buildClientRows(data, interfaces, hostHints);

  assert.equal(rows.length, 1);
  assert.equal(rows[0].ip, '192.168.1.137');
  assert.equal(rows[0].name, 'DESKTOP-TPT6NTE');
  assert.equal(rows[0].network, 'lan');
  assert.equal(rows[0].rx, 100);
  assert.equal(rows[0].reachable, true);
  assert.equal(rows[0].lease, 1795445715);
});

test('keeps the uplink throughput history inside its window', () => {
  const history = createTrafficHistory(2);

  pushTrafficSample(history, { at: 1000, down: 100, up: 10 });
  pushTrafficSample(history, { at: 2000, down: 300, up: 20 });
  pushTrafficSample(history, { at: 3000, down: 200, up: 40 });
  /* An incomplete sample never enters the series. */
  pushTrafficSample(history, { at: 4000, down: null, up: 50 });

  const series = trafficSeries(history);

  assert.equal(series.samples.length, 2);
  assert.deepEqual(series.samples.map(sample => sample.at), [ 2000, 3000 ]);
  assert.equal(series.max, 300);
  assert.equal(series.spanMs, 1000);
  assert.equal(trafficSeries(createTrafficHistory(10)).max, 0);
});

test('reads the uplink link speed and rates from the port and bridge rows', () => {
  const summary = uplinkSummary({
    interfaces: [ { interface: 'wan', device: 'wan', route: [ { target: '0.0.0.0', mask: 0 } ] } ],
    ports: [ { name: 'wan', speed: 1000 } ],
    networks: [ { name: 'wan', rxRate: 500, txRate: 60 } ]
  });

  assert.deepEqual(summary, { name: 'wan', speed: 1000, down: 500, up: 60 });
  assert.deepEqual(uplinkSummary({ interfaces: [] }), { name: null, speed: null, down: null, up: null });
});

test('reports the hardware share of the connections the kernel tracks', () => {
  const model = buildOffloadModel({ hardware: 24, software: 14, plain: 62 });

  assert.equal(model.hardware, 24);
  assert.equal(model.software, 14);
  assert.equal(model.plain, 62);
  assert.equal(model.total, 100);
  assert.equal(model.ratio, 0.24);

  /* An empty table has no ratio at all. */
  assert.equal(buildOffloadModel({ hardware: 0, software: 0, plain: 0 }).ratio, null);
});

test('rejects incomplete or invalid conntrack offload counters', () => {
  assert.equal(buildOffloadModel(null), null);
  assert.equal(buildOffloadModel({ hardware: 1, software: 2 }), null);
  assert.equal(buildOffloadModel({ hardware: -1, software: 2, plain: 3 }), null);
});

test('counts online and known local clients from reachable neighbours', () => {
  const data = sample({ clients: [
    { mac: '58:11:22:49:16:41', ip: '192.168.1.137', name: 'online', rx: 0, tx: 0, reachable: true, lease: 1795445715 },
    { mac: 'aa:bb:cc:dd:ee:01', ip: '192.168.1.20', name: 'offline', rx: 1000, tx: 500, reachable: false, lease: 1795445715 },
    { mac: 'aa:bb:cc:dd:ee:02', ip: '192.168.1.21', name: null, rx: 0, tx: 0, reachable: false, lease: null },
    { mac: '80:af:ca:b5:2d:e2', ip: '192.168.10.1', name: 'upstream', rx: 0, tx: 0, reachable: true, lease: null }
  ] });
  const rows = buildClientRows(data, interfaces, hostHints);
  const counts = clientCounts(rows);

  assert.deepEqual(counts, { online: 1, known: 3 });
});

test('falls back to the host hint name and to the address', () => {
  const unnamed = sample({ clients: [ { mac: 'aa:bb:cc:dd:ee:ff', ip: '192.168.1.20', name: null, rx: 0, tx: 0 } ] });
  const hints = { 'aa:bb:cc:dd:ee:ff': { name: 'guest.lan' } };
  const rows = buildClientRows(unnamed, interfaces, hints);

  assert.equal(rows[0].name, 'guest');
});

test('builds the topology with internet, device, network and one client-list entry', () => {
  const window = createRateWindow(10);
  const clients = withSmoothedRates(buildClientRows(sample(), interfaces, hostHints),
    buildClientRows(previous(), interfaces, hostHints), 2000, window, row => row.ip);
  const ports = withSmoothedRates(buildPortRows(sample(), interfaces),
    buildPortRows(previous(), interfaces), 2000, window, row => row.name);
  const networks = withSmoothedRates(buildNetworkRows(sample({ networks: [ { name: 'br-lan', rx: 100, tx: 200 } ] })),
    buildNetworkRows(previous({ networks: [ { name: 'br-lan', rx: 0, tx: 0 } ] })), 2000, window, row => row.name);

  const topology = buildTopology({
    interfaces,
    ports,
    networks,
    clients,
    identity: { model: 'Bananapi BPI-R4 Pro 8X', hostname: 'OpenWrt' },
    address: '192.168.1.1/24',
    uptime: '1d 2h'
  });

  const kinds = topology.nodes.map(node => node.kind);
  assert.deepEqual(kinds, [ 'internet', 'device', 'network', 'clients' ]);

  const device = topology.nodes.find(node => node.kind === 'device');
  const network = topology.nodes.find(node => node.kind === 'network');
  const roster = topology.nodes.find(node => node.kind === 'clients');

  assert.ok(device.x > topology.nodes.find(node => node.kind === 'internet').x);
  assert.ok(network.x > device.x);
  assert.ok(roster.x > network.x);
  assert.equal(roster.title, 'View all clients');
  assert.equal(roster.subtitle, '0 / 1 online');
  assert.equal(roster.href, 'admin/bbr/clients');
  assert.ok(topology.height > device.y);

  assert.equal(topology.edges.length, 3);
  assert.ok(topology.edges.some(edge => edge.from === 'internet' && edge.to === 'device'));
  assert.ok(topology.edges.some(edge => edge.from === 'device' && edge.to === network.id));
  assert.ok(topology.edges.some(edge => edge.from === network.id && edge.to === roster.id));

  /* The loopback interface is never part of the network path. */
  assert.equal(topology.nodes.some(node => /loopback|127\.0\.0\.1/.test(JSON.stringify(node))), false);
});

test('labels the edges in the direction of the traffic', () => {
  const topology = buildTopology({
    interfaces,
    networks: [
      { name: 'wan', rxRate: 2048, txRate: 512 },
      { name: 'br-lan', rxRate: 1024, txRate: 4096 }
    ],
    clients: [],
    identity: null,
    uptime: null
  });

  const wan = topology.edges.find(edge => edge.from === 'internet');
  assert.deepEqual(wan.rates, [
    { direction: 'down', arrow: '↓', text: '2.0 kB/s', rate: 2048 },
    { direction: 'up', arrow: '↑', text: '512 B/s', rate: 512 }
  ]);

  const lan = topology.edges.find(edge => edge.from === 'device');
  assert.deepEqual(lan.rates, [
    { direction: 'down', arrow: '↓', text: '4.1 kB/s', rate: 4096 },
    { direction: 'up', arrow: '↑', text: '1.0 kB/s', rate: 1024 }
  ]);

  const network = topology.nodes.find(node => node.kind === 'network');
  assert.equal(network.title, 'lan');
  assert.equal(network.subtitle, 'STATIC');
});

test('the topology canvas holds every node', () => {
  const topology = buildTopology({
    interfaces,
    ports: buildPortRows(sample(), interfaces),
    networks: [],
    clients: buildClientRows(sample(), interfaces, hostHints),
    identity: null,
    uptime: null
  });

  for (const node of topology.nodes) {
    assert.ok(node.x + node.width <= topology.width,
      `${node.id} ends at ${node.x + node.width}, canvas is ${topology.width}`);
    assert.ok(node.y + node.height <= topology.height,
      `${node.id} ends at ${node.y + node.height}, canvas is ${topology.height}`);
  }
});

test('lays the network path out in one row from left to right', () => {
  const topology = buildTopology({
    interfaces,
    networks: [ { name: 'wan' }, { name: 'br-lan' } ],
    clients: buildClientRows(sample(), interfaces, hostHints),
    identity: null,
    uptime: null
  });

  const internet = topology.nodes.find(node => node.kind === 'internet');
  const device = topology.nodes.find(node => node.kind === 'device');
  const network = topology.nodes.find(node => node.kind === 'network');
  const roster = topology.nodes.find(node => node.kind === 'clients');

  assert.ok(internet.x < device.x);
  assert.ok(device.x < network.x);
  assert.ok(network.x < roster.x);
  assert.equal(internet.y, device.y);
  assert.equal(device.y, network.y);
  assert.equal(network.y, roster.y);
});

test('a hundred clients still produce one linked roster node', () => {
  const clients = Array.from({ length: 100 }, (_, index) => ({
    ip: `192.168.1.${100 + index}`,
    name: `host${index}`,
    network: 'lan',
    rxRate: 1000 * (index + 1),
    txRate: 100 * (index + 1),
    online: index % 2 === 0
  }));

  const topology = buildTopology({
    interfaces,
    networks: [ { name: 'br-lan' } ],
    clients,
    identity: null,
    uptime: null
  });

  const hostNodes = topology.nodes.filter(node => node.kind === 'client');
  const roster = topology.nodes.find(node => node.kind === 'clients');

  assert.equal(hostNodes.length, 0);
  assert.equal(roster.title, 'View all clients');
  assert.equal(roster.subtitle, '50 / 100 online');
  assert.equal(roster.href, 'admin/bbr/clients');
  assert.equal(topology.edges.filter(edge => edge.from === 'net-lan').length, 1);
  assert.equal(topology.nodes.filter(node => node.kind === 'clients').length, 1);
  assert.equal(topology.height, 132);
});

test('a small network also keeps clients in one linked roster node', () => {
  const clients = Array.from({ length: 3 }, (_, index) => ({
    ip: `192.168.1.${100 + index}`,
    name: `host${index}`,
    network: 'lan',
    rxRate: 100,
    txRate: 100
  }));

  const topology = buildTopology({
    interfaces,
    networks: [ { name: 'br-lan' } ],
    clients,
    identity: null,
    uptime: null
  });

  assert.equal(topology.nodes.filter(node => node.kind === 'client').length, 0);
  assert.equal(topology.nodes.filter(node => node.kind === 'clients').length, 1);
  assert.equal(topology.nodes.find(node => node.kind === 'clients').subtitle, '0 / 3 online');
});

test('gives each direction of a rate its own line, arrow first', () => {
  const topology = buildTopology({
    interfaces,
    networks: [ { name: 'br-lan', rxRate: 1024, txRate: 4096 } ],
    clients: [
      { ip: '192.168.1.137', name: 'DESKTOP-TPT6NTE', network: 'lan', rxRate: 2048, txRate: 512 }
    ],
    identity: null,
    uptime: null
  });

  /* The bridge edge carries one row per direction, each with its arrow
   * first, so a value that changes width never moves the arrow or the other
   * direction. */
  const edge = topology.edges.find(entry => entry.from === 'device');
  assert.deepEqual(edge.rates, [
    { direction: 'down', arrow: '↓', text: '4.1 kB/s', rate: 4096 },
    { direction: 'up', arrow: '↑', text: '1.0 kB/s', rate: 1024 }
  ]);

  /* The rates of a network live on the edge chip; the node shows the address. */
  const network = topology.nodes.find(node => node.kind === 'network');
  assert.deepEqual(network.lines, [ '192.168.1.1/24' ]);
});

test('keeps a per-core CPU history and derives the percentage series', () => {
  const history = createHistory(3);

  pushHistory(history, sample());
  pushHistory(history, sample({ system: { cpu: { all: { busy: 200, total: 1100 }, cores: [ { index: 0, busy: 100, total: 1000 } ] } } }));

  const series = historySeries(history);

  assert.equal(series.length, 1);
  assert.equal(series[0].index, 0);
  assert.equal(series[0].values.length, 1);
  assert.equal(series[0].values[0], 10);
});

test('drops the oldest samples when the history is full', () => {
  const history = createHistory(2);

  for (let i = 0; i < 5; i++)
    pushHistory(history, sample());

  assert.equal(history.samples.length, 2);
});

test('rounds the axis to a stable, readable maximum', () => {
  assert.equal(niceCeil(374000000), 400000000);
  assert.equal(niceCeil(400000000), 400000000);
  assert.equal(niceCeil(401000000), 500000000);
  assert.equal(niceCeil(1598701), 2000000);
  assert.equal(niceCeil(1), 1);
  assert.equal(niceCeil(0), 1);
  assert.equal(niceCeil(-5), 1);
});

test('splits a rate into a number, its unit and the unit index', () => {
  assert.deepEqual(rateValue(512), { number: '512', unit: 'B/s', unitIndex: 0 });
  assert.deepEqual(rateValue(1598701), { number: '1.6', unit: 'MB/s', unitIndex: 2 });
  assert.equal(rateValue(null), null);
});
