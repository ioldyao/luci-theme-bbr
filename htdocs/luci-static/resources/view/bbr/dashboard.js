'use strict';
'require view';
'require rpc';
'require ui';
'require bbr-lifecycle as lifecycle';
'require bbr-panels as panels';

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

/*
 * The geometry of the rate rows. The chip keeps a fixed width and the arrow
 * keeps a fixed column, so a value that grows from "0 B/s" to "183.6 kB/s"
 * never moves the direction marker or the chip around it.
 */
const CHIP_WIDTH = 118;
const CHIP_HEIGHT = 34;
const RATE_ARROW_OFFSET = 16;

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

/* A value that never renders an empty or missing value silently. */
function valueOr(value, fallback) {
	return (value == null || value === '') ? (fallback != null ? fallback : _('Unavailable')) : String(value);
}

function svgElement(name, attrs, children) {
	const node = document.createElementNS('http://www.w3.org/2000/svg', name);

	for (const key of Object.keys(attrs || {}))
		node.setAttribute(key, attrs[key]);

	for (const child of children || [])
		node.appendChild(child);

	return node;
}

/* --- Panels ------------------------------------------------------------- */

/*
 * One rate of a link, drawn in two fixed slots: the arrow at x, the value a
 * constant offset after it. No matter how wide the value becomes, the arrow
 * stays where it is.
 */
function rateRow(rate, x, y) {
	const group = svgElement('g', { 'class': 'bbr-topology-rate-row', 'data-direction': rate.direction });
	const arrow = svgElement('text', {
		'class': 'bbr-topology-rate-arrow',
		'data-direction': rate.direction,
		x,
		y
	});

	arrow.textContent = rate.arrow;
	group.appendChild(arrow);

	const value = svgElement('text', {
		'class': 'bbr-topology-rate',
		'data-direction': rate.direction,
		x: x + RATE_ARROW_OFFSET,
		y
	});

	value.textContent = rate.text;
	group.appendChild(value);

	return group;
}

/*
 * The icon of a topology node: a globe for the Internet, a router for this
 * device, a small network for an interface and a screen for a client.
 */
function topologyIcon(kind, x, y) {
	const group = svgElement('g', { 'class': 'bbr-topology-icon' });
	const box = svgElement('rect', {
		'class': 'bbr-topology-icon-box',
		x, y, width: 36, height: 36, rx: 9
	});

	group.appendChild(box);

	const cx = x + 18;
	const cy = y + 18;

	if (kind === 'internet') {
		group.appendChild(svgElement('circle', { 'class': 'bbr-topology-glyph', cx, cy, r: 9 }));
		group.appendChild(svgElement('path', { 'class': 'bbr-topology-glyph', d: `M ${cx - 9} ${cy} h 18` }));
		group.appendChild(svgElement('path', { 'class': 'bbr-topology-glyph', d: `M ${cx} ${cy - 9} v 18` }));
		group.appendChild(svgElement('ellipse', { 'class': 'bbr-topology-glyph', cx, cy, rx: 4, ry: 9 }));
	}
	else if (kind === 'device') {
		group.appendChild(svgElement('rect', { 'class': 'bbr-topology-glyph', x: cx - 10, y: cy - 4, width: 20, height: 11, rx: 3 }));
		group.appendChild(svgElement('path', { 'class': 'bbr-topology-glyph', d: `M ${cx - 6} ${cy - 4} v -5 M ${cx + 6} ${cy - 4} v -5` }));
		group.appendChild(svgElement('circle', { 'class': 'bbr-topology-dot', cx: cx - 4, cy: cy + 2, r: 1.6 }));
		group.appendChild(svgElement('circle', { 'class': 'bbr-topology-dot', cx: cx + 4, cy: cy + 2, r: 1.6 }));
	}
	else if (kind === 'network') {
		group.appendChild(svgElement('path', {
			'class': 'bbr-topology-glyph',
			d: `M ${cx - 9} ${cy + 6} L ${cx} ${cy - 3} L ${cx + 9} ${cy + 6}`
		}));
		group.appendChild(svgElement('circle', { 'class': 'bbr-topology-dot', cx: cx - 9, cy: cy + 6, r: 3 }));
		group.appendChild(svgElement('circle', { 'class': 'bbr-topology-dot', cx, cy: cy - 3, r: 3 }));
		group.appendChild(svgElement('circle', { 'class': 'bbr-topology-dot', cx: cx + 9, cy: cy + 6, r: 3 }));
	}
	else {
		group.appendChild(svgElement('rect', { 'class': 'bbr-topology-glyph', x: cx - 10, y: cy - 8, width: 20, height: 13, rx: 2 }));
		group.appendChild(svgElement('path', { 'class': 'bbr-topology-glyph', d: `M ${cx} ${cy + 5} v 4 M ${cx - 5} ${cy + 9} h 10` }));
	}

	return group;
}

/*
 * The network path: the Internet, this device, the LAN interfaces and the
 * clients below their interface. The layout comes from the model, the view
 * only draws it.
 */
function buildTopology(model) {
	const svg = svgElement('svg', {
		'class': 'bbr-topology',
		viewBox: `0 0 ${model.width} ${model.height}`,
		preserveAspectRatio: 'xMinYMin meet',
		role: 'img',
		'aria-label': _('Network path')
	});

	const nodes = new Map(model.nodes.map(node => [ node.id, node ]));

	const defs = svgElement('defs', {});
	const marker = svgElement('marker', {
		id: 'bbr-topology-arrow',
		viewBox: '0 0 8 8',
		refX: 7,
		refY: 4,
		markerWidth: 6,
		markerHeight: 6,
		orient: 'auto-start-reverse'
	});

	marker.appendChild(svgElement('path', { 'class': 'bbr-topology-arrow-head', d: 'M 0 0 L 8 4 L 0 8 z' }));
	defs.appendChild(marker);
	svg.appendChild(defs);

	for (const edge of model.edges) {
		const from = nodes.get(edge.from);
		const to = nodes.get(edge.to);

		if (!from || !to)
			continue;

		const x1 = from.x + from.width;
		const y1 = from.y + from.height / 2;
		const x2 = to.x;
		const y2 = to.y + to.height / 2;
		const middle = (x1 + x2) / 2;

		svg.appendChild(svgElement('path', {
			'class': 'bbr-topology-edge',
			d: `M ${x1} ${y1} C ${middle} ${y1}, ${middle} ${y2}, ${x2} ${y2}`,
			'marker-end': 'url(#bbr-topology-arrow)'
		}));

			const rates = edge.rates || [];

			if (rates.length) {
				const center = (y1 + y2) / 2;
				const left = middle - CHIP_WIDTH / 2;

				svg.appendChild(svgElement('rect', {
					'class': 'bbr-topology-chip',
					x: left,
					y: center - CHIP_HEIGHT / 2,
					width: CHIP_WIDTH,
					height: CHIP_HEIGHT,
					rx: 8
				}));

				rates.forEach((rate, index) => {
					svg.appendChild(rateRow(rate, left + 9, center - 4 + index * 15));
				});
			}
	}

	for (const node of model.nodes) {
		const group = svgElement('g', { 'class': `bbr-topology-node bbr-topology-${node.kind}` });

		group.appendChild(svgElement('rect', {
			'class': 'bbr-topology-box',
			x: node.x,
			y: node.y,
			width: node.width,
			height: node.height,
			rx: 12
		}));

		group.appendChild(topologyIcon(node.kind, node.x + 14, node.y + 14));

		const title = svgElement('text', { 'class': 'bbr-topology-title', x: node.x + 62, y: node.y + 34 });

		title.textContent = node.title;
		group.appendChild(title);

		let line = 0;

		if (node.subtitle) {
			const subtitle = svgElement('text', { 'class': 'bbr-topology-subtitle', x: node.x + 62, y: node.y + 52 });

			subtitle.textContent = node.subtitle;
			group.appendChild(subtitle);
		}

		for (const text of node.lines) {
			const element = svgElement('text', {
				'class': 'bbr-topology-line',
				x: node.x + 62,
				y: node.y + 74 + line * 16
			});

			element.textContent = text;
			group.appendChild(element);
			line++;
		}

		for (const rate of node.rates || [])
			group.appendChild(rateRow(rate, node.x + 62, node.y + 74 + line++ * 16));

		svg.appendChild(group);
	}

	/* A narrow screen gets the same path as a vertical list: the diagram
	 * keeps its labels readable instead of hiding half of them offscreen. */
	const list = E('ol', { 'class': 'bbr-topology-list' }, model.nodes.map(node =>
		E('li', { 'class': `bbr-topology-item bbr-topology-item-${node.kind}` }, [
			E('div', { 'class': 'bbr-topology-item-head' }, [
				E('span', { 'class': 'bbr-topology-item-title' }, node.title),
				node.subtitle ? E('span', { 'class': 'bbr-topology-item-subtitle' }, node.subtitle) : null
			]),
			...node.lines.map(line => E('div', { 'class': 'bbr-topology-item-line' }, line)),
			...(node.rates || []).map(rate => E('div', { 'class': `bbr-topology-item-rate bbr-topology-item-rate-${rate.direction}` }, `${rate.arrow} ${rate.text}`))
		])
	));

	return E('div', { 'class': 'bbr-topology-scroll' }, [ svg, list ]);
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

	const direction = (key, tone) => E('span', { 'class': `bbr-port-bar bbr-port-bar-${tone}` }, [
		E('span', { 'class': 'bbr-port-bar-rail', 'aria-hidden': 'true' },
			E('span', { style: `width:${share(key === 'down' ? port.rxRate : port.txRate)}%` })),
		E('span', { 'class': 'bbr-port-bar-value' },
			panels.formatRate(key === 'down' ? port.rxRate : port.txRate) || '—')
	]);

	return E('div', { 'class': `bbr-port${port.up ? '' : ' bbr-port-off'}` }, [
		E('div', { 'class': 'bbr-port-head' }, [
			E('span', { 'class': `bbr-port-dot${port.up ? ' bbr-port-dot-up' : ''}`, 'aria-hidden': 'true' }),
			E('span', { 'class': 'bbr-port-name' }, port.name)
		]),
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
 * The client count: how many of the known local hosts are online right now.
 * The whole line links to the clients page; the page itself carries the
 * roster, so the panel only counts.
 */
function buildClientSummary(rows) {
	const counts = panels.clientCounts(rows);

	return E('a', { 'class': 'bbr-clients-summary', href: L.url('admin/bbr/clients') }, [
		E('span', { 'class': 'bbr-clients-online' }, String(counts.online)),
		E('span', { 'class': 'bbr-clients-known' }, `/ ${counts.known}`),
		E('span', { 'class': 'bbr-clients-caption' }, _('online / known')),
		E('span', { 'class': 'bbr-clients-action' }, _('View clients'))
	]);
}

/*
 * The status strip: the six facts an operator checks first. Only a condition
 * that needs attention takes a warning tone (no WAN link, a hot CPU or a hot
 * SoC), so the strip stays quiet while everything is healthy.
 */
function buildStatusStrip(model) {
	const uplink = panels.uplinkSummary(model);
	const rate = value => panels.formatRate(value) || '—';
	const device = model.identity ? (model.identity.hostname || model.identity.model) : _('This device');
	const hot = model.temperature != null && model.temperature.celsius >= 75;

	const items = [
		{ key: 'device', label: device, value: model.uptime ? `${_('up')} ${model.uptime}` : '—', tone: null },
		{ key: 'wan', label: _('WAN link'), value: uplink.speed ? panels.formatLinkSpeed(uplink.speed) : _('Not connected'), tone: uplink.speed ? null : 'warn' },
		{ key: 'throughput', label: _('Throughput'), value: `${rate(uplink.down)} ↓ · ${rate(uplink.up)} ↑`, tone: null },
		{ key: 'sessions', label: _('Connections'), value: model.offload ? String(model.offload.total) : '—', tone: null },
		{ key: 'cpu', label: _('CPU'), value: model.cpuPercent == null ? '—' : `${model.cpuPercent.toFixed(1)}%`, tone: model.cpuPercent != null && model.cpuPercent >= 90 ? 'warn' : null },
		{ key: 'temp', label: _('Temperature'), value: model.temperature ? `${model.temperature.celsius.toFixed(1)} °C` : '—', tone: hot ? 'warn' : null }
	];

	return E('div', { 'class': 'bbr-strip' }, items.map(item =>
		E('div', { 'class': `bbr-strip-item${item.tone ? ` bbr-strip-${item.tone}` : ''}` }, [
			E('span', { 'class': 'bbr-strip-label' }, item.label),
			E('span', { 'class': 'bbr-strip-value' }, item.value)
		])));
}

/*
 * The throughput chart: the uplink rates over the samples the page keeps.
 * The vertical scale is the largest rate in the window and the same value is
 * printed above the chart, so the curve can never imply more than it shows.
 */
function buildTrafficChart(series) {
	const width = 640;
	const height = 160;
	const samples = series.samples;
	const rate = value => panels.formatRate(value) || '0';

	if (samples.length < 2)
		return E('div', { 'class': 'bbr-chart' }, [
			E('div', { 'class': 'bbr-chart-plot bbr-chart-empty' }, _('collecting data…'))
		]);

	const max = series.max > 0 ? series.max : 1;
	const span = series.spanMs > 0 ? series.spanMs : 1;
	const x = at => ((at - samples[0].at) / span) * width;
	const y = value => height - (Math.min(max, Math.max(0, value)) / max) * height;
	const line = key => samples.map(sample => `${x(sample.at).toFixed(1)},${y(sample[key]).toFixed(1)}`).join(' ');

	const svg = svgElement('svg', {
		'class': 'bbr-chart-svg',
		viewBox: `0 0 ${width} ${height}`,
		preserveAspectRatio: 'none',
		role: 'img',
		'aria-label': _('WAN throughput over the last five minutes')
	}, [
		svgElement('polygon', {
			'class': 'bbr-chart-area',
			points: `${line('down')} ${width},${height} 0,${height}`
		}),
		svgElement('polyline', { 'class': 'bbr-chart-line bbr-chart-line-down', points: line('down') }),
		svgElement('polyline', { 'class': 'bbr-chart-line bbr-chart-line-up', points: line('up') })
	]);

	return E('div', { 'class': 'bbr-chart' }, [
		E('div', { 'class': 'bbr-chart-plot' }, [
			E('div', { 'class': 'bbr-chart-grid', 'aria-hidden': 'true' }, [
				E('i'), E('i'), E('i')
			]),
			svg
		]),
		E('div', { 'class': 'bbr-chart-scale', 'aria-hidden': 'true' }, [
			E('span', {}, rate(max)),
			E('span', {}, rate(max / 2)),
			E('span', {}, '0')
		])
	]);
}

function buildTrafficPanel(model) {
	const uplink = panels.uplinkSummary(model);
	const series = panels.trafficSeries(model.traffic);
	const rate = value => panels.formatRate(value) || '—';

	return E('div', { 'class': 'bbr-traffic' }, [
		E('div', { 'class': 'bbr-traffic-head' }, [
			E('div', { 'class': 'bbr-traffic-values' }, [
				E('span', { 'class': 'bbr-traffic-value bbr-traffic-down' }, [
					E('span', { 'class': 'bbr-traffic-arrow', 'aria-hidden': 'true' }, '↓'),
					rate(uplink.down)
				]),
				E('span', { 'class': 'bbr-traffic-value bbr-traffic-up' }, [
					E('span', { 'class': 'bbr-traffic-arrow', 'aria-hidden': 'true' }, '↑'),
					rate(uplink.up)
				])
			]),
			series.max > 0
				? E('span', { 'class': 'bbr-traffic-scale' }, `${_('peak')} ${rate(series.max)}`)
				: null
		].filter(entry => entry != null)),
		buildTrafficChart(series),
		E('div', { 'class': 'bbr-traffic-foot' }, [
			E('span', {}, _('5 minutes ago')),
			E('span', {}, _('now'))
		])
	]);
}

/* The health panel: CPU with its five minute sparkline, and the memory meter. */
function buildHealthPanel(model) {
	const blocks = [];
	const cpuPercent = model.cpuPercent;
	const load = model.load;
	const temperature = model.temperature;

	blocks.push(E('div', { 'class': 'bbr-system-block' }, [
		E('h3', {}, _('CPU')),
		E('div', { 'class': 'bbr-system-value' }, cpuPercent == null ? '—' : `${cpuPercent.toFixed(1)}%`),
		E('div', { 'class': 'bbr-system-line' }, load
			? `${_('Load average')}: ${load.map(item => item.toFixed(2)).join(' · ')}`
			: _('Unavailable')),
		temperature != null
			? E('div', { 'class': 'bbr-system-line' }, `${_('Temperature')}: ${temperature.celsius.toFixed(1)} °C`)
			: null,
		buildSparkline(model.history)
	]));

	const memory = model.memory;

	if (memory) {
		const total = memory.total != null && memory.total > 0 ? memory.total * 1024 : null;
		const available = memory.available != null ? memory.available * 1024 : null;
		const used = total != null && available != null ? Math.max(0, total - available) : null;
		const percent = (total != null && available != null) ? Math.min(100, Math.max(0, (total - available) * 100 / total)) : null;

		blocks.push(E('div', { 'class': 'bbr-system-block' }, [
			E('h3', {}, _('Memory')),
			E('div', { 'class': 'bbr-system-value' }, percent == null
				? '—'
				: [
					E('span', {}, `${(100 - percent).toFixed(1)}%`),
					E('span', { 'class': 'bbr-system-value-unit' }, ` ${_('available')}`)
				]),
			E('div', { 'class': 'bbr-system-meter' }, [
				E('div', { 'class': 'bbr-system-meter-head' }, [
					E('span', {}, _('Used')),
					E('span', {}, available != null && total != null
						? `${panels.formatBytes(used)} / ${panels.formatBytes(total)}`
						: _('Unavailable'))
				]),
				percent == null ? null : E('div', { 'class': `bbr-bar bbr-bar-${panels.usageLevel(percent)}` },
					E('span', { style: `width:${Math.min(100, percent).toFixed(1)}%` }))
			])
		]));
	}

	return E('div', { 'class': 'bbr-system' }, blocks.filter(entry => entry != null));
}

/* The storage row: the mounts as meters, the firmware identity beside them. */
function buildStoragePanel(model) {
	const meters = model.storage.map(entry => {
		const known = entry.total != null && entry.total > 0 && entry.used != null;
		const percent = known ? entry.used * 100 / entry.total : null;

		return E('div', { 'class': 'bbr-system-meter' }, [
			E('div', { 'class': 'bbr-system-meter-head' }, [
				E('span', {}, entry.mount),
				E('span', {}, known
					? `${panels.formatBytes(entry.used * 1024)} / ${panels.formatBytes(entry.total * 1024)}`
					: '—')
			]),
			percent == null
				? null
				: E('div', { 'class': `bbr-bar bbr-bar-${panels.usageLevel(percent)}` },
					E('span', { style: `width:${Math.min(100, percent).toFixed(1)}%` }))
		]);
	});

	const identity = model.identity;

	return E('div', { 'class': 'bbr-storage' }, [
		E('div', { 'class': 'bbr-storage-meters' }, meters),
		identity
			? E('div', { 'class': 'bbr-storage-identity' }, [
				E('span', {}, valueOr(identity.description || identity.model)),
				identity.kernel ? E('span', {}, `${_('Kernel')}: ${identity.kernel}`) : null
			].filter(entry => entry != null))
			: null
	].filter(entry => entry != null));
}

/*
 * The offload card: how many active connections the kernel runs through the
 * hardware flowtable, how many through the software flowtable and how many
 * are not offloaded at all. The counters come from the conntrack offload
 * markers, so they count connections and not traffic.
 */
function buildOffloadPanel(offload) {
	const model = panels.buildOffloadModel(offload);

	if (!model)
		return null;

	const percent = model.ratio == null ? null : Math.round(model.ratio * 100);
	const share = value => model.total > 0 ? value * 100 / model.total : 0;

	return E('div', { 'class': 'bbr-offload' }, [
		E('div', { 'class': 'bbr-offload-head' }, [
			E('span', { 'class': 'bbr-offload-value' }, percent == null ? '—' : `${percent}%`),
			E('span', {
				'class': 'bbr-offload-caption',
				/* TRANSLATOR: what the percentage counts */
				title: _('Share of the connections the kernel offloads to the hardware')
			}, _('hardware offload share'))
		]),
		E('div', { 'class': 'bbr-offload-bar', role: 'presentation' }, [
			E('span', { 'class': 'bbr-offload-seg bbr-offload-seg-hardware', style: `width:${share(model.hardware).toFixed(1)}%` }),
			E('span', { 'class': 'bbr-offload-seg bbr-offload-seg-software', style: `width:${share(model.software).toFixed(1)}%` }),
			E('span', { 'class': 'bbr-offload-seg bbr-offload-seg-plain', style: `width:${share(model.plain).toFixed(1)}%` })
		]),
		E('div', { 'class': 'bbr-offload-legend' }, [
			E('span', { 'class': 'bbr-offload-item bbr-offload-bound' }, [
				E('span', { 'class': 'bbr-offload-dot', 'aria-hidden': 'true' }),
				`${_('Hardware offload')} ${model.hardware}`
			]),
			E('span', { 'class': 'bbr-offload-item bbr-offload-unbound' }, [
				E('span', { 'class': 'bbr-offload-dot', 'aria-hidden': 'true' }),
				`${_('Software offload')} ${model.software}`
			]),
			E('span', { 'class': 'bbr-offload-item bbr-offload-plain' }, [
				E('span', { 'class': 'bbr-offload-dot', 'aria-hidden': 'true' }),
				`${_('Not offloaded')} ${model.plain}`
			])
		])
	]);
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

function panelHost(title, className) {
	const host = E('div', { 'class': 'bbr-panel-body' });
	const children = [];

	if (title)
		children.push(E('h2', {}, title));

	children.push(host);

	return {
		section: E('section', { 'class': `bbr-dashboard-card bbr-panel ${className}` }, children),
		host
	};
}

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

/* Fill the panel bodies with the current model. */
function renderPanels(instance, state) {
	const refs = instance.__refs;

	if (!refs)
		return;

	const model = buildModel(state);
	const available = state.statResult && state.statResult.state === 'available';
	const missing = () => E('div', { 'class': 'bbr-dashboard-state' },
		stateLabel(state.statResult) || _('Unavailable'));

	refs.strip.host.replaceChildren(available ? buildStatusStrip(model) : missing());
	refs.traffic.host.replaceChildren(available ? buildTrafficPanel(model) : missing());
	refs.health.host.replaceChildren(available ? buildHealthPanel(model) : missing());
	refs.storage.host.replaceChildren(available ? buildStoragePanel(model) : missing());

	refs.topology.host.replaceChildren(
		available
			? buildTopology(panels.buildTopology(model))
			: E('div', { 'class': 'bbr-dashboard-state' },
				stateLabel(state.statResult) || _('Unavailable'))
	);

	refs.clients.host.replaceChildren(available
		? buildClientSummary(model.clients)
		: E('div', { 'class': 'bbr-dashboard-state' },
			stateLabel(state.statResult) || _('Unavailable')));

	refs.ports.host.replaceChildren(available
		? buildPortStrip(model.ports)
		: E('div', { 'class': 'bbr-dashboard-state' },
			stateLabel(state.statResult) || _('Unavailable')));

	const card = buildOffloadPanel(model.offload);

	refs.offload.host.replaceChildren(...(card ? [ card ] : []));
	refs.offload.section.hidden = card == null;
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
function buildPageHeader(instance, state) {
	const updated = panels.formatClock(new Date());

	return E('header', { 'class': 'bbr-dashboard-head' }, [
		E('h1', { 'class': 'bbr-dashboard-title' }, _('Dashboard')),
		E('div', { 'class': 'bbr-dashboard-toolbar bbr-dashboard-actions' }, [
			updated
				? E('span', { 'class': 'bbr-dashboard-updated' }, `${_('Updated at')} ${updated}`)
				: null,
			E('button', {
				'class': 'cbi-button bbr-dashboard-refresh',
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

	const strip = panelHost(null, 'bbr-panel-strip');
	const traffic = panelHost(_('WAN throughput'), 'bbr-panel-traffic');
	const health = panelHost(_('System health'), 'bbr-panel-health');
	const ports = panelHost(_('Ports'), 'bbr-panel-ports');
	const topology = panelHost(_('Network path'), 'bbr-panel-topology');
	const clients = panelHost(_('Clients'), 'bbr-panel-clients');
	const offload = panelHost(_('Flow offload'), 'bbr-panel-offload');
	const storage = panelHost(_('Storage and firmware'), 'bbr-panel-storage');

	refs.strip = strip;
	refs.traffic = traffic;
	refs.health = health;
	refs.ports = ports;
	refs.topology = topology;
	refs.clients = clients;
	refs.offload = offload;
	refs.storage = storage;

	renderPanels(instance, state);

	/*
	 * The page answers one question per row: what is the state right now
	 * (strip), how is the traffic moving (chart), is the device healthy, where
	 * the traffic goes (port matrix), the path and the hosts, and finally the
	 * storage and firmware. The strip, the port matrix and the storage row
	 * span both columns; the chart and the health card share the first row.
	 */
	return E('div', { 'class': 'bbr-dashboard' }, [
		buildPageHeader(instance, state),
		E('div', { 'class': 'bbr-dashboard-grid' }, [
			strip.section,
			traffic.section,
			health.section,
			ports.section,
			topology.section,
			E('div', { 'class': 'bbr-dashboard-side' }, [ clients.section, offload.section ]),
			storage.section
		])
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
	 * model it draws the diagram with the current DOM helpers. */
	buildTopology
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
