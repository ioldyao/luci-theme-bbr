'use strict';
'require baseclass';

/*
 * Pure model for the bbr dashboard panels.
 *
 * The module turns the raw counters of `luci.bbr.stat` into rates, CPU
 * percentages, port rows, client rows and the topology layout. It never
 * touches the DOM and never calls an RPC, so the node test suite can drive
 * it with plain objects.
 */

const _ = (typeof window !== 'undefined' && typeof window._ === 'function')
	? window._
	: (text) => text;

const BYTE_UNITS = [ 'B', 'KiB', 'MiB', 'GiB', 'TiB' ];
const RATE_UNITS = [ 'B/s', 'kB/s', 'MB/s', 'GB/s' ];

function finite(value) {
	return typeof value === 'number' && isFinite(value);
}

/*
 * Bytes per second between two counter samples. A counter that went backwards
 * means the interface or the kernel was reset, so the sample is discarded
 * instead of producing a negative rate.
 */
function counterRate(previous, current, elapsedMs) {
	if (!finite(previous) || !finite(current) || !finite(elapsedMs) || elapsedMs <= 0)
		return null;

	const delta = current - previous;

	return delta < 0 ? null : delta * 1000 / elapsedMs;
}

/* Used CPU percentage from two cumulative tick samples. */
function cpuPercent(previous, current) {
	if (!previous || !current || !finite(previous.busy) || !finite(current.busy))
		return null;

	const total = current.total - previous.total;
	const busy = current.busy - previous.busy;

	if (!finite(total) || total <= 0 || !finite(busy))
		return null;

	return Math.min(100, Math.max(0, busy * 100 / total));
}

function formatBytes(value) {
	if (!finite(value))
		return null;

	let scaled = value;
	let unit = 0;

	while (scaled >= 1024 && unit < BYTE_UNITS.length - 1) {
		scaled /= 1024;
		unit++;
	}

	return `${scaled.toFixed(unit === 0 ? 0 : 1)} ${BYTE_UNITS[unit]}`;
}

function formatRate(bytesPerSecond) {
	const parts = rateValue(bytesPerSecond);

	return parts ? `${parts.number} ${parts.unit}` : null;
}

/* The scale of a rate and its unit, e.g. 1598701 -> { number: '1.6', unit: 'MB/s', unitIndex: 2 }. */
function rateValue(bytesPerSecond) {
	if (!finite(bytesPerSecond))
		return null;

	let scaled = bytesPerSecond;
	let unit = 0;

	while (scaled >= 1000 && unit < RATE_UNITS.length - 1) {
		scaled /= 1000;
		unit++;
	}

	return {
		number: scaled.toFixed(unit === 0 ? 0 : 1),
		unit: RATE_UNITS[unit],
		unitIndex: unit
	};
}

/*
 * A round axis maximum at or above the given value: 1, 1.5, 2, 2.5, 3, 4, 5,
 * 6, 8 or 10 times a power of ten. A peak of 374 Mbyte/s gets a 400 axis, not
 * 500, and the axis only steps when the peak crosses a step, so the curve does
 * not bounce on every sample.
 */
function niceCeil(value) {
	if (!finite(value) || value <= 0)
		return 1;

	const exp = Math.pow(10, Math.floor(Math.log10(value)));
	const fraction = value / exp;
	const steps = [ 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10 ];

	for (const step of steps) {
		if (fraction <= step * (1 + 1e-9))
			return step * exp;
	}

	return 10 * exp;
}

/* "1 Gbit/s" style link speed, or null when the driver does not report it. */
function formatLinkSpeed(mbit) {
	if (!finite(mbit) || mbit <= 0)
		return null;

	if (mbit >= 1000) {
		const gigabit = mbit / 1000;

		return `${Number.isInteger(gigabit) ? gigabit : gigabit.toFixed(1)} Gbit/s`;
	}

	return `${mbit} Mbit/s`;
}

/* The warning level of a used percentage, used for the bars. */
function usageLevel(percent) {
	if (!finite(percent))
		return 'ok';

	const value = Math.min(100, Math.max(0, percent));

	return value >= 90 ? 'danger' : (value >= 70 ? 'warn' : 'ok');
}

/* The time of the last update, e.g. "14:03". */
function formatClock(date) {
	if (!(date instanceof Date) || !isFinite(date.getTime()))
		return null;

	const hours = String(date.getHours()).padStart(2, '0');
	const minutes = String(date.getMinutes()).padStart(2, '0');

	return `${hours}:${minutes}`;
}

/* The host part of a host hint name ("host.lan" -> "host"). */
function hostName(hint) {
	if (!hint || typeof hint.name !== 'string' || hint.name === '')
		return null;

	return hint.name.replace(/\.lan$/, '');
}

/*
 * IPv4 subnet test for an address and a network address with a prefix length.
 * Only IPv4 is supported; anything else never matches.
 */
function inSubnet(ip, network, mask) {
	const parse = (value) => {
		const parts = typeof value === 'string' ? value.split('.') : [];

		if (parts.length !== 4)
			return null;

		let address = 0;

		for (const part of parts) {
			const octet = Number(part);

			if (!Number.isInteger(octet) || octet < 0 || octet > 255)
				return null;

			address = address * 256 + octet;
		}

		return address;
	};

	const address = parse(ip);
	const base = parse(network);

	if (address == null || base == null || !Number.isInteger(mask) || mask < 0 || mask > 32)
		return false;

	if (mask === 0)
		return true;

	const size = Math.pow(2, 32 - mask);

	return Math.floor(address / size) === Math.floor(base / size);
}

/*
 * The interface an address belongs to: the first interface whose IPv4 subnet
 * contains it. Returns null for an address outside every configured subnet.
 */
function networkOf(interfaces, ip) {
	for (const netif of interfaces || []) {
		for (const address of netif['ipv4-address'] || []) {
			if (address && inSubnet(ip, address.address, address.mask))
				return netif;
		}
	}

	return null;
}

/* The device of the interface that carries the default route, if any. */
function uplinkDevice(interfaces) {
	for (const netif of interfaces || []) {
		for (const route of netif.route || []) {
			if (route && route.target === '0.0.0.0' && route.mask === 0)
				return netif.device || null;
		}
	}

	return null;
}

/*
 * Port rows for the port panel: one row per physical port with its state and
 * speed. The rates are attached separately by withSmoothedRates(), so the
 * panel renders the same rows whether or not a previous sample exists.
 */
function buildPortRows(sample, interfaces) {
	const uplink = uplinkDevice(interfaces);

	return (sample && sample.ports || []).map(port => ({
		name: port.name,
		state: port.state || 'unknown',
		up: port.state === 'up' && port.speed != null,
		speed: port.speed != null ? port.speed : null,
		master: port.master || null,
		uplink: uplink != null && port.name === uplink,
		rx: port.rx,
		tx: port.tx,
		rxDropped: port.rxDropped,
		txDropped: port.txDropped,
		rxErrors: port.rxErrors,
		txErrors: port.txErrors
	}));
}

/* One row per bridge: the counters of the whole network, not of one port. */
function buildNetworkRows(sample) {
	return (sample && sample.networks || []).map(network => ({
		name: network.name,
		rx: network.rx,
		tx: network.tx
	}));
}

/*
 * Client rows: the hosts on the local networks, enriched with the interface
 * that owns their address. Hosts on the uplink network are the upstream
 * network's neighbours, not clients of this device, and are dropped: the
 * device lists them in its own tables, not this one.
 */
function buildClientRows(sample, interfaces, hostHints) {
	const uplink = uplinkDevice(interfaces);

	return (sample && sample.clients || []).map(client => {
		const netif = networkOf(interfaces, client.ip);
		const hint = hostHints ? hostHints[client.mac] : null;

		return {
			mac: client.mac || null,
			ip: client.ip,
			name: client.name || hostName(hint),
			network: netif ? netif.interface : null,
			uplink: netif != null && uplink != null && netif.device === uplink,
			rx: client.rx,
			tx: client.tx,
			/* Online means the kernel has a confirmed neighbour entry for the
			 * host (flags 0x2); a lease alone says nothing about presence. */
			reachable: client.reachable === true,
			online: client.reachable === true,
			lease: client.lease != null ? client.lease : null
		};
	}).filter(client => !client.uplink);
}

/*
 * Counts of active connections by the Linux conntrack offload markers. The
 * kernel marks connections in the hardware flowtable with HW_OFFLOAD; it
 * prints OFFLOAD only for those in the software flowtable. Connections with
 * neither marker are not offloaded by the flowtable. This is a connection
 * count, not a byte or traffic share.
 */
function buildOffloadModel(offload) {
	if (!offload)
		return null;

	const hardware = Number(offload.hardware);
	const software = Number(offload.software);
	const plain = Number(offload.plain);

	if (![ hardware, software, plain ].every(value => finite(value) && value >= 0))
		return null;

	const total = hardware + software + plain;

	return {
		hardware,
		software,
		plain,
		total,
		ratio: total > 0 ? hardware / total : null
	};
}

/* How many of the local clients are online and how many are known at all. */
function clientCounts(rows) {
	const list = rows || [];

	return {
		online: list.filter(row => row.online === true).length,
		known: list.length
	};
}

/*
 * A moving average of the last `size` rate samples per key. The counters the
 * kernel exposes move in steps (the conntrack ones update about every 30 s),
 * so a raw two-sample delta jumps; the window keeps the line readable.
 */
function createRateWindow(size) {
	return { size: size > 0 ? size : 1, values: new Map() };
}

function smoothedRate(window, key, rate) {
	if (!window || !finite(rate))
		return null;

	let list = window.values.get(key);

	if (!list) {
		list = [];
		window.values.set(key, list);
	}

	list.push(rate);

	while (list.length > window.size)
		list.shift();

	let sum = 0;

	for (const value of list)
		sum += value;

	return sum / list.length;
}

/* Attach a smoothed rate for rx/tx counters, keyed by interface or IP. */
function withSmoothedRates(rows, previousRows, elapsedMs, window, keyOf) {
	const before = new Map((previousRows || []).map(row => [ keyOf(row), row ]));

	return rows.map(row => {
		const key = keyOf(row);
		const prior = before.get(key);

		return Object.assign({}, row, {
			rxRate: prior ? smoothedRate(window, key + ':rx', counterRate(prior.rx, row.rx, elapsedMs)) : null,
			txRate: prior ? smoothedRate(window, key + ':tx', counterRate(prior.tx, row.tx, elapsedMs)) : null
		});
	});
}

/*
 * The rate of a link as parts the view can place itself: the arrow in its own
 * fixed slot and the value after it. A rate that is not known leaves its
 * direction out instead of rendering an empty slot.
 */
function rateParts(down, up) {
	const parts = [];
	const directions = [ [ 'down', '↓', down ], [ 'up', '↑', up ] ];

	for (const [ direction, arrow, rate ] of directions) {
		const text = formatRate(rate);

		if (text != null)
			parts.push({ direction, arrow, text, rate: finite(rate) ? rate : null });
	}

	return parts;
}

/*
 * The loopback interface is part of every router but never part of the
 * network path; an interface that only holds 127.0.0.0/8 is skipped.
 */
function isLocalInterface(netif) {
	const name = String(netif.interface || '');
	const device = String(netif.device || '');

	if (name === 'loopback' || device === 'lo')
		return false;

	for (const address of netif['ipv4-address'] || []) {
		if (address && typeof address.address === 'string' && address.address.indexOf('127.') === 0)
			return false;
	}

	return true;
}

/*
 * The topology: the Internet, this device, one node per local network and, at
 * the end of every network, one node that opens the client roster. The
 * individual hosts are deliberately not drawn: a network can hold a hundred
 * devices, and a path diagram is not a device list. Coordinates are in a
 * virtual canvas; the view scales it with the viewBox.
 *
 * The rates of the device-to-network edge are the bridge counters, read in
 * the direction of the traffic: download to the network, upload from it.
 *
 * model: { interfaces, networks, clients, identity, address, uptime }
 */
function buildTopology(model) {
	const nodes = [];
	const edges = [];
	const interfaces = (model.interfaces || []).filter(isLocalInterface);
	const clients = model.clients || [];
	const networks = model.networks || [];
	const uplink = uplinkDevice(interfaces);
	const uplinkNetwork = networks.find(network => network.name === uplink);

	const margin = 16;
	const colWidth = [ 230, 260, 230, 240 ];
	const gap = 140;
	const colX = [
		margin,
		margin + colWidth[0] + gap,
		margin + colWidth[0] + colWidth[1] + gap * 2,
		margin + colWidth[0] + colWidth[1] + colWidth[2] + gap * 3
	];
	const width = colX[3] + colWidth[3] + margin;
	const nodeHeight = 100;
	const gapY = 20;

	let internet = null;

	if (interfaces.some(netif => netif.device === uplink && netif.up)) {
		internet = {
			id: 'internet',
			kind: 'internet',
			x: colX[0], y: margin, width: colWidth[0], height: nodeHeight,
			title: _('Internet'),
			subtitle: uplinkInterfaceName(interfaces, uplink),
			/* The uplink rates live on the edge chip; the node shows identity. */
			lines: [ uplinkAddress(interfaces, uplink) ].filter(line => line != null),
			rates: []
		};

		nodes.push(internet);
	}

	nodes.push({
		id: 'device',
		kind: 'device',
		x: colX[1], y: margin, width: colWidth[1], height: nodeHeight,
		title: model.identity && model.identity.model ? model.identity.model : _('This device'),
		subtitle: model.identity && model.identity.hostname ? model.identity.hostname : null,
		lines: [
			model.address || null,
			model.uptime != null ? `${_('Uptime')}: ${model.uptime}` : null
		].filter(line => line != null),
		rates: []
	});

	if (internet) {
		edges.push({
			from: 'internet',
			to: 'device',
			rates: rateParts(uplinkNetwork && uplinkNetwork.rxRate, uplinkNetwork && uplinkNetwork.txRate)
		});
	}

	/* One node per local network that has an address and is not the uplink. */
	const lanInterfaces = interfaces.filter(netif =>
		netif.interface && netif.device && netif.device !== uplink &&
		Array.isArray(netif['ipv4-address']) && netif['ipv4-address'].length);

	let y = margin;
	let contentBottom = margin + nodeHeight;

	for (const netif of lanInterfaces) {
		const address = netif['ipv4-address'][0];
		const nodeId = `net-${netif.interface}`;
		const network = networks.find(entry => entry.name === netif.device);
		const members = clients.filter(client => client.network === netif.interface);
		const online = members.filter(client => client.online === true || client.reachable === true).length;

		nodes.push({
			id: nodeId,
			kind: 'network',
			x: colX[2], y, width: colWidth[2], height: nodeHeight,
			title: netif.interface,
			subtitle: netif.proto ? String(netif.proto).toUpperCase() : null,
			lines: [ `${address.address}/${address.mask}` ]
		});

		edges.push({
			from: 'device',
			to: nodeId,
			/* The bridge receives from the network and transmits to it. */
			rates: rateParts(network && network.txRate, network && network.rxRate)
		});

		/* The hosts themselves stay on the clients page; the path shows the
		 * roster as a single node that counts them and links to the list. */
		const rosterId = `clients-${netif.interface}`;

		nodes.push({
			id: rosterId,
			kind: 'clients',
			x: colX[3], y, width: colWidth[3], height: nodeHeight,
			title: _('View all clients'),
			subtitle: members.length
				? `${online} / ${members.length} ${_('online')}`
				: _('No clients yet'),
			lines: [],
			rates: [],
			href: 'admin/bbr/clients'
		});

		edges.push({ from: nodeId, to: rosterId, rates: [] });

		contentBottom = Math.max(contentBottom, y + nodeHeight);
		y = contentBottom + gapY * 2;
	}

	/*
	 * The Internet and the device feed every network below them, so they sit
	 * vertically centred on the whole column: a tall client list then fans
	 * out symmetrically instead of leaving the left half of the diagram
	 * empty.
	 */
	const height = Math.max(contentBottom + margin, margin + nodeHeight + margin);
	const centerY = Math.max(margin, Math.round((margin + contentBottom) / 2 - nodeHeight / 2));

	for (const node of nodes) {
		if (node.kind === 'internet' || node.kind === 'device')
			node.y = centerY;
	}

	return {
		width,
		height,
		nodes,
		edges
	};
}

/* The name of the uplink interface, for the Internet node. */
function uplinkInterfaceName(interfaces, uplink) {
	for (const netif of interfaces || []) {
		if (netif.device === uplink && netif.interface)
			return netif.interface;
	}

	return null;
}

/* The address of the uplink interface, for the Internet node. */
function uplinkAddress(interfaces, uplink) {
	for (const netif of interfaces || []) {
		if (netif.device === uplink && Array.isArray(netif['ipv4-address']) && netif['ipv4-address'].length) {
			const address = netif['ipv4-address'][0];

			return `${address.address}/${address.mask}`;
		}
	}

	return null;
}

/*
 * The uplink throughput history: one sample per poll, oldest first. The chart
 * plots these samples against the largest one in the window, so the vertical
 * scale is always labelled by the same number the chart uses.
 */
function createTrafficHistory(limit) {
	return { limit: limit > 0 ? limit : 1, samples: [] };
}

function pushTrafficSample(history, sample) {
	if (!history || !sample || !finite(sample.at) || !finite(sample.down) || !finite(sample.up))
		return;

	history.samples.push({ at: sample.at, down: sample.down, up: sample.up });

	while (history.samples.length > history.limit)
		history.samples.shift();
}

function trafficSeries(history) {
	const samples = history && Array.isArray(history.samples) ? history.samples : [];
	let max = 0;
	let spanMs = 0;

	if (samples.length > 1) {
		spanMs = samples[samples.length - 1].at - samples[0].at;

		for (const sample of samples)
			max = Math.max(max, sample.down, sample.up);
	}

	return { samples, max, spanMs };
}

/* The uplink of this device: its link speed and the live rates. */
function uplinkSummary(model) {
	const uplink = uplinkDevice(model.interfaces);
	const network = (model.networks || []).find(row => row.name === uplink);
	const port = (model.ports || []).find(row => row.name === uplink);

	return {
		name: uplink,
		speed: port ? port.speed : null,
		down: network ? network.rxRate : null,
		up: network ? network.txRate : null
	};
}

/* The CPU history keeps the last `limit` samples of every core. */
function createHistory(limit) {
	return { limit, samples: [] };
}

function pushHistory(history, sample) {
	if (!history || !sample || !sample.system || !sample.system.cpu)
		return;

	const cores = (sample.system.cpu.cores || []).map(core => ({
		index: core.index,
		busy: core.busy,
		total: core.total
	}));

	history.samples.push({ at: Date.now(), cores });

	while (history.samples.length > history.limit)
		history.samples.shift();
}

/*
 * Per-core percentage series for the sparkline: an array per core, each with
 * one value per consecutive sample pair.
 */
function historySeries(history) {
	const series = new Map();

	for (let i = 1; i < history.samples.length; i++) {
		const before = history.samples[i - 1];
		const after = history.samples[i];

		for (let c = 0; c < after.cores.length; c++) {
			const previousCore = before.cores[c];
			const currentCore = after.cores[c];

			if (!previousCore || previousCore.index !== currentCore.index)
				continue;

			if (!series.has(currentCore.index))
				series.set(currentCore.index, []);

			series.get(currentCore.index).push(cpuPercent(previousCore, currentCore));
		}
	}

	return Array.from(series, ([ index, values ]) => ({ index, values }));
}

const api = {
	counterRate,
	cpuPercent,
	formatBytes,
	formatRate,
	rateValue,
	niceCeil,
	formatLinkSpeed,
	formatClock,
	usageLevel,
	inSubnet,
	networkOf,
	uplinkDevice,
	buildPortRows,
	buildNetworkRows,
	buildClientRows,
	clientCounts,
	buildOffloadModel,
	createTrafficHistory,
	pushTrafficSample,
	trafficSeries,
	uplinkSummary,
	createRateWindow,
	withSmoothedRates,
	rateParts,
	buildTopology,
	createHistory,
	pushHistory,
	historySeries
};

if (typeof baseclass !== 'undefined')
	return baseclass.extend(api);

return api;
