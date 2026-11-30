'use strict';
'require view';
'require rpc';
'require ui';
'require bbr-lifecycle as lifecycle';
'require bbr-panels as panels';
'require bbr-theme as theme';

/*
 * BBR theme dashboard.
 *
 * The page is built from four panels - network path, clients, ports and
 * system - on top of the read-only `luci.bbr.stat` plugin and the RPCs
 * LuCI already offers. Every rate and percentage is derived in the browser
 * from two consecutive samples, so the backend stays a plain counter source.
 *
 * The module is split into a pure model (the normalizers below and the
 * bbr-panels module) and a DOM renderer. The model never touches the DOM
 * nor the network, so it can be exercised by the node test suite; the
 * renderer only consumes the model.
 *
 * Every data source is loaded through an independently settled promise, so a
 * single denied or missing RPC never blanks the whole page: each panel
 * carries its own state (loading | available | unavailable | error).
 */

/* The RPC declarations are pure configuration; outside LuCI (node tests)
 * they are not evaluated at all, keeping the normalizers dependency free. */
const callSystemBoard = typeof rpc !== 'undefined' ? rpc.declare({ object: 'system', method: 'board' }) : null;
const callSystemInfo = typeof rpc !== 'undefined' ? rpc.declare({ object: 'system', method: 'info' }) : null;
const callNetworkDump = typeof rpc !== 'undefined' ? rpc.declare({ object: 'network.interface', method: 'dump' }) : null;
const callBBRStat = typeof rpc !== 'undefined' ? rpc.declare({ object: 'luci.bbr', method: 'stat' }) : null;

/*
 * LuCI provides a global translation helper (cbi.js). The module aliases it
 * so the literal msgids below stay visible to the translation scanner and so
 * the module also works without browser globals (node test suite).
 */
const _ = (typeof window !== 'undefined' && typeof window._ === 'function')
	? window._
	: (text) => text;

/* The fast poll carries the counters, the slow poll the parts that rarely
 * change (board identity, load averages, the interface list). */
const POLL_INTERVAL = 2000;
const SLOW_INTERVAL = 15000;
const HISTORY_LIMIT = 150;
const RATE_WINDOW = 10;

const LOAD_SCALE = 65535;

/* Convert the fixed point load averages reported by "system info". */
function normalizeLoad(load) {
	if (!Array.isArray(load) || load.length < 3)
		return null;

	const values = load.slice(0, 3);

	if (!values.every(value => Number.isFinite(value)))
		return null;

	return values.map(value => value / LOAD_SCALE);
}

/* Human readable uptime, e.g. "11h 1m 47s". */
function formatUptime(seconds) {
	if (!Number.isFinite(seconds) || seconds < 0)
		return null;

	const days = Math.floor(seconds / 86400);
	const hours = Math.floor(seconds % 86400 / 3600);
	const minutes = Math.floor(seconds % 3600 / 60);
	const rest = Math.floor(seconds % 60);

	return [ days ? `${days}d` : '', hours ? `${hours}h` : '', minutes ? `${minutes}m` : '', `${rest}s` ]
		.filter(part => part !== '').join(' ');
}

/* Board identity as shown in the system summary. */
function normalizeBoard(board) {
	const release = board && board.release && typeof board.release === 'object' ? board.release : {};

	return {
		hostname: (board && board.hostname) || null,
		model: (board && board.model) || null,
		kernel: (board && board.kernel) || null,
		description: release.description || null,
		revision: release.revision || null
	};
}

/* Settle a single data source so one failure never affects the other panels. */
function settle(fn) {
	return Promise.resolve().then(() => fn()).then(
		value => ({ state: 'available', value: value }),
		error => ({ state: 'error', error: error })
	);
}

/* The parts of the page that change slowly. */
function loadSlow() {
	return Promise.all([
		settle(() => callSystemBoard()),
		settle(() => callSystemInfo()),
		settle(() => callNetworkDump())
	]).then(results => ({
		board: results[0],
		info: results[1],
		network: results[2]
	}));
}

/* The counters of the plugin. */
function loadStat() {
	return settle(() => callBBRStat());
}

/* --- DOM helpers -------------------------------------------------------- */

/* Explicit label for a panel that cannot show a value. */
function stateLabel(result) {
	if (!result || result.state === 'loading')
		return _('Loading...');

	if (result.state === 'error')
		/* TRANSLATOR: state line of a panel whose data source failed */
		return _('Unavailable (no permission or RPC error)');

	if (result.state === 'unavailable')
		return _('Unavailable');

	return null;
}


function svgElement(name, attrs, children) {
	const node = document.createElementNS('http://www.w3.org/2000/svg', name);

	for (const key of Object.keys(attrs || {}))
		node.setAttribute(key, attrs[key]);

	const list = Array.isArray(children) ? children : (children ? [ children ] : []);

	for (const child of list)
		node.appendChild(child);

	return node;
}

/* --- Icons ---------------------------------------------------------------- */

/* The small line icons the tiles and cards carry. Drawn on a 16px grid with
 * the current colour, so they inherit the tile's tone. */
const ICONS = {
	globe: [
		[ 'circle', { cx: 8, cy: 8, r: 6.2 } ],
		[ 'path', { d: 'M1.8 8h12.4' } ],
		[ 'path', { d: 'M8 1.8c1.9 1.7 2.9 3.8 2.9 6.2S9.9 12.5 8 14.2C6.1 12.5 5.1 10.4 5.1 8S6.1 3.5 8 1.8z' } ]
	],
	router: [
		[ 'rect', { x: 2, y: 8, width: 12, height: 5, rx: 1.2 } ],
		[ 'path', { d: 'M4.5 8V4.8M11.5 8V4.8' } ]
	],
	grid: [
		[ 'rect', { x: 2, y: 2, width: 5, height: 5, rx: 1 } ],
		[ 'rect', { x: 9, y: 2, width: 5, height: 5, rx: 1 } ],
		[ 'rect', { x: 2, y: 9, width: 5, height: 5, rx: 1 } ],
		[ 'rect', { x: 9, y: 9, width: 5, height: 5, rx: 1 } ]
	],
	link: [
		[ 'path', { d: 'M6.4 9.6 9.6 6.4' } ],
		[ 'path', { d: 'M7.5 4.5 9 3a3.2 3.2 0 0 1 4.5 4.5L12 9' } ],
		[ 'path', { d: 'M8.5 11.5 7 13a3.2 3.2 0 0 1-4.5-4.5L4 7' } ]
	],
	users: [
		[ 'circle', { cx: 6, cy: 6, r: 2.4 } ],
		[ 'path', { d: 'M1.8 13.3a4.6 4.6 0 0 1 8.4 0' } ],
		[ 'path', { d: 'M10.6 4.1a2.4 2.4 0 0 1 0 4.2' } ],
		[ 'path', { d: 'M12.2 9.4a4.6 4.6 0 0 1 2 3.9' } ]
	],
	activity: [
		[ 'path', { d: 'M1.5 8.5h3l2-4.5 3 8 2-3.5h3' } ]
	],
	cpu: [
		[ 'rect', { x: 3.5, y: 3.5, width: 9, height: 9, rx: 2 } ],
		[ 'rect', { x: 6.5, y: 6.5, width: 3, height: 3 } ],
		[ 'path', { d: 'M6 1.5v2M10 1.5v2M6 12.5v2M10 12.5v2M1.5 6h2M1.5 10h2M12.5 6h2M12.5 10h2' } ]
	],
	memory: [
		[ 'rect', { x: 2, y: 4, width: 12, height: 8, rx: 1.5 } ],
		[ 'path', { d: 'M4.5 6.5v3M7 6.5v3M9.5 6.5v3M12 6.5v3' } ]
	],
	thermo: [
		[ 'path', { d: 'M8 2.2a1.9 1.9 0 0 1 1.9 1.9v4.8a3.4 3.4 0 1 1-3.8 0V4.1A1.9 1.9 0 0 1 8 2.2z' } ],
		[ 'circle', { cx: 8, cy: 11.4, r: 1.3 } ]
	],
	chart: [
		[ 'path', { d: 'M2 13.5V2.5' } ],
		[ 'path', { d: 'M2 13.5h12' } ],
		[ 'path', { d: 'M4.5 10.5l3-3.5 2.5 2 3.5-4.5' } ]
	],
	route: [
		[ 'circle', { cx: 3.5, cy: 11, r: 1.8 } ],
		[ 'circle', { cx: 12.5, cy: 4.5, r: 1.8 } ],
		[ 'path', { d: 'M5.3 10.2l4.9-3.9a2.2 2.2 0 0 0 .8-1.7V4.5' } ],
		[ 'path', { d: 'M9.6 9.5h1a2.1 2.1 0 0 1 2.1 2.1v.2' } ]
	]
};

function icon(name) {
	const shapes = ICONS[name] || [];

	return svgElement('svg', { 'class': 'bbr-ico', viewBox: '0 0 16 16', 'aria-hidden': 'true' },
		shapes.map(([ tag, attrs ]) => svgElement(tag, attrs)));
}

/* The verdict gauge: a ring with a check (or an exclamation). */
function gauge(tone) {
	const mark = tone === 'warn'
		? svgElement('path', { 'class': 'bbr-gauge-mark', d: 'M24 15v11M24 31v.4' })
		: svgElement('path', { 'class': 'bbr-gauge-mark', d: 'M16.4 24.6l5.3 5.3 10.4-10.5' });

	return svgElement('svg', { 'class': `bbr-gauge bbr-gauge-${tone}`, viewBox: '0 0 48 48', 'aria-hidden': 'true' }, [
		svgElement('circle', { 'class': 'bbr-gauge-track', cx: 24, cy: 24, r: 20.5 }),
		mark
	]);
}

/* --- Panels ------------------------------------------------------------- */

/*
 * The network path: the Internet, this device, the local networks and the
 * client roster, as one chain of stops on a dotted canvas. The dots between
 * the stops move at the rate of the link they sit on.
 */
const PATH_ICONS = { internet: 'globe', device: 'router', network: 'grid', clients: 'users' };

/* A dot crosses the link in this many seconds: faster links, faster dots.
 * Durations are quantised so a small rate change does not retime a running
 * animation. */
function packetDuration(rate) {
	const value = Math.max(1, Number.isFinite(rate) ? rate : 1);
	const seconds = Math.max(0.9, Math.min(2.8, 3.4 - Math.log10(value) * 0.28));

	return (Math.round(seconds * 5) / 5).toFixed(1);
}

/* The identity of a path shape: a rebuild is only needed when a node or a
 * link appears or disappears, never when a rate changes. */
function pathSignature(model) {
	return model.nodes.map(node => [ node.id, node.kind, node.title, node.href || '' ].join('|')).join('~') +
		'#' + model.edges.map(edge => `${edge.from}>${edge.to}`).join(',');
}

/*
 * The network path as one chain of stops. The DOM is built once and then
 * updated in place: the packet dots are CSS animations, so rebuilding the
 * strip on every poll would restart them from the beginning of the track and
 * the path would visibly stutter every two seconds.
 */
function buildPathStrip(model) {
	const parts = [];
	const links = [];
	const nodes = [];

	model.nodes.forEach((node, index) => {
		const previous = model.nodes[index - 1];

		if (previous) {
			const edge = model.edges.find(entry => entry.from === previous.id && entry.to === node.id);
			const built = buildPathLink(edge);

			links.push(built.ref);
			parts.push(built.element);
		}

		const built = buildPathNode(node);

		nodes.push(built.ref);
		parts.push(built.element);
	});

	const root = E('div', { 'class': 'bbr-path' }, parts);

	return { root, links, nodes, signature: pathSignature(model) };
}

function buildPathLink(edge) {
	const packet = direction => E('i', { 'class': `bbr-packet bbr-packet-${direction}` });

	const ref = {
		element: null,
		from: edge ? edge.from : null,
		to: edge ? edge.to : null,
		packetDown: packet('down'),
		packetUp: packet('up'),
		rateDown: E('span', { 'class': 'bbr-path-rate bbr-path-rate-down' }),
		rateUp: E('span', { 'class': 'bbr-path-rate bbr-path-rate-up' }),
		arrow: E('span', { 'class': 'bbr-path-arrow' }, '→'),
		phases: { down: null, up: null }
	};

	ref.element = E('div', { 'class': 'bbr-path-link', 'aria-hidden': 'true' }, [
		E('span', { 'class': 'bbr-path-track' }, [ ref.packetDown, ref.packetUp ]),
		ref.rateDown,
		ref.rateUp,
		ref.arrow
	]);

	updatePathLink(ref, (edge && edge.rates) || []);

	return { element: ref.element, ref };
}

function updatePathLink(ref, rates) {
	const byDirection = {};
	const now = Date.now();

	(rates || []).forEach(rate => {
		byDirection[rate.direction] = rate;
	});

	const apply = (direction, rateEl, packet) => {
		const rate = byDirection[direction];

		rateEl.hidden = !rate;

		if (rate)
			rateEl.textContent = `${rate.arrow} ${rate.text}`;

		if (rate && rate.rate > 0) {
			const duration = packetDuration(rate.rate);
			let phase = ref.phases[direction];

			packet.hidden = false;

			if (phase && now - phase.at > 30000)
				phase = ref.phases[direction] = null;

			/* Preserve the animation's phase across rate updates. A changed
			 * duration changes speed, not position: its negative delay is the
			 * elapsed fraction of the previous cycle at the new duration. */
			if (!phase) {
				phase = ref.phases[direction] = { duration: Number(duration), at: now };
				packet.style.animationDuration = `${duration}s`;
				packet.style.animationDelay = `-${((now / 1000) % Number(duration)).toFixed(2)}s`;
			}
			else if (phase.duration !== Number(duration)) {
				const elapsed = (now - phase.at) / 1000;
				const fraction = (elapsed % phase.duration) / phase.duration;
				const newElapsed = fraction * Number(duration);

				phase.duration = Number(duration);
				phase.at = now - newElapsed * 1000;
				packet.style.animationDuration = `${duration}s`;
				packet.style.animationDelay = `-${((now / 1000) % Number(duration)).toFixed(2)}s`;
			}
		}
		else {
			packet.hidden = true;
			ref.phases[direction] = null;
		}
	};

	apply('down', ref.rateDown, ref.packetDown);
	apply('up', ref.rateUp, ref.packetUp);

	ref.arrow.hidden = (rates || []).length > 0;
	ref.element.classList.toggle('bbr-path-link-quiet', !(rates || []).length);
}

function buildPathNode(node) {
	const body = E('div', { 'class': 'bbr-path-body' });
	const content = [
		E('span', { 'class': 'bbr-path-icon' }, icon(PATH_ICONS[node.kind] || 'grid')),
		body
	];
	const className = `bbr-path-node bbr-path-node-${node.kind}`;
	const element = node.href
		? E('a', { 'class': `${className} bbr-path-linkable`, href: L.url(node.href) }, content)
		: E('div', { 'class': className }, content);

	const ref = { element, body, signature: null };

	updatePathNode(ref, node);

	return { element, ref };
}

function updatePathNode(ref, node) {
	const signature = [ node.title, node.subtitle || '', ...(node.lines || []) ].join('\u0000');

	if (ref.signature === signature)
		return;

	ref.signature = signature;

	const parts = [ E('span', { 'class': 'bbr-path-title' }, node.title) ];

	if (node.subtitle)
		parts.push(E('span', { 'class': 'bbr-path-sub' }, node.subtitle));

	(node.lines || []).forEach(line => parts.push(E('span', { 'class': 'bbr-path-line' }, line)));
	ref.body.replaceChildren(...parts);
}

function updatePathStrip(instance, model) {
	const refs = instance.__refs;

	if (!refs || !refs.topology)
		return;

	const topology = panels.buildTopology(model);
	const cache = refs.topology.cache;
	const signature = pathSignature(topology);

	if (!cache || cache.signature !== signature) {
		refs.topology.cache = buildPathStrip(topology);
		refs.topology.host.replaceChildren(refs.topology.cache.root);
		return;
	}

	topology.nodes.forEach((node, index) => {
		const ref = cache.nodes[index];

		if (ref)
			updatePathNode(ref, node);
	});

	cache.links.forEach(ref => {
		const edge = topology.edges.find(entry => entry.from === ref.from && entry.to === ref.to);

		updatePathLink(ref, edge ? edge.rates : []);
	});
}

/*
 * The port strip: one cell per physical port, laid out like the front panel
 * of a switch. A connected port shows its negotiated speed and both traffic
 * directions with a bar; a port without a carrier stays one quiet line
 * instead of repeating the same dead row seven times.
 */
function buildPortCell(port, max) {
	const share = rate => Number.isFinite(rate) && max > 0
		? Math.min(100, Math.max(0, rate * 100 / max)).toFixed(1)
		: 0;

	const busy = (Number.isFinite(port.rxRate) && port.rxRate > 0) ||
		(Number.isFinite(port.txRate) && port.txRate > 0);

	const direction = (key, tone) => E('span', { 'class': `bbr-port-bar bbr-port-bar-${tone}` }, [
		E('span', { 'class': 'bbr-port-bar-rail', 'aria-hidden': 'true' },
			E('span', { style: `width:${share(key === 'down' ? port.rxRate : port.txRate)}%` })),
		E('span', { 'class': 'bbr-port-bar-value' },
			panels.formatRate(key === 'down' ? port.rxRate : port.txRate) || '—')
	]);

	return E('div', { 'class': `bbr-port${port.up ? '' : ' bbr-port-off'}` }, [
		E('div', { 'class': 'bbr-port-head' }, [
			E('span', { 'class': `bbr-port-dot${port.up ? ' bbr-port-dot-up' : ''}`, 'aria-hidden': 'true' }),
			E('span', { 'class': 'bbr-port-name' }, port.name),
			port.up
				? E('span', { 'class': `bbr-port-activity${busy ? ' bbr-port-activity-on' : ''}`, 'aria-hidden': 'true' })
				: null
		].filter(entry => entry != null)),
		E('div', { 'class': 'bbr-port-speed' },
			port.up ? (panels.formatLinkSpeed(port.speed) || '—') : _('Not connected')),
		port.up ? direction('down', 'down') : null,
		port.up ? direction('up', 'up') : null
	].filter(entry => entry != null));
}

function buildPortStrip(ports) {
	const rates = [];

	for (const port of ports) {
		if (Number.isFinite(port.rxRate))
			rates.push(port.rxRate);
		if (Number.isFinite(port.txRate))
			rates.push(port.txRate);
	}

	const max = rates.length ? Math.max(...rates) : 0;

	return E('div', { 'class': 'bbr-ports' }, ports.map(port => buildPortCell(port, max)));
}

/* The address of this device on its first non-uplink interface. */
function localAddress(interfaces) {
	const uplink = panels.uplinkDevice(interfaces);

	for (const netif of interfaces || []) {
		if (netif.device === uplink)
			continue;

		const address = (netif['ipv4-address'] || [])[0];

		if (address)
			return `${address.address}/${address.mask}`;
	}

	return null;
}

/*
 * The telemetry tiles: the live facts an operator checks first, one card
 * each, with a small graph that belongs to the reading.
 */
function buildTile(key, name, label, value, sub, visual, tone) {
	return E('article', { 'class': `bbr-tile bbr-tile-${key}${tone ? ` bbr-tile-${tone}` : ''}` }, [
		E('div', { 'class': 'bbr-tile-head' }, [
			icon(name),
			E('span', { 'class': 'bbr-tile-label' }, label)
		]),
		E('span', { 'class': 'bbr-tile-value' }, value),
		sub ? E('span', { 'class': 'bbr-tile-sub' }, sub) : null,
		visual || null
	].filter(entry => entry != null));
}

/* The throughput trend of the WAN tile: the recent samples, scaled down. */
function buildTileSpark(values, tone) {
	if (!Array.isArray(values) || values.length < 2)
		return E('div', { 'class': 'bbr-tile-spark bbr-tile-spark-empty', 'aria-hidden': 'true' });

	const max = Math.max(1, ...values);
	const points = values.map((value, index) =>
		`${(index / (values.length - 1) * 100).toFixed(1)},${(27 - Math.min(27, Math.max(0, value) / max * 26)).toFixed(1)}`).join(' ');

	return E('div', { 'class': `bbr-tile-spark bbr-tile-spark-${tone}`, 'aria-hidden': 'true' },
		svgElement('svg', { viewBox: '0 0 100 28', preserveAspectRatio: 'none' },
			svgElement('polyline', { points })));
}

/* A fill bar for a percentage: CPU, memory, the board temperature. */
function buildTileMeter(percent, tone) {
	return E('div', { 'class': `bbr-tile-meter bbr-tile-meter-${tone}`, 'aria-hidden': 'true' },
		E('span', { style: `width:${Math.min(100, Math.max(0, percent == null ? 0 : percent)).toFixed(1)}%` }));
}

/*
 * The client count: how many of the known local hosts are online right now.
 * The whole tile links to the clients page; the page itself carries the
 * roster, so the tile only counts.
 */
function buildClientSummary(rows) {
	const counts = panels.clientCounts(rows);
	const share = counts.known > 0 ? counts.online * 100 / counts.known : 0;

	return E('a', { 'class': 'bbr-tile bbr-tile-clients bbr-tile-link', href: L.url('admin/bbr/clients') }, [
		E('div', { 'class': 'bbr-tile-head' }, [
			icon('users'),
			E('span', { 'class': 'bbr-tile-label' }, _('Clients'))
		]),
		E('span', { 'class': 'bbr-tile-value' }, `${counts.online} / ${counts.known}`),
		E('span', { 'class': 'bbr-tile-sub' }, _('online')),
		buildTileMeter(share, 'info')
	]);
}

function buildStatusStrip(model) {
	const uplink = panels.uplinkSummary(model);
	const hot = model.temperature != null && model.temperature.celsius >= 75;
	const cpu = model.cpuPercent;

	const memory = model.memory;
	const memoryUsed = memory && Number.isFinite(memory.total) && memory.total > 0 && Number.isFinite(memory.available)
		? Math.min(100, Math.max(0, (memory.total - memory.available) * 100 / memory.total))
		: null;
	const offloaded = model.offload ? model.offload.hardware + model.offload.software : null;
	const offload = panels.buildOffloadModel(model.offload);
	const recent = panels.trafficSeries(model.traffic).samples.slice(-48).map(sample => sample.down);

	const offloadVisual = offload && offload.total > 0
		? E('div', { 'class': 'bbr-tile-meter bbr-tile-offload', 'aria-hidden': 'true' }, [
			E('span', { 'class': 'bbr-seg bbr-seg-hardware', style: `width:${(offload.hardware * 100 / offload.total).toFixed(1)}%` }),
			E('span', { 'class': 'bbr-seg bbr-seg-software', style: `width:${(offload.software * 100 / offload.total).toFixed(1)}%` }),
			E('span', { 'class': 'bbr-seg bbr-seg-plain', style: `width:${(offload.plain * 100 / offload.total).toFixed(1)}%` })
		])
		: null;

	return E('section', { 'class': 'bbr-tiles' }, [
		buildTile('wan', 'link', _('WAN link'),
			uplink.speed ? panels.formatLinkSpeed(uplink.speed) : _('Not connected'),
			uplink.name || null,
			buildTileSpark(recent, 'ok'),
			uplink.speed ? null : 'warn'),
		buildClientSummary(model.clients),
		buildTile('sessions', 'activity', _('Connections'),
			model.offload ? String(model.offload.total) : '—',
			offloaded != null ? `${offloaded} ${_('offloaded')}` : null,
			offloadVisual,
			null),
		buildTile('cpu', 'cpu', _('CPU'),
			cpu == null ? '—' : `${cpu.toFixed(1)}%`,
			model.load ? `${_('Load')} ${model.load.map(value => value.toFixed(2)).join(' ')}` : null,
			buildTileMeter(cpu, 'warn'),
			cpu != null && cpu >= 90 ? 'warn' : null),
		buildTile('memory', 'memory', _('Memory'),
			memoryUsed == null ? '—' : `${memoryUsed.toFixed(1)}% ${_('used')}`,
			memory && memoryUsed != null ? `${panels.formatBytes(memory.available * 1024)} ${_('available')}` : null,
			buildTileMeter(memoryUsed, 'info'),
			memoryUsed != null && memoryUsed >= 90 ? 'warn' : null),
		buildTile('temp', 'thermo', _('Temperature'),
			model.temperature ? `${model.temperature.celsius.toFixed(1)} °C` : '—',
			model.temperature && model.temperature.type ? model.temperature.type : null,
			buildTileMeter(model.temperature ? model.temperature.celsius : null, hot ? 'err' : 'amber'),
			hot ? 'warn' : null)
	]);
}

/* --- The throughput instrument ------------------------------------------ */

/*
 * The WAN throughput is the page's focal instrument. The panel keeps one DOM
 * tree for its whole life and only its numbers and paths move: the 2 second
 * poll would otherwise tear the chart down under the pointer and a hovered
 * reading would blink away twice a second.
 *
 * The time axis is always the last five minutes, so the curve fills in from
 * the left while the history accumulates. The vertical axis is a round number
 * at or above the window peak, and the same number is printed beside the grid,
 * so the curve can never imply more than it shows.
 */
const TRAFFIC_WINDOW = 5 * 60 * 1000;
const CHART_W = 1000;
const CHART_H = 100;

/* "400" for 400, "4.5" for 4.5: an axis label, not a measurement. */
function axisNumber(value) {
	return String(Number(value.toFixed(1)));
}

function buildTrafficReading(tone) {
	const number = E('span', { 'class': 'bbr-traffic-number' }, '—');
	const meta = E('span', { 'class': 'bbr-traffic-meta' });

	return {
		number,
		meta,
		element: E('div', { 'class': `bbr-traffic-reading bbr-traffic-${tone}` }, [
			E('span', { 'class': 'bbr-traffic-value' }, [
				E('span', { 'class': 'bbr-traffic-arrow', 'aria-hidden': 'true' }, tone === 'down' ? '↓' : '↑'),
				number
			]),
			meta
		])
	};
}

/* The chart skeleton: grid, minute ticks, the two traces, the hover cursor
 * and the end markers. updateTrafficPanel() fills it in on every poll. */
function buildTrafficShell() {
	const area = svgElement('polygon', { 'class': 'bbr-chart-area', points: '' });
	const lineDown = svgElement('polyline', { 'class': 'bbr-chart-line bbr-chart-line-down', points: '' });
	const lineUp = svgElement('polyline', { 'class': 'bbr-chart-line bbr-chart-line-up', points: '' });

	const svg = svgElement('svg', {
		'class': 'bbr-chart-svg',
		viewBox: `0 0 ${CHART_W} ${CHART_H}`,
		preserveAspectRatio: 'none',
		role: 'img',
		'aria-label': _('WAN throughput over the last five minutes')
	}, [ area, lineDown, lineUp ]);

	const cursor = E('div', { 'class': 'bbr-chart-cursor', 'aria-hidden': 'true' });
	const tipTime = E('span', { 'class': 'bbr-chart-tip-time' });
	const tipDown = E('span', { 'class': 'bbr-chart-tip-down' });
	const tipUp = E('span', { 'class': 'bbr-chart-tip-up' });
	const tip = E('div', { 'class': 'bbr-chart-tip', 'aria-hidden': 'true' }, [ tipTime, tipDown, tipUp ]);
	const empty = E('div', { 'class': 'bbr-chart-empty-label' }, _('collecting data…'));
	const endDown = E('span', { 'class': 'bbr-chart-end bbr-chart-end-down', 'aria-hidden': 'true' });
	const endUp = E('span', { 'class': 'bbr-chart-end bbr-chart-end-up', 'aria-hidden': 'true' });

	const plot = E('div', { 'class': 'bbr-chart-plot' }, [
		E('div', { 'class': 'bbr-chart-grid', 'aria-hidden': 'true' }, [ E('i'), E('i'), E('i'), E('i'), E('i') ]),
		E('div', { 'class': 'bbr-chart-xticks', 'aria-hidden': 'true' }, [ E('i'), E('i'), E('i'), E('i'), E('i'), E('i') ]),
		svg,
		endDown,
		endUp,
		cursor,
		tip,
		empty
	]);

	const down = buildTrafficReading('down');
	const up = buildTrafficReading('up');
	const scaleLabels = [ E('span'), E('span'), E('span'), E('span'), E('span') ];
	const scaleName = E('span', { 'class': 'bbr-traffic-scale' });
	const footLeft = E('span', {}, _('5 minutes ago'));

	const chart = {
		root: E('div', { 'class': 'bbr-traffic' }, [
			E('header', { 'class': 'bbr-card-head' }, [
				E('h2', { 'class': 'bbr-card-title' }, [
					icon('chart'),
					E('span', {}, _('WAN throughput'))
				]),
				E('div', { 'class': 'bbr-legend' }, [
					E('span', { 'class': 'bbr-legend-item bbr-legend-down' }, [
						E('i', { 'aria-hidden': 'true' }),
						E('span', {}, _('Download'))
					]),
					E('span', { 'class': 'bbr-legend-item bbr-legend-up' }, [
						E('i', { 'aria-hidden': 'true' }),
						E('span', {}, _('Upload'))
					])
				])
			]),
			E('div', { 'class': 'bbr-traffic-head' }, [
				E('div', { 'class': 'bbr-traffic-values' }, [ down.element, up.element ]),
				scaleName
			]),
			E('div', { 'class': 'bbr-chart' }, [
				plot,
				E('div', { 'class': 'bbr-chart-scale', 'aria-hidden': 'true' }, scaleLabels)
			]),
			E('div', { 'class': 'bbr-traffic-foot' }, [
				footLeft,
				E('span', {}, _('now'))
			])
		]),
		down, up,
		plot, svg,
		area, lineDown, lineUp,
		cursor, tip,
		tipTime, tipDown, tipUp,
		empty,
		endDown, endUp,
		scaleLabels,
		scaleName,
		footLeft,
		hover: null,
		view: null
	};

	cursor.hidden = true;
	tip.hidden = true;
	chart.endDown.hidden = true;
	chart.endUp.hidden = true;
	empty.hidden = true;

	plot.addEventListener('pointermove', event => {
		const rect = plot.getBoundingClientRect();

		if (!rect || !rect.width)
			return;

		chart.hover = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
		renderTrafficHover(chart);
	});

	plot.addEventListener('pointerleave', () => {
		chart.hover = null;
		renderTrafficHover(chart);
	});

	return chart;
}

/* The crosshair: the nearest sample to the pointer, its time and both rates. */
function renderTrafficHover(chart) {
	const view = chart.view;
	const idle = chart.hover == null || !view || view.points.length < 2;

	chart.cursor.hidden = idle;
	chart.tip.hidden = idle;

	if (idle)
		return;

	const at = view.t0 + chart.hover * view.span;
	let best = view.points[0];

	for (const sample of view.points) {
		if (Math.abs(sample.at - at) < Math.abs(best.at - at))
			best = sample;
	}

	const percent = xPercent(chart, best.at);

	chart.cursor.style.left = `${percent}%`;
	chart.tipTime.textContent = panels.formatClock(new Date(best.at)) || '—';
	chart.tipDown.textContent = `↓ ${panels.formatRate(best.down) || '0'}`;
	chart.tipUp.textContent = `↑ ${panels.formatRate(best.up) || '0'}`;
	chart.tip.style.left = `${Math.min(82, Math.max(18, percent))}%`;
}

function xPercent(chart, at) {
	return ((at - chart.view.t0) / chart.view.span) * 100;
}

function updateTrafficPanel(instance, model) {
	const refs = instance.__refs;

	if (!refs || !refs.traffic)
		return;

	if (!refs.traffic.chart) {
		refs.traffic.chart = buildTrafficShell();
		refs.traffic.host.replaceChildren(refs.traffic.chart.root);
	}

	const chart = refs.traffic.chart;
	const uplink = panels.uplinkSummary(model);
	const series = panels.trafficSeries(model.traffic);

	/* The window grows with the history: a fresh page shows its first minute
	 * full width instead of squeezing the last few samples against the right
	 * edge, and after five minutes the axis is the full window. */
	const t1 = series.samples.length ? series.samples[series.samples.length - 1].at : Date.now();
	const age = series.samples.length ? t1 - series.samples[0].at : 0;
	const span = Math.min(TRAFFIC_WINDOW, Math.max(60 * 1000, age));
	const t0 = t1 - span;
	const points = series.samples.filter(sample => sample.at >= t0);

	let peakDown = 0;
	let peakUp = 0;
	let sumDown = 0;
	let sumUp = 0;

	for (const sample of points) {
		peakDown = Math.max(peakDown, sample.down);
		peakUp = Math.max(peakUp, sample.up);
		sumDown += sample.down;
		sumUp += sample.up;
	}

	const count = points.length;
	const yMax = panels.niceCeil(Math.max(peakDown, peakUp));
	const started = count >= 2;

	chart.view = { t0, span, points };

	/* The head: the live reading and, under it, the window's peak and mean. */
	const rate = value => panels.formatRate(value) || '—';

	chart.down.number.textContent = rate(uplink.down);
	chart.up.number.textContent = rate(uplink.up);
	chart.down.meta.textContent = started
		? `${_('peak')} ${rate(peakDown)} · ${_('avg')} ${rate(sumDown / count)}`
		: '';
	chart.up.meta.textContent = started
		? `${_('peak')} ${rate(peakUp)} · ${_('avg')} ${rate(sumUp / count)}`
		: '';
	chart.scaleName.textContent = uplink.name || '';
	chart.footLeft.textContent = span >= TRAFFIC_WINDOW - 1000
		? _('5 minutes ago')
		: _('%d min ago').replace('%d', String(Math.max(1, Math.round(span / 60000))));

	/* The axis: zero to the round maximum, labels on the grid lines, all in
	 * the unit of the top label so the scale never mixes kB and MB. */
	const top = panels.rateValue(yMax);
	const divisor = Math.pow(1000, top.unitIndex);
	const axisLabel = value => top.unitIndex === 0
		? String(Math.round(value))
		: axisNumber(value);

	chart.scaleLabels.forEach((label, index) => {
		const value = (yMax / 4) * (4 - index);

		label.textContent = index === 0
			? `${axisLabel(value / divisor)} ${top.unit}`
			: axisLabel(value / divisor);
	});

	/* The traces. A sample that is not yet in the window is dropped; a point
	 * outside the axis is clamped to the top. */
	const x = at => ((at - t0) / span) * CHART_W;
	const y = value => CHART_H - (Math.min(yMax, Math.max(0, value)) / yMax) * CHART_H;
	const line = key => points.map(sample => `${x(sample.at).toFixed(1)},${y(sample[key]).toFixed(1)}`).join(' ');

	if (started) {
		const firstX = x(points[0].at).toFixed(1);
		const lastX = x(points[points.length - 1].at).toFixed(1);

		chart.lineDown.setAttribute('points', line('down'));
		chart.lineUp.setAttribute('points', line('up'));
		chart.area.setAttribute('points', `${line('down')} ${lastX},${CHART_H} ${firstX},${CHART_H}`);

		const last = points[points.length - 1];

		chart.endDown.hidden = false;
		chart.endUp.hidden = false;
		chart.endDown.style.left = `${xPercent(chart, last.at)}%`;
		chart.endDown.style.top = `${(y(last.down) / CHART_H) * 100}%`;
		chart.endUp.style.left = `${xPercent(chart, last.at)}%`;
		chart.endUp.style.top = `${(y(last.up) / CHART_H) * 100}%`;
	}
	else {
		chart.lineDown.setAttribute('points', '');
		chart.lineUp.setAttribute('points', '');
		chart.area.setAttribute('points', '');
		chart.endDown.hidden = true;
		chart.endUp.hidden = true;
	}

	chart.empty.hidden = started;

	/* A pointer resting on the chart keeps its reading across updates. */
	renderTrafficHover(chart);
}

/*
 * The system column: the health readings, the storage and the flow offload as
 * one dense list of instrument rows. Every row is a label, a value, a thin
 * bar when the reading has a scale and a one line note.
 */
function systemRow(label, value, percent, note, tone, extra) {
	const level = percent == null ? 'ok' : panels.usageLevel(percent);
	const filled = percent == null ? null : Math.min(100, Math.max(0, percent));

	return E('div', { 'class': 'bbr-sys-row' }, [
		E('div', { 'class': 'bbr-sys-head' }, [
			E('span', { 'class': 'bbr-sys-label' }, label),
			E('span', { 'class': `bbr-sys-value${tone ? ' bbr-sys-warn' : ''}` }, value)
		]),
		filled == null ? null : E('div', { 'class': `bbr-bar bbr-bar-${level}` },
			E('span', { style: `width:${filled.toFixed(1)}%` })),
		note ? E('span', { 'class': 'bbr-sys-note' }, note) : null,
		extra || null
	].filter(entry => entry != null));
}

function buildSystemPanel(model) {
	const rows = [];
	const cpu = model.cpuPercent;
	const load = model.load;

	rows.push(systemRow(_('CPU'),
		cpu == null ? '—' : `${cpu.toFixed(1)}%`,
		cpu,
		load ? `${_('Load')} ${load.map(value => value.toFixed(2)).join(' ')}` : _('Unavailable'),
		cpu != null && cpu >= 90,
		buildSparkline(model.history)));

	const memory = model.memory;

	if (memory) {
		const total = memory.total != null && memory.total > 0 ? memory.total * 1024 : null;
		const available = memory.available != null ? memory.available * 1024 : null;
		const used = total != null && available != null ? Math.max(0, total - available) : null;
		const percent = (total != null && available != null) ? Math.min(100, Math.max(0, (total - available) * 100 / total)) : null;

		rows.push(systemRow(_('Memory'),
			percent == null ? '—' : `${(100 - percent).toFixed(1)}% ${_('available')}`,
			percent,
			available != null && total != null ? `${panels.formatBytes(used)} / ${panels.formatBytes(total)}` : _('Unavailable'),
			percent != null && percent >= 90));
	}

	if (model.temperature) {
		rows.push(systemRow(_('Temperature'),
			`${model.temperature.celsius.toFixed(1)} °C`,
			null,
			model.temperature.type || null,
			model.temperature.celsius >= 75));
	}

	for (const entry of model.storage) {
		const known = entry.total != null && entry.total > 0 && entry.used != null;
		const percent = known ? entry.used * 100 / entry.total : null;

		rows.push(systemRow(entry.mount,
			known ? `${Math.round(percent)}%` : '—',
			percent,
			known
				? `${panels.formatBytes(entry.used * 1024)} / ${panels.formatBytes(entry.total * 1024)}`
				: _('Unavailable'),
			percent != null && percent >= 90));
	}

	const offload = panels.buildOffloadModel(model.offload);

	if (offload) {
		const percent = offload.ratio == null ? null : Math.round(offload.ratio * 100);
		const share = value => offload.total > 0 ? Math.min(100, value * 100 / offload.total) : 0;

		rows.push(E('div', { 'class': 'bbr-sys-row' }, [
			E('div', { 'class': 'bbr-sys-head' }, [
				E('span', { 'class': 'bbr-sys-label' }, _('Flow offload')),
				E('span', { 'class': 'bbr-sys-value' }, percent == null ? '—' : `${percent}%`)
			]),
			E('div', { 'class': 'bbr-offload-bar', role: 'presentation' }, [
				E('span', { 'class': 'bbr-offload-seg bbr-offload-seg-hardware', style: `width:${share(offload.hardware).toFixed(1)}%` }),
				E('span', { 'class': 'bbr-offload-seg bbr-offload-seg-software', style: `width:${share(offload.software).toFixed(1)}%` }),
				E('span', { 'class': 'bbr-offload-seg bbr-offload-seg-plain', style: `width:${share(offload.plain).toFixed(1)}%` })
			]),
			E('div', { 'class': 'bbr-offload-legend' }, [
				E('span', { 'class': 'bbr-offload-item bbr-offload-bound' }, [
					E('span', { 'class': 'bbr-offload-dot', 'aria-hidden': 'true' }),
					`${_('Hardware offload')} ${offload.hardware}`
				]),
				E('span', { 'class': 'bbr-offload-item bbr-offload-unbound' }, [
					E('span', { 'class': 'bbr-offload-dot', 'aria-hidden': 'true' }),
					`${_('Software offload')} ${offload.software}`
				]),
				E('span', { 'class': 'bbr-offload-item bbr-offload-plain' }, [
					E('span', { 'class': 'bbr-offload-dot', 'aria-hidden': 'true' }),
					`${_('Not offloaded')} ${offload.plain}`
				])
			])
		]));
	}

	return E('div', { 'class': 'bbr-sys' }, rows);
}


/* A sparkline of the last five minutes, one line per core. */
function buildSparkline(history) {
	const series = panels.historySeries(history).filter(entry => entry.values.length > 1);

	if (!series.length)
		return E('div', { 'class': 'bbr-spark bbr-spark-empty' }, _('collecting data…'));

	const width = 120;
	const height = 36;
	const paths = series.map(entry => {
		const points = entry.values.map((value, index) => {
			const x = series[0].values.length > 1
				? (index / (series[0].values.length - 1)) * width
				: 0;
			const y = height - (Math.min(100, Math.max(0, value || 0)) / 100) * height;

			return `${x.toFixed(1)},${y.toFixed(1)}`;
		});

		return svgElement('polyline', { 'class': 'bbr-spark-line', points: points.join(' ') });
	});

	return E('div', { 'class': 'bbr-spark' }, [
		svgElement('svg', { viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none' }, paths),
		E('span', { 'class': 'bbr-spark-label' }, _('last 5 minutes'))
	]);
}

/* --- Dashboard ---------------------------------------------------------- */

/* The model the panels render from. */
function buildModel(state) {
	const slow = state.slow || {};
	const board = slow.board && slow.board.state === 'available' ? normalizeBoard(slow.board.value) : null;
	const info = slow.info && slow.info.state === 'available' ? slow.info.value : null;
	const interfaces = slow.network && slow.network.state === 'available'
		? (slow.network.value.interface || [])
		: [];
	const stat = state.statResult && state.statResult.state === 'available'
		? state.statResult.value
		: null;
	const previous = state.previous;
	const previousCpu = previous && previous.system && previous.system.cpu ? previous.system.cpu.all : null;
	const cpu = stat && stat.system && stat.system.cpu ? stat.system.cpu : null;
	const rows = state.rows || { ports: [], networks: [], clients: [] };

	return {
		interfaces,
		ports: rows.ports,
		networks: rows.networks,
		clients: rows.clients,
		offload: stat ? panels.buildOffloadModel(stat.offload) : null,
		traffic: state.traffic,
		history: state.history,
		cpuPercent: cpu ? panels.cpuPercent(previousCpu, cpu.all) : null,
		load: info ? normalizeLoad(info.load) : null,
		temperature: stat && stat.system ? stat.system.temperature : null,
		memory: stat && stat.system ? stat.system.memory : null,
		storage: stat && stat.system && stat.system.storage ? stat.system.storage : [],
		identity: board,
		address: localAddress(interfaces),
		uptime: info ? formatUptime(info.uptime) : null
	};
}

/*
 * Prepare the port, bridge and client rows with their smoothed rates. Called
 * once per new sample, so the moving average never sees the same interval
 * twice.
 */
function prepareRows(state, sample, previous, elapsed) {
	const interfaces = state.slow && state.slow.network && state.slow.network.state === 'available'
		? (state.slow.network.value.interface || [])
		: [];

	if (!sample)
		return { ports: [], networks: [], clients: [] };

	const previousPorts = previous ? panels.buildPortRows(previous, interfaces) : null;
	const previousNetworks = previous ? panels.buildNetworkRows(previous) : null;
	const previousClients = previous ? panels.buildClientRows(previous, interfaces, null) : null;

	return {
		ports: panels.withSmoothedRates(panels.buildPortRows(sample, interfaces), previousPorts,
			elapsed, state.rateWindow, row => row.name),
		networks: panels.withSmoothedRates(panels.buildNetworkRows(sample), previousNetworks,
			elapsed, state.rateWindow, row => row.name),
		clients: panels.withSmoothedRates(panels.buildClientRows(sample, interfaces, null), previousClients,
			elapsed, state.rateWindow, row => row.ip)
	};
}

/* One throughput sample per poll, taken from the uplink bridge counters. */
function sampleTraffic(state) {
	if (!state || !state.traffic)
		return;

	const interfaces = state.slow && state.slow.network && state.slow.network.state === 'available'
		? (state.slow.network.value.interface || [])
		: [];
	const uplink = panels.uplinkSummary({
		interfaces,
		networks: (state.rows && state.rows.networks) || [],
		ports: (state.rows && state.rows.ports) || []
	});

	panels.pushTrafficSample(state.traffic, { at: state.at, down: uplink.down, up: uplink.up });
}

/* Fill the page sections with the current model. */
function renderPanels(instance, state) {
	const refs = instance.__refs;

	if (!refs)
		return;

	const model = buildModel(state);
	const available = state.statResult && state.statResult.state === 'available';
	const missing = () => E('div', { 'class': 'bbr-dashboard-state' },
		stateLabel(state.statResult) || _('Unavailable'));

	refs.strip.host.replaceChildren(available ? buildStatusStrip(model) : missing());

	/* The chart keeps its DOM across polls so a hovered reading survives the
	 * update; only its numbers and paths are rewritten. */
	if (available) {
		updateTrafficPanel(instance, model);
	}
	else {
		refs.traffic.chart = null;
		refs.traffic.host.replaceChildren(missing());
	}

	refs.ports.host.replaceChildren(available ? buildPortStrip(model.ports) : missing());
	/* The path keeps its DOM across polls, like the chart: its packet dots
	 * are CSS animations and must not restart on every update. */
	if (available) {
		updatePathStrip(instance, model);
	}
	else {
		refs.topology.cache = null;
		refs.topology.host.replaceChildren(missing());
	}
	refs.system.host.replaceChildren(available ? buildSystemPanel(model) : missing());
}

/*
 * Re-attach rates for refreshed rows without sampling the same counters twice.
 * For every row, the rate comes from the existing matching row.
 */
function withPreviousRates(nextRows, previousRows) {
	const previous = new Map((previousRows || []).map(row => [ row.ip || row.name, row ]));

	return nextRows.map(row => {
		const old = previous.get(row.ip || row.name);

		return Object.assign({}, row, {
			rxRate: old ? old.rxRate : null,
			txRate: old ? old.txRate : null
		});
	});
}

/*
 * The page header: the heading, the time of the last update and the system
 * actions. The header is rebuilt on every update, so the timestamp always
 * shows the time of the last successful load.
 */
/* The health verdict: one line that says whether anything needs attention,
 * and why. Only conditions an operator can act on are listed. */
function buildVerdict(model, statResult) {
	if (!statResult || statResult.state !== 'available')
		return { tone: 'idle', text: stateLabel(statResult) || _('Unavailable'), detail: null };

	const uplink = panels.uplinkSummary(model);
	const reasons = [];

	if (!uplink.speed)
		reasons.push(_('WAN link down'));
	if (model.temperature != null && model.temperature.celsius >= 75)
		reasons.push(_('Temperature high'));
	if (model.cpuPercent != null && model.cpuPercent >= 90)
		reasons.push(_('CPU load high'));

	return reasons.length
		? { tone: 'warn', text: _('Needs attention'), detail: reasons.join(' · ') }
		: { tone: 'ok', text: _('All systems normal'), detail: null };
}

/* The page header: the verdict, the device it belongs to and the actions. */
function buildPageHeader(instance, state) {
	const model = buildModel(state);
	const verdict = buildVerdict(model, state.statResult);
	const updated = panels.formatClock(new Date());
	const device = model.identity;
	const facts = [
		device && (device.model || device.hostname) ? (device.model || device.hostname) : _('This device'),
		model.address || null,
		model.uptime ? `${_('up')} ${model.uptime}` : null,
		device && device.description ? device.description : null
	].filter(entry => entry != null);
	const detail = [ verdict.detail, facts.join(' · ') ].filter(entry => entry != null).join(' · ');

	return E('header', { 'class': 'bbr-head' }, [
		E('div', { 'class': `bbr-verdict bbr-verdict-${verdict.tone}` }, [
			gauge(verdict.tone),
			E('div', { 'class': 'bbr-verdict-body' }, [
				E('h1', { 'class': 'bbr-verdict-title' }, verdict.text),
				detail ? E('p', { 'class': 'bbr-verdict-detail' }, detail) : null
			].filter(entry => entry != null))
		]),
		E('div', { 'class': 'bbr-head-actions' }, [
			updated
				? E('span', { 'class': 'bbr-updated' }, `${_('Updated at')} ${updated}`)
				: null,
			E('button', {
				'class': 'cbi-button bbr-refresh',
				'click': () => {
					if (instance && typeof instance.refresh === 'function')
						instance.refresh();
				}
			}, _('Refresh')),
			E('a', { 'class': 'cbi-button', href: L.url('admin/system/reboot') }, _('Reboot')),
			E('a', { 'class': 'cbi-button', href: L.url('admin/system/flash') }, _('Firmware'))
		].filter(entry => entry != null))
	]);
}

function buildDashboard(instance, state) {
	const refs = instance.__refs = {};

	const head = (name, title, note) => E('header', { 'class': 'bbr-card-head' }, [
		E('h2', { 'class': 'bbr-card-title' }, [ icon(name), E('span', {}, title) ]),
		note || null
	].filter(entry => entry != null));

	const tiles = E('div', { 'class': 'bbr-tiles-host' });

	const pathBody = E('div', { 'class': 'bbr-card-body bbr-card-path-body' });
	const path = E('section', { 'class': 'bbr-card bbr-card-path' }, [
		head('route', _('Network path')),
		pathBody
	]);

	const chartBody = E('div', { 'class': 'bbr-card-body' });
	const chart = E('section', { 'class': 'bbr-card bbr-card-chart' }, chartBody);

	const systemBody = E('div', { 'class': 'bbr-card-body' });
	const system = E('section', { 'class': 'bbr-card bbr-card-sys' }, [
		head('activity', _('System')),
		systemBody
	]);

	const portsBody = E('div', { 'class': 'bbr-card-body' });
	const ports = E('section', { 'class': 'bbr-card bbr-card-ports' }, [
		head('grid', _('Ports')),
		portsBody
	]);

	refs.strip = { host: tiles };
	refs.traffic = { host: chartBody };
	refs.topology = { host: pathBody };
	refs.system = { host: systemBody };
	refs.ports = { host: portsBody };

	renderPanels(instance, state);

	/*
	 * The page follows the console grammar: a verdict, the telemetry tiles,
	 * the network path, the throughput instrument beside the system column,
	 * and the port bay at the end.
	 */
	return E('div', { 'class': 'bbr-dashboard' }, [
		buildPageHeader(instance, state),
		tiles,
		path,
		E('div', { 'class': 'bbr-row' }, [ chart, system ]),
		ports
	]);
}

/* --- Polling ------------------------------------------------------------ */

/*
 * Theme-scoped lifecycle helpers. The dashboard must only own the resources
 * it creates itself; the bbr router ends the active view generation on
 * navigation, and the lifecycle module clears these registrations.
 */
function lifecycleAvailable() {
	return typeof lifecycle !== 'undefined' && lifecycle !== null;
}

function currentGeneration() {
	return lifecycleAvailable() && typeof lifecycle.currentGeneration === 'function'
		? lifecycle.currentGeneration()
		: null;
}

function generationIsCurrent(generation) {
	if (generation == null)
		return true;

	return !lifecycleAvailable() || typeof lifecycle.isCurrent !== 'function'
		? true
		: lifecycle.isCurrent(generation);
}

function scheduleInterval(fn, ms) {
	return lifecycleAvailable() && typeof lifecycle.setIntervalIn === 'function'
		? lifecycle.setIntervalIn(fn, ms)
		: null;
}

function addDocumentListener(type, fn) {
	if (lifecycleAvailable() && typeof lifecycle.onDocument === 'function')
		return lifecycle.onDocument(type, fn);

	document.addEventListener(type, fn);
}

/*
 * A single timer drives the dashboard. The fast poll reads the counters, the
 * slow poll the parts that change rarely. The timer is skipped while the
 * document is hidden and resumed as soon as it becomes visible again.
 *
 * Known limitation: on a direct full-page load of the dashboard there is no
 * router view generation yet, so the implicit registration lands in the
 * permanent shell generation and the timer lives until the page unloads.
 * Theme-route navigations (the normal path) establish a view generation and
 * therefore release the timer on teardown.
 */
function startPolling(instance) {
	if (typeof document === 'undefined' || instance.__polling)
		return;

	instance.__polling = true;
	instance.__generation = currentGeneration();

	const tick = () => {
		if (!instance.__polling)
			return;

		if (!generationIsCurrent(instance.__generation)) {
			stopPolling(instance);
			return;
		}

		if (instance.__root && !instance.__root.isConnected) {
			stopPolling(instance);
			return;
		}

		if (document.visibilityState !== 'visible')
			return;

		instance.pollStat();

		if (Date.now() - (instance.__state.slowAt || 0) > SLOW_INTERVAL)
			instance.pollSlow();
	};

	const onVisibility = () => {
		if (document.visibilityState === 'visible')
			tick();
	};

	scheduleInterval(tick, POLL_INTERVAL);
	addDocumentListener('visibilitychange', onVisibility);
}

function stopPolling(instance) {
	if (!instance.__polling)
		return;

	instance.__polling = false;
	instance.__visibilityHandler = null;
}

/* --- Module API --------------------------------------------------------- */

const api = {
	normalizeLoad,
	formatUptime,
	normalizeBoard,
	loadSlow,
	loadStat,
	/* Exposed for the test suite and the offline preview: given a topology
	 * model it draws the path strip with the current DOM helpers. */
	buildPathStrip
};

const viewApi = {
	title: _('Dashboard'),

	/* The dashboard never saves anything itself. */
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	/*
	 * The View contract renders only after load() resolves, so LuCI's own
	 * "Loading view..." indicator covers the initial fetch.
	 */
	load: function() {
		/*
		 * The bbr pages are ordinary LuCI views: the dispatcher mounts
		 * them under whichever theme is active, and only the bbr header
		 * loads the bbr stylesheets. Under another theme the page would
		 * render without CSS (plain text buttons, unstyled charts), so
		 * the page hands the browser over to the landing page of the
		 * theme that is actually active.
		 */
		const aside = theme.stepAsideFrom(typeof L !== 'undefined' ? L : null);

		if (aside)
			return aside;

		return Promise.all([ loadSlow(), loadStat() ]).then(([ slow, stat ]) => ({
			slow,
			statResult: stat,
			at: Date.now()
		}));
	},

	/* Read the counters and update the panels. */
	pollStat: function() {
		const instance = this;

		return loadStat().then(result => {
			if (!generationIsCurrent(instance.__generation))
				return result;

			const state = instance.__state;
			const previous = state.statResult && state.statResult.state === 'available'
				? state.statResult.value
				: null;

			if (result.state === 'available') {
				state.previous = previous;
				state.rows = prepareRows(state, result.value, previous, state.at ? Date.now() - state.at : POLL_INTERVAL);
				state.at = Date.now();
				state.statResult = result;
				panels.pushHistory(state.history, result.value);
				sampleTraffic(state);

			}
			else {
				state.statResult = result;
			}

			renderPanels(instance, state);

			return result;
		});
	},

	/* Read the slow sources and update the panels. */
	pollSlow: function() {
		const instance = this;

		return loadSlow().then(slow => {
			if (!generationIsCurrent(instance.__generation))
				return slow;

			instance.__state.slow = slow;
			instance.__state.slowAt = Date.now();

			const state = instance.__state;

			if (state.statResult && state.statResult.state === 'available') {
				const interfaces = slow.network && slow.network.state === 'available'
					? (slow.network.value.interface || [])
					: [];

				/* The slow sources change the interface attribution, not the
				 * counters; the rates of the last sample are kept as they are. */
				state.rows = {
					ports: withPreviousRates(panels.buildPortRows(state.statResult.value, interfaces), state.rows.ports),
					networks: state.rows.networks,
					clients: withPreviousRates(panels.buildClientRows(state.statResult.value, interfaces, null), state.rows.clients)
				};
			}

			renderPanels(instance, instance.__state);

			return slow;
		});
	},

	/* The interfaces of the last slow sample, for the rate calculations. */
	__interfaces: function() {
		const slow = this.__state && this.__state.slow;

		return slow && slow.network && slow.network.state === 'available'
			? (slow.network.value.interface || [])
			: [];
	},

	/* A manual refresh reloads everything the page shows. */
	refresh: function() {
		const instance = this;

		return Promise.all([ loadSlow(), loadStat() ]).then(([ slow, stat ]) => {
			if (!generationIsCurrent(instance.__generation))
				return { slow, stat };

			const state = instance.__state;
			const previous = state.statResult && state.statResult.state === 'available'
				? state.statResult.value
				: null;
			const now = Date.now();
			const elapsed = state.at ? now - state.at : POLL_INTERVAL;

			state.slow = slow;
			state.slowAt = now;
			state.previous = previous;
			state.statResult = stat;
			state.rows = prepareRows(state, stat.state === 'available' ? stat.value : null, previous, elapsed);
			state.at = now;

			if (stat.state === 'available') {
				panels.pushHistory(state.history, stat.value);
				sampleTraffic(state);
			}

			renderPanels(instance, state);

			return { slow, stat };
		});
	},

	render: function(data) {
		const state = this.__state = {
			slow: data.slow,
			statResult: data.statResult,
			previous: null,
			at: data.at,
			slowAt: Date.now(),
			history: panels.createHistory(HISTORY_LIMIT),
			traffic: panels.createTrafficHistory(HISTORY_LIMIT),
			rateWindow: panels.createRateWindow(RATE_WINDOW),
			rows: { ports: [], networks: [], clients: [] },
		};

		if (state.statResult && state.statResult.state === 'available') {
			state.rows = prepareRows(state, state.statResult.value, null, 0);
			panels.pushHistory(state.history, state.statResult.value);
			sampleTraffic(state);
		}

		this.__refs = {};

		const root = buildDashboard(this, state);

		this.__root = root;

		startPolling(this);

		return root;
	}
};

/*
 * LuCI's loader expects a class, while the node test harness evaluates this
 * file as a function body without a DOM. Serve both consumers: a View
 * subclass when running inside LuCI, the plain API object otherwise.
 */
if (typeof view !== 'undefined')
	return view.extend(viewApi);

return Object.assign(api, viewApi, {
	/* The bbr shell refreshes the dashboard through the view instance
	 * returned by L.require('view.bbr.dashboard'); the plain API keeps a
	 * refresh entry point for callers without a rendered view. */
	refresh: function() {
		return this.__instance ? this.__instance.refresh() : Promise.all([ loadSlow(), loadStat() ]);
	},
	__instance: null
});
