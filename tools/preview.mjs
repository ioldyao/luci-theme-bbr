/*
 * Offline preview of the bbr dashboard.
 *
 * Renders the real dashboard module against the test DOM double, then writes
 * a standalone HTML file with the theme stylesheets inlined, so the result can
 * be opened in a browser and inspected without a router.
 *
 * Usage: node tools/preview.mjs [outfile]
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { createDom, walk } from '../tests/helpers/dom.mjs';

const root = new URL('..', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');

const dashboardSrc = read('htdocs/luci-static/resources/view/bbr/dashboard.js');
const panelsSrc = read('htdocs/luci-static/resources/bbr-panels.js');
const themeSrc = read('htdocs/luci-static/resources/bbr-theme.js');

const VOID_TAGS = new Set([ 'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
	'link', 'meta', 'param', 'source', 'track', 'wbr' ]);

function escapeText(value) {
	return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(value) {
	return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

function serialize(node) {
	if (node == null)
		return '';

	if (typeof node === 'string')
		return escapeText(node);

	const tag = node.tag;
	const attrs = { ...node.attrs };

	if (node.hidden)
		attrs.hidden = 'hidden';

	if (node.style && Object.keys(node.style).length)
		attrs.style = Object.entries(node.style).map(([ key, value ]) => `${key}:${value}`).join(';');

	const serialized = Object.entries(attrs)
		.map(([ key, value ]) => ` ${key}="${escapeAttr(value)}"`)
		.join('');

	const children = (node.children || []).map(serialize).join('');

	if (VOID_TAGS.has(tag))
		return `<${tag}${serialized}>`;

	return `<${tag}${serialized}>${children}</${tag}>`;
}

/* A sample that looks like a real BPI-R4 Pro: eight gigabit ports, one WAN,
 * a few clients and a busy WAN link. */
function sampleData() {
	return {
		slow: {
			board: {
				state: 'available',
				value: {
					hostname: 'OpenWrt', model: 'Bananapi BPI-R4 Pro 8X', kernel: '6.18.64',
					release: { revision: 'r38494', description: 'ImmortalWrt 24.10 r38494' }
				}
			},
			info: { state: 'available', value: { load: [ 4200, 3100, 2400 ], uptime: 92463 } },
			network: {
				state: 'available',
				value: {
					interface: [
						{ interface: 'lan', up: true, device: 'br-lan', proto: 'static',
							'ipv4-address': [ { address: '192.168.9.1', mask: 24 } ], route: [] },
						{ interface: 'wan', up: true, device: 'wan', proto: 'dhcp',
							'ipv4-address': [ { address: '100.64.0.107', mask: 24 } ],
							route: [ { target: '0.0.0.0', mask: 0 } ] },
						{ interface: 'loopback', up: true, device: 'lo', proto: 'static',
							'ipv4-address': [ { address: '127.0.0.1', mask: 8 } ], route: [] }
					]
				}
			}
		},
		statResult: {
			state: 'available',
			value: {
				system: {
					cpu: { all: { busy: 1000, total: 10000 }, cores: [ { index: 0, busy: 500, total: 5000 } ] },
					temperature: { type: 'cpu-thermal', celsius: 52.5 },
					memory: { total: 8192, available: 5240, cached: 1200, free: 4040 },
					storage: [
						{ mount: '/', fstype: 'overlay', used: 372, total: 1000 },
						{ mount: '/tmp', fstype: 'tmpfs', used: 24, total: 250 }
					]
				},
				ports: [
					{ name: 'lan1', state: 'up', master: 'br-lan', speed: 2500, rx: 1000, tx: 2000,
						rxPackets: 10, txPackets: 20, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
					{ name: 'lan2', state: 'up', master: 'br-lan', speed: 2500, rx: 800, tx: 900,
						rxPackets: 10, txPackets: 20, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
					{ name: 'lan3', state: 'up', master: 'br-lan', speed: 1000, rx: 400, tx: 300,
						rxPackets: 10, txPackets: 20, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
					{ name: 'lan4', state: 'up', master: 'br-lan', speed: 1000, rx: 220, tx: 90,
						rxPackets: 10, txPackets: 20, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
					{ name: 'lan5', state: 'down', master: 'br-lan', speed: null, rx: 0, tx: 0,
						rxPackets: 0, txPackets: 0, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
					{ name: 'lan6', state: 'up', master: 'br-lan', speed: 1000, rx: 60, tx: 40,
						rxPackets: 10, txPackets: 20, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
					{ name: 'wan', state: 'up', master: null, speed: 2500, rx: 5000, tx: 6000,
						rxPackets: 50, txPackets: 60, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 }
				],
				networks: [
					{ name: 'br-lan', rx: 1000, tx: 2000 },
					{ name: 'wan', rx: 5000, tx: 6000 }
				],
				clients: [
					{ mac: '58:11:22:49:16:41', ip: '192.168.9.137', name: 'DESKTOP-TPT6NTE', rx: 100, tx: 200, reachable: true, lease: 1795445715 },
					{ mac: 'aa:bb:cc:dd:ee:01', ip: '192.168.9.20', name: 'iPhone', rx: 0, tx: 0, reachable: true, lease: 1795445715 },
					{ mac: '80:af:ca:b5:2d:e2', ip: '192.168.9.44', name: 'AppleTV', rx: 0, tx: 0, reachable: false, lease: null }
				],
				offload: { hardware: 1842, software: 613, plain: 128, total: 2583 },
				truncated: { ports: false, clients: false }
			}
		},
		at: Date.now()
	};
}

const dom = createDom();

/*
 * Two samples of the same counters, the second one with the counters moved on:
 * the rates, the CPU load and the charts are all derived from the difference
 * between two samples, so a single sample would show zeroes everywhere.
 */
function sampleStat(advance) {
	return {
		system: {
			cpu: {
				all: { busy: 382112 + advance * 420, total: 24779014 + advance * 20000 },
				cores: [ { index: 0, busy: 98458 + advance * 120, total: 6190808 + advance * 5000 } ]
			},
			temperature: { type: 'cpu-thermal', celsius: 52.5 },
			memory: { total: 8130760, available: 5242880, cached: 1200000, free: 4042880 },
			storage: [
				{ mount: '/', fstype: 'overlay', used: 372, total: 1000 },
				{ mount: '/tmp', fstype: 'tmpfs', used: 24, total: 250 }
			]
		},
		ports: [
			{ name: 'lan1', state: 'up', master: 'br-lan', speed: 2500, rx: 1000 + advance * 280000000, tx: 2000 + advance * 40000000,
				rxPackets: 10, txPackets: 20, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
			{ name: 'lan2', state: 'up', master: 'br-lan', speed: 2500, rx: 800 + advance * 60000000, tx: 900 + advance * 8000000,
				rxPackets: 10, txPackets: 20, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
			{ name: 'lan3', state: 'up', master: 'br-lan', speed: 1000, rx: 400 + advance * 24000000, tx: 300 + advance * 6000000,
				rxPackets: 10, txPackets: 20, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
			{ name: 'lan4', state: 'up', master: 'br-lan', speed: 1000, rx: 220 + advance * 12000000, tx: 90 + advance * 2000000,
				rxPackets: 10, txPackets: 20, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
			{ name: 'lan5', state: 'down', master: 'br-lan', speed: null, rx: 0, tx: 0,
				rxPackets: 0, txPackets: 0, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
			{ name: 'lan6', state: 'up', master: 'br-lan', speed: 1000, rx: 60 + advance * 4000000, tx: 40 + advance * 1000000,
				rxPackets: 10, txPackets: 20, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
			{ name: 'wan', state: 'up', master: null, speed: 2500, rx: 5000 + advance * 600000000, tx: 6000 + advance * 80000000,
				rxPackets: 50, txPackets: 60, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 }
		],
		networks: [
			{ name: 'br-lan', rx: 1000 + advance * 340000000, tx: 2000 + advance * 50000000 },
			{ name: 'wan', rx: 5000 + advance * 600000000, tx: 6000 + advance * 80000000 }
		],
		clients: Array.from({ length: 30 }, (_, index) => ({
			mac: `aa:bb:cc:dd:${String(Math.floor(index / 100)).padStart(2, '0')}:${String(index % 100).padStart(2, '0')}`,
			ip: `192.168.9.${20 + index}`,
			name: index === 0 ? 'DESKTOP-TPT6NTE' : (index === 1 ? 'iPhone' : (index === 2 ? 'AppleTV' : `device-${index}`)),
			rx: 100 + advance * 300000000 / (index + 1),
			tx: 200 + advance * 40000000 / (index + 1),
			reachable: index < 20,
			lease: 1795445715
		})),
		offload: { hardware: 1842, software: 613, plain: 128, total: 2583 },
		truncated: { ports: false, clients: false }
	};
}

const stat = sampleStat(0);
let polls = 0;

const dashboard = new Function(
	'view', 'E', 'document', 'L', 'ui', 'lifecycle', 'panels', 'rpc', 'theme', dashboardSrc
)(undefined, dom.E, dom.document, dom.L, dom.ui, dom.lifecycle,
	new Function(panelsSrc)(), { declare: () => async () => sampleStat(++polls) }, new Function(themeSrc)());

const instance = Object.create(dashboard);

instance.render(sampleData());

/* A second sample turns the counters into rates, so the preview shows the
 * bars and the chart the way the page looks after a poll. */
instance.__state.previous = stat;
instance.__state.at = Date.now() - 2000;

await instance.pollStat();

/* Fill the five minute history with a plausible curve around the live rate
 * of the first poll, so the last synthetic point flows into the live one
 * instead of ending in a spike. */
const history = instance.__state.history;

for (let step = 0; step < 120; step++) {
	history.samples.push({
		at: Date.now() - (120 - step) * 2500,
		cores: [ { index: 0, busy: 300 + Math.round(Math.sin(step / 7) * 180 + step), total: 5000 } ]
	});
}

const live = instance.__state.traffic.samples[instance.__state.traffic.samples.length - 1] || { down: 0, up: 0 };
instance.__state.traffic.samples.length = 0;

for (let step = 0; step < 150; step++) {
	const swell = 0.78 + 0.16 * Math.sin(step / 9) + 0.06 * Math.sin(step / 2.3);
	const ending = step / 149;
	const down = live.down * (swell + (1 - swell) * ending * ending);
	const up = live.up * (0.75 + 0.2 * Math.cos(step / 7));

	instance.__state.traffic.samples.push({
		at: Date.now() - (150 - step) * 2000,
		down: Math.max(0, Math.round(down)),
		up: Math.max(0, Math.round(up))
	});
}

/* Keep the poll interval the same as the first one. */
instance.__state.at = Date.now() - 2000;
await instance.pollStat();

const body = serialize(instance.__root);
const css = [
	read('htdocs/luci-static/bbr/base.css'),
	read('htdocs/luci-static/bbr/cascade.css'),
	read('htdocs/luci-static/bbr/dashboard.css')
].join('\n');

const html = `<!DOCTYPE html>
<html lang="en" data-darkmode="false">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>BBR dashboard preview</title>
<style>${css}</style>
</head>
<body>
<div id="bbr-shell" style="display:block">
<main id="maincontent">
${body}
</main>
</div>
</body>
</html>`;

const out = process.argv[2] || '/tmp/bbr-preview.html';

if (process.argv.includes('--live')) {
	writeFileSync(out, liveHtml(css));
	console.log(`wrote ${out} (live preview)`);
}
else {
	writeFileSync(out, html);
	console.log(`wrote ${out} (${html.length} bytes)`);
}

/*
 * The live preview runs the real modules in the browser with a small LuCI
 * stand-in (E, L, rpc, lifecycle), so the chart polls, the pointer reads out
 * samples and the theme still needs no router.
 */
function liveHtml(styles) {
	const initialSlow = sampleData().slow;
	const initialStat = sampleStat(0);

	return `<!DOCTYPE html>
<html lang="en" data-darkmode="false">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>BBR dashboard live preview</title>
<style>${styles}</style>
</head>
<body>
<div id="bbr-shell" style="display:block">
<main id="maincontent"><div id="view"></div></main>
</div>
<script>
const SOURCES = ${JSON.stringify({
	panels: read('htdocs/luci-static/resources/bbr-panels.js'),
	dashboard: read('htdocs/luci-static/resources/view/bbr/dashboard.js'),
	theme: read('htdocs/luci-static/resources/bbr-theme.js')
})};
const SLOW = ${JSON.stringify(initialSlow)};
const INITIAL = ${JSON.stringify(initialStat)};
</script>
<script>
(function() {
	function elem(tag, attrs, children) {
		const node = document.createElement(tag);

		for (const key of Object.keys(attrs || {})) {
			const value = attrs[key];

			if (value == null)
				continue;

			if (key === 'click') {
				node.addEventListener('click', value);
				continue;
			}

			node.setAttribute(key === 'class' ? 'class' : key, value);
		}

		const list = Array.isArray(children) ? children.flat(Infinity) : (children != null ? [ children ] : []);

		for (const child of list) {
			if (child == null)
				continue;

			node.appendChild(typeof child === 'object' ? child : document.createTextNode(String(child)));
		}

		return node;
	}

	const L = { url: path => '/cgi-bin/luci/' + path, env: {} };
	const lifecycle = {
		currentGeneration: () => null,
		isCurrent: () => true,
		setIntervalIn: (fn, ms) => window.setInterval(fn, ms),
		onDocument: (type, fn) => document.addEventListener(type, fn)
	};

	/* Counters advance on every poll, like the plugin's. */
	let step = 0;
	const counters = () => {
		step += 1;
		const advance = step;

		return {
			system: {
				cpu: {
					all: { busy: 382112 + advance * 420, total: 24779014 + advance * 20000 },
					cores: [ { index: 0, busy: 98458 + advance * 120, total: 6190808 + advance * 5000 } ]
				},
				temperature: { type: 'cpu-thermal', celsius: 52.5 },
				memory: { total: 8130760, available: 5242880, cached: 1200000, free: 4042880 },
				storage: [
					{ mount: '/', fstype: 'overlay', used: 372, total: 1000 },
					{ mount: '/tmp', fstype: 'tmpfs', used: 24, total: 250 }
				]
			},
			ports: [
				{ name: 'lan1', state: 'up', master: 'br-lan', speed: 2500, rx: 1000 + advance * 280000000, tx: 2000 + advance * 40000000,
					rxPackets: 0, txPackets: 0, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
				{ name: 'lan2', state: 'up', master: 'br-lan', speed: 2500, rx: 800 + advance * 60000000, tx: 900 + advance * 8000000,
					rxPackets: 0, txPackets: 0, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
				{ name: 'lan3', state: 'up', master: 'br-lan', speed: 1000, rx: 400 + advance * 24000000, tx: 300 + advance * 6000000,
					rxPackets: 0, txPackets: 0, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
				{ name: 'lan4', state: 'up', master: 'br-lan', speed: 1000, rx: 220 + advance * 12000000, tx: 90 + advance * 2000000,
					rxPackets: 0, txPackets: 0, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
				{ name: 'lan5', state: 'down', master: 'br-lan', speed: null, rx: 0, tx: 0,
					rxPackets: 0, txPackets: 0, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
				{ name: 'lan6', state: 'up', master: 'br-lan', speed: 1000, rx: 60 + advance * 4000000, tx: 40 + advance * 1000000,
					rxPackets: 0, txPackets: 0, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 },
				{ name: 'wan', state: 'up', master: null, speed: 2500, rx: 5000 + advance * 600000000, tx: 6000 + advance * 80000000,
					rxPackets: 0, txPackets: 0, rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0 }
			],
			networks: [
				{ name: 'br-lan', rx: 1000 + advance * 340000000, tx: 2000 + advance * 50000000 },
				{ name: 'wan', rx: 5000 + advance * 600000000, tx: 6000 + advance * 80000000 }
			],
			clients: Array.from({ length: 30 }, (_, index) => ({
				mac: 'aa:bb:cc:dd:ee:' + String(index).padStart(2, '0'),
				ip: '192.168.9.' + (20 + index),
				name: 'device-' + index,
				rx: 100 + advance * 300000000 / (index + 1),
				tx: 200 + advance * 40000000 / (index + 1),
				reachable: index < 20,
				lease: 1795445715
			})),
			offload: { hardware: 1842, software: 613, plain: 128, total: 2583 },
			truncated: { ports: false, clients: false }
		};
	};

	const rpc = {
		declare: ({ object, method }) => async () => {
			const key = object + '.' + method;

			if (key === 'luci.bbr.stat')
				return counters();
			if (key === 'system.board')
				return SLOW.board.value;
			if (key === 'system.info')
				return SLOW.info.value;
			if (key === 'network.interface.dump')
				return SLOW.network.value;

			throw new Error('unexpected rpc ' + key);
		}
	};

	const panels = new Function(SOURCES.panels)();
	const theme = new Function(SOURCES.theme)();
	const dashboard = new Function('view', 'E', 'document', 'L', 'ui', 'lifecycle', 'panels', 'rpc', 'theme', SOURCES.dashboard)(
		undefined, elem, document, L, { changes: { displayChanges() {} } }, lifecycle, panels, rpc, theme);

	const instance = Object.create(dashboard);
	const root = instance.render({ slow: SLOW, statResult: { state: 'available', value: INITIAL }, at: Date.now() });

	document.getElementById('view').appendChild(root);
})();
</script>
</body>
</html>`;
}
