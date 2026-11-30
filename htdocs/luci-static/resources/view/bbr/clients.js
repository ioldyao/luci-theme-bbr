'use strict';
'require view';
'require rpc';
'require bbr-lifecycle as lifecycle';
'require bbr-panels as panels';
'require bbr-theme as theme';

/*
 * BBR theme clients page.
 *
 * Lists the devices the router knows about and marks the ones that are
 * online right now. The read-only `luci.bbr.stat` plugin reports the
 * neighbours (with the kernel's reachable flag), the DHCP leases and the
 * per-host traffic counters; `network.interface.dump` attributes an address
 * to its local network and keeps the upstream interface out of the list.
 *
 * Data refreshes on the same two-second cadence as the dashboard. The module
 * is split into a pure part (row building, filtering, sorting) and a DOM
 * renderer, so the node test suite can exercise the model without a DOM.
 */

/* The counters move fast; the interface list rarely changes. */
const POLL_INTERVAL = 2000;
const SLOW_INTERVAL = 15000;
const RATE_WINDOW = 10;

const callBBRStat = typeof rpc !== 'undefined' ? rpc.declare({ object: 'luci.bbr', method: 'stat' }) : null;
const callNetworkDump = typeof rpc !== 'undefined' ? rpc.declare({ object: 'network.interface', method: 'dump' }) : null;

/* LuCI provides the translation helper as a global (cbi.js). */
const _ = (typeof window !== 'undefined' && typeof window._ === 'function')
	? window._
	: (text) => text;

/* Settle a single data source so one failure never blanks the page. */
function settle(fn) {
	return Promise.resolve().then(() => fn()).then(
		value => ({ state: 'available', value: value }),
		error => ({ state: 'error', error: error })
	);
}

function loadStat() {
	return settle(() => callBBRStat());
}

function loadNetwork() {
	return settle(() => callNetworkDump());
}

/* --- Pure model --------------------------------------------------------- */

/* The interfaces of a settled network dump; an absent answer is an empty list. */
function interfacesOf(networkResult) {
	return networkResult && networkResult.state === 'available'
		? (networkResult.value.interface || [])
		: [];
}

/* Numeric value of an IPv4 address, for a stable order of the table. */
function ipValue(ip) {
	const parts = String(ip == null ? '' : ip).split('.');
	let value = 0;

	if (parts.length !== 4)
		return Number.MAX_SAFE_INTEGER;

	for (const part of parts) {
		const octet = Number(part);

		if (!Number.isInteger(octet) || octet < 0 || octet > 255)
			return Number.MAX_SAFE_INTEGER;

		value = value * 256 + octet;
	}

	return value;
}

/* Online clients first, then by address. The table never jumps around. */
function sortRows(rows) {
	return (rows || []).slice().sort((a, b) =>
		(Number(b.online === true) - Number(a.online === true)) ||
		(ipValue(a.ip) - ipValue(b.ip)));
}

/* Does a row match the free-text filter (name, address, MAC or network)? */
function matchesFilter(row, needle) {
	if (!needle)
		return true;

	const haystack = [ row.name, row.ip, row.mac, row.network ].filter(Boolean).join(' ').toLowerCase();

	return haystack.indexOf(needle) !== -1;
}

/*
 * The rows the table shows. `previous` is the previous stat payload (for the
 * rate delta), `window` the moving-average window shared across polls.
 */
function visibleRows(options) {
	const rows = options.rows || [];
	const needle = String(options.filter || '').trim().toLowerCase();

	return sortRows(rows).filter(row =>
		matchesFilter(row, needle) && (!options.onlineOnly || row.online === true));
}

/* --- DOM helpers -------------------------------------------------------- */

function el(name, attrs, children) {
	return E(name, attrs, children);
}

/* A value that never renders an empty or missing value silently. */
function valueOr(value, fallback) {
	return (value == null || value === '') ? (fallback != null ? fallback : _('Unavailable')) : String(value);
}

/* One direction of a rate, the arrow in its own fixed column. */
function rateCell(direction, arrow, rate) {
	return el('div', { 'class': `bbr-rate-direction bbr-rate-${direction}` }, [
		el('span', { 'class': 'bbr-rate-arrow', 'aria-hidden': 'true' }, arrow),
		el('span', { 'class': 'bbr-rate-value' }, panels.formatRate(rate) || '—')
	]);
}

/* The online state of a client as a badge. */
function statusBadge(online) {
	/* TRANSLATOR: online state of a client device */
	const label = online ? _('Online') : _('Offline');

	return el('span', { 'class': `bbr-client-status ${online ? 'bbr-client-status-online' : 'bbr-client-status-offline'}` }, label);
}

/* When the client last moved traffic while this page was open, or a dash. */
function activityText(seen, now) {
	if (seen == null)
		return '—';

	return (now - seen < 10000) ? _('just now') : `${Math.round((now - seen) / 1000)} ${_('s ago')}`;
}

function buildTable(rows, lastSeen) {
	const table = el('table', { 'class': 'table bbr-clients-table' });
	const now = Date.now();

	table.appendChild(el('thead', {}, el('tr', { 'class': 'tr' }, [
		el('th', { 'class': 'th' }, _('Device')),
		el('th', { 'class': 'th' }, _('Network')),
		el('th', { 'class': 'th' }, _('Status')),
		el('th', { 'class': 'th' }, _('Traffic')),
		el('th', { 'class': 'th' }, _('Total')),
		el('th', { 'class': 'th' }, _('Last activity'))
	])));

	const body = el('tbody', {});

	for (const row of rows) {
		body.appendChild(el('tr', { 'class': 'tr' }, [
			el('td', { 'class': 'td' }, [
				el('div', { 'class': 'bbr-client-name' }, valueOr(row.name, row.ip)),
				el('div', { 'class': 'bbr-client-ip' }, row.ip),
				row.mac ? el('div', { 'class': 'bbr-client-mac' }, row.mac) : null
			].filter(Boolean)),
			el('td', { 'class': 'td' }, valueOr(row.network)),
			el('td', { 'class': 'td' }, statusBadge(row.online)),
			el('td', { 'class': 'td' }, [
				rateCell('down', '↓', row.rxRate),
				rateCell('up', '↑', row.txRate)
			]),
			el('td', { 'class': 'td' }, panels.formatBytes((row.rx || 0) + (row.tx || 0)) || '—'),
			el('td', { 'class': 'td' }, activityText(lastSeen[row.ip], now))
		]));
	}

	table.appendChild(body);

	return table;
}

/* The summary line above the table: how many of the known hosts are online. */
function buildSummary(rows) {
	const counts = panels.clientCounts(rows);

	return el('div', { 'class': 'bbr-clients-summary' }, [
		el('span', { 'class': 'bbr-clients-online' }, String(counts.online)),
		el('span', { 'class': 'bbr-clients-known' }, `/ ${counts.known}`),
		el('span', { 'class': 'bbr-clients-caption' }, _('online / known'))
	]);
}

/* --- View --------------------------------------------------------------- */

const api = {
	POLL_INTERVAL,

	/* Exposed for the test suite. */
	interfacesOf,
	ipValue,
	sortRows,
	matchesFilter,
	visibleRows,
	buildTable,
	buildSummary,

	title: _('Clients'),

	/* The clients page never saves anything itself. */
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	load: function() {
		/* Same theme guard as the dashboard: this is a plain LuCI view and
		 * only the bbr theme styles it. */
		const aside = theme.stepAsideFrom(typeof L !== 'undefined' ? L : null);

		if (aside)
			return aside;

		return Promise.all([ loadStat(), loadNetwork() ]).then(([ stat, network ]) => ({
			statResult: stat,
			network: network,
			at: Date.now()
		}));
	},

	/* Rebuild the table from the current state. */
	renderTable: function() {
		const state = this.__state;
		const host = this.__refs && this.__refs.table;

		if (!host)
			return;

		const available = state.statResult && state.statResult.state === 'available' &&
			state.network && state.network.state === 'available';

		if (!available) {
			host.replaceChildren(el('div', { 'class': 'bbr-dashboard-state' },
				stateLabel(state.statResult) || stateLabel(state.network) || _('Unavailable')));
			return;
		}

		host.replaceChildren(buildTable(visibleRows({
			rows: state.rows,
			filter: state.filter,
			onlineOnly: state.onlineOnly
		}), state.lastSeen));
	},

	pollStat: function() {
		const instance = this;

		return loadStat().then(result => {
			if (!generationIsCurrent(instance.__generation))
				return result;

			const state = instance.__state;
			const previous = state.statResult && state.statResult.state === 'available'
				? state.statResult.value
				: null;

			if (result.state === 'available' && state.network && state.network.state === 'available') {
				const interfaces = interfacesOf(state.network);
				const now = Date.now();

				state.previous = previous;
				state.rows = panels.withSmoothedRates(
					panels.buildClientRows(result.value, interfaces, null),
					previous ? panels.buildClientRows(previous, interfaces, null) : null,
					state.at ? now - state.at : POLL_INTERVAL,
					state.rateWindow, row => row.ip);
				state.at = now;

				for (const row of state.rows) {
					if ((row.rxRate || 0) > 0 || (row.txRate || 0) > 0)
						state.lastSeen[row.ip] = now;
				}
			}

			state.statResult = result;

			const summary = instance.__refs && instance.__refs.summary;

			if (summary)
				summary.replaceChildren(...buildSummary(state.rows).children);

			instance.renderTable();

			return result;
		});
	},

	pollNetwork: function() {
		const instance = this;

		return loadNetwork().then(result => {
			if (!generationIsCurrent(instance.__generation))
				return result;

			instance.__state.network = result;
			instance.__state.networkAt = Date.now();

			if (instance.__state.statResult && instance.__state.statResult.state === 'available')
				instance.pollStat();
			else
				instance.renderTable();

			return result;
		});
	},

	refresh: function() {
		return this.pollNetwork();
	},

	render: function(data) {
		const state = this.__state = {
			statResult: data.statResult,
			network: data.network,
			previous: null,
			rows: [],
			at: data.at,
			networkAt: Date.now(),
			filter: '',
			onlineOnly: false,
			lastSeen: {},
			rateWindow: panels.createRateWindow(RATE_WINDOW)
		};

		if (state.statResult && state.statResult.state === 'available' &&
			state.network && state.network.state === 'available') {
			const interfaces = interfacesOf(state.network);

			state.rows = panels.buildClientRows(state.statResult.value, interfaces, null);
		}

		const summary = el('div', { 'class': 'bbr-clients-summary' });
		const table = el('div', { 'class': 'bbr-clients-body' });
		const filter = el('input', {
			'class': 'bbr-client-filter',
			type: 'search',
			placeholder: _('Filter by name, address or network'),
			'aria-label': _('Filter clients')
		});
		const onlineToggle = el('input', {
			type: 'checkbox',
			'id': 'bbr-clients-online-only',
			'class': 'bbr-clients-toggle'
		});

		filter.addEventListener('input', () => {
			state.filter = filter.value;
			this.renderTable();
		});

		onlineToggle.addEventListener('change', () => {
			state.onlineOnly = onlineToggle.checked;
			this.renderTable();
		});

		this.__refs = { summary: summary, table: table };

		const onlineLabel = el('label', { 'class': 'bbr-clients-toggle-label', for: 'bbr-clients-online-only' }, [
			onlineToggle,
			el('span', {}, _('Show online only'))
		]);

		const root = el('div', { 'class': 'bbr-dashboard bbr-clients-page' }, [
			el('header', { 'class': 'bbr-dashboard-head' }, [
				el('h1', { 'class': 'bbr-dashboard-title' }, _('Clients')),
				el('div', { 'class': 'bbr-dashboard-toolbar bbr-dashboard-actions' }, [
					el('button', {
						'class': 'cbi-button bbr-dashboard-refresh',
						'click': () => this.refresh()
					}, _('Refresh'))
				])
			]),
			summary,
			el('div', { 'class': 'bbr-dashboard-card bbr-clients-card' }, [
				el('div', { 'class': 'bbr-panel-toolbar' }, [ filter, onlineLabel ]),
				table
			])
		]);

		summary.replaceChildren(...buildSummary(state.rows).children);

		this.__root = root;

		this.renderTable();
		startPolling(this);

		return root;
	}
};

/* --- Lifecycle ---------------------------------------------------------- */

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

/* A panel that cannot show a value says so instead of showing zeroes. */
function stateLabel(result) {
	if (!result || result.state === 'loading')
		return _('Loading...');

	if (result.state === 'error')
		/* TRANSLATOR: state line of a panel whose data source failed */
		return _('Unavailable (no permission or RPC error)');

	return null;
}

function startPolling(instance) {
	if (instance.__polling)
		return;

	instance.__polling = true;
	instance.__generation = currentGeneration();

	const tick = () => {
		if (!instance.__polling || !generationIsCurrent(instance.__generation))
			return;

		if (typeof document !== 'undefined' && document.visibilityState !== 'visible')
			return;

		instance.pollStat();

		if (Date.now() - (instance.__state.networkAt || 0) > SLOW_INTERVAL)
			instance.pollNetwork();
	};

	const onVisibility = () => {
		if (typeof document !== 'undefined' && document.visibilityState === 'visible' && instance.__polling)
			instance.pollStat();
	};

	scheduleInterval(tick, POLL_INTERVAL);
	addDocumentListener('visibilitychange', onVisibility);
}

if (typeof view !== 'undefined')
	return view.extend(api);

return api;
