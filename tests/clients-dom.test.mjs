import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createDom, byClass, byTag, allText } from './helpers/dom.mjs';

/*
 * Headless render test for the bbr clients page. The view is evaluated
 * against the shared DOM double and the pure panels module, and the tests
 * assert on the rendered table, the online filter and the summary.
 */

const clientsSrc = readFileSync(new URL('../htdocs/luci-static/resources/view/bbr/clients.js', import.meta.url), 'utf8');
const panelsSrc = readFileSync(new URL('../htdocs/luci-static/resources/bbr-panels.js', import.meta.url), 'utf8');
const themeSrc = readFileSync(new URL('../htdocs/luci-static/resources/bbr-theme.js', import.meta.url), 'utf8');
const themeApi = new Function(themeSrc)();
const css = readFileSync(new URL('../htdocs/luci-static/bbr/cascade.css', import.meta.url), 'utf8');

function sampleData(overrides = {}) {
  return {
    statResult: {
      state: 'available',
      value: {
        clients: [
          { mac: '58:11:22:49:16:41', ip: '192.168.1.137', name: 'DESKTOP-TPT6NTE', rx: 1024, tx: 2048, reachable: true, lease: 1795445715 },
          { mac: 'aa:bb:cc:dd:ee:01', ip: '192.168.1.20', name: 'PHONE', rx: 512, tx: 0, reachable: false, lease: 1795445715 },
          { mac: '80:af:ca:b5:2d:e2', ip: '192.168.10.1', name: 'UPSTREAM', rx: 0, tx: 0, reachable: true, lease: null }
        ]
      }
    },
    network: {
      state: 'available',
      value: {
        interface: [
          { interface: 'lan', up: true, device: 'br-lan', proto: 'static',
            'ipv4-address': [ { address: '192.168.1.1', mask: 24 } ], route: [] },
          { interface: 'wan', up: true, device: 'wan', proto: 'dhcp',
            'ipv4-address': [ { address: '192.168.10.107', mask: 24 } ],
            route: [ { target: '0.0.0.0', mask: 0 } ] }
        ]
      }
    },
    at: Date.now(),
    ...overrides
  };
}

function render(data = sampleData()) {
  const dom = createDom();
  const rpc = { declare: () => async () => data.statResult.value };

  const clients = new Function(
    'view', 'E', 'document', 'L', 'ui', 'lifecycle', 'panels', 'rpc', 'theme', clientsSrc
  )(undefined, dom.E, dom.document, dom.L, dom.ui, dom.lifecycle, new Function(panelsSrc)(), rpc, themeApi);

  const instance = Object.create(clients);
  instance.render(data);

  return { root: instance.__root, instance, clients };
}

function bodyRows(root) {
  const table = byClass(root, 'bbr-clients-table')[0];
  assert.ok(table, 'the page renders a table');
  return byTag(table, 'tr').filter(row => byClass(row, 'bbr-client-name').length);
}

/* --- Tests -------------------------------------------------------------- */

test('lists the local clients with their identity, network and state', () => {
  const { root } = render();
  const rows = bodyRows(root);

  assert.equal(rows.length, 2, 'the upstream neighbour is not a client');

  const desktop = rows.find(row => allText(row).includes('DESKTOP-TPT6NTE'));
  assert.match(allText(desktop), /192\.168\.1\.137/);
  assert.match(allText(desktop), /58:11:22:49:16:41/);
  assert.match(allText(desktop), /lan/);
  assert.match(allText(desktop), /Online/);

  const phone = rows.find(row => allText(row).includes('PHONE'));
  assert.match(allText(phone), /Offline/);

  assert.doesNotMatch(allText(root), /UPSTREAM|192\.168\.10\.1/);
});

test('puts the online clients first and then sorts by address', () => {
  const { root } = render(sampleData({
    statResult: {
      state: 'available',
      value: {
        clients: [
          { mac: 'aa:bb:cc:dd:ee:01', ip: '192.168.1.20', name: 'OFFLINE-LOW', rx: 0, tx: 0, reachable: false, lease: null },
          { mac: 'aa:bb:cc:dd:ee:02', ip: '192.168.1.30', name: 'ONLINE-HIGH', rx: 0, tx: 0, reachable: true, lease: null },
          { mac: 'aa:bb:cc:dd:ee:03', ip: '192.168.1.10', name: 'ONLINE-LOW', rx: 0, tx: 0, reachable: true, lease: null }
        ]
      }
    }
  }));

  const names = bodyRows(root).map(row => allText(byClass(row, 'bbr-client-name')[0]));
  assert.deepEqual(names, [ 'ONLINE-LOW', 'ONLINE-HIGH', 'OFFLINE-LOW' ]);
});

test('summarizes how many known clients are online', () => {
  const { root } = render();
  const summary = byClass(root, 'bbr-clients-summary')[0];

  assert.ok(summary);
  assert.match(allText(summary), /1\s*\/\s*2/);
  assert.match(allText(summary), /online \/ known/);
});

test('filters by name, address and network', () => {
  const { root, instance } = render();
  const filter = byClass(root, 'bbr-client-filter')[0];

  filter.value = 'phone';
  filter.listeners.get('input')[0]();
  assert.deepEqual(bodyRows(root).map(row => allText(byClass(row, 'bbr-client-name')[0])), [ 'PHONE' ]);

  filter.value = '192.168.1.137';
  filter.listeners.get('input')[0]();
  assert.deepEqual(bodyRows(root).map(row => allText(byClass(row, 'bbr-client-name')[0])), [ 'DESKTOP-TPT6NTE' ]);

  filter.value = '';
  filter.listeners.get('input')[0]();
  assert.equal(bodyRows(root).length, 2);
  assert.ok(instance);
});

test('the online-only switch hides the offline clients', () => {
  const { root } = render();
  const toggle = byClass(root, 'bbr-clients-toggle')[0];

  toggle.checked = true;
  toggle.listeners.get('change')[0]();

  const names = bodyRows(root).map(row => allText(byClass(row, 'bbr-client-name')[0]));
  assert.deepEqual(names, [ 'DESKTOP-TPT6NTE' ]);

  toggle.checked = false;
  toggle.listeners.get('change')[0]();
  assert.equal(bodyRows(root).length, 2);
});

test('gives the client traffic a fixed arrow column', () => {
  const { root } = render();
  const row = bodyRows(root)[0];
  const directions = byClass(row, 'bbr-rate-direction');

  assert.equal(directions.length, 2);
  assert.deepEqual(byClass(row, 'bbr-rate-arrow').map(arrow => allText(arrow)), [ '↓', '↑' ]);

  for (const direction of directions) {
    assert.equal(direction.children[0].attrs.class, 'bbr-rate-arrow');
    assert.equal(direction.children[1].attrs.class, 'bbr-rate-value');
  }

  for (const value of byClass(row, 'bbr-rate-value'))
    assert.doesNotMatch(allText(value), /[↓↑]/);
});

test('explains a missing source instead of showing an empty table', () => {
  const { root } = render(sampleData({ statResult: { state: 'error', error: new Error('denied') } }));

  assert.match(allText(root), /Unavailable \(no permission or RPC error\)/);
  assert.equal(byClass(root, 'bbr-clients-table').length, 0);
});

test('the page classes are styled', () => {
  for (const selector of [
    '.bbr-clients-summary', '.bbr-clients-online', '.bbr-clients-known',
    '.bbr-clients-caption', '.bbr-clients-table',
    '.bbr-client-status-online', '.bbr-client-status-offline', '.bbr-client-mac',
    '.bbr-clients-toggle-label'
  ])
    assert.ok(css.includes(selector), `missing style for ${selector}`);
});
