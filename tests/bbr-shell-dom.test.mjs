import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/*
 * Headless regression tests for the shell's domain tab layout.
 *
 * The overflow logic moves tab links between the tab strip and a popup that
 * is a *sibling* of the strip, so the tab set cannot be recovered from the
 * strip's DOM (querySelectorAll only sees the descendants). These tests run
 * the real shell against a small DOM double and drive several resize passes,
 * asserting that the tab set is a model, not a DOM side effect.
 */

const shellSrc = readFileSync(new URL('../htdocs/luci-static/resources/bbr-shell.js', import.meta.url), 'utf8');
const iaSrc = readFileSync(new URL('../htdocs/luci-static/resources/bbr-ia.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../htdocs/luci-static/bbr/cascade.css', import.meta.url), 'utf8');

const SCRIPTNAME = '/cgi-bin/luci';
const DOMAIN_IDS = [ 'bbr', 'network', 'wireless', 'security', 'vpn', 'services', 'monitor', 'system', 'extensions' ];

/* --- Selector matching -------------------------------------------------- */

function parseSelector(selector) {
	const not = /:not\(\[([\w-]+)\]\)/.exec(selector);
	const base = selector.replace(/:not\(\[[\w-]+\]\)/g, '').trim();
	const parts = base.match(/^[a-zA-Z][\w-]*|^\*|[.#][\w-]+|\[[^\]]*\]/g) || [];

	return { parts, notAttribute: not ? not[1] : null };
}

function matchesSelector(node, selector) {
	const { parts, notAttribute } = parseSelector(selector);

	if (notAttribute && node.hasAttribute(notAttribute))
		return false;

	for (const part of parts) {
		if (part[0] === '.') {
			if (!node.classList.contains(part.slice(1)))
				return false;
		}
		else if (part[0] === '#') {
			if (node.getAttribute('id') !== part.slice(1))
				return false;
		}
		else if (part[0] === '[') {
			const match = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part.replace(/^\[([^\]=]+)\]$/, '[$1]'));

			if (!match)
				return false;

			if (!node.hasAttribute(match[1]))
				return false;

			if (match[2] !== undefined && node.getAttribute(match[1]) !== match[2])
				return false;
		}
		else if (part !== '*') {
			if (node.tagName !== part.toUpperCase())
				return false;
		}
	}

	return true;
}

/* --- DOM double --------------------------------------------------------- */

function createHeadlessDom() {
	const hiddenRecords = new Set();
	const windowListeners = new Map();
	const documentListeners = new Map();
	const timers = new Map();
	const moves = [];
	let timerId = 0;
	let activeElement = null;

	class TextNode {
		constructor(text) {
			this.nodeType = 3;
			this.parentElement = null;
			this._text = String(text == null ? '' : text);
		}

		get textContent() { return this._text; }
		set textContent(value) { this._text = String(value == null ? '' : value); }
		descendants() { return []; }
	}

	function createClassList(node) {
		const read = () => (node.getAttribute('class') || '').split(/\s+/).filter(Boolean);
		const write = (list) => node.setAttribute('class', list.join(' '));

		return {
			add: (...names) => {
				const list = read();

				for (const name of names)
					if (list.indexOf(name) === -1)
						list.push(name);

				write(list);
			},
			remove: (...names) => write(read().filter(name => names.indexOf(name) === -1)),
			contains: (name) => read().indexOf(name) !== -1,
			toggle: (name, force) => {
				const has = read().indexOf(name) !== -1;
				const want = force === undefined ? !has : !!force;

				if (want && !has)
					write(read().concat([ name ]));
				else if (!want && has)
					write(read().filter(entry => entry !== name));

				return want;
			}
		};
	}

	class FakeElement {
		constructor(tagName) {
			this.tagName = String(tagName || 'div').toUpperCase();
			this.children = [];
			this.parentElement = null;
			this.attributes = new Map();
			this.listeners = new Map();
			this.offsetWidth = 0;
			this.clientWidth = 0;
			this.tabIndex = -1;
			this.style = {};
			this.dataset = {};
			this._text = '';
			this.classList = createClassList(this);
		}

		get id() { return this.getAttribute('id') || ''; }
		get firstChild() { return this.children[0] || null; }
		get firstElementChild() { return this.children[0] || null; }

		/* The theme's own script assigns className directly. */
		get className() { return this.getAttribute('class') || ''; }
		set className(value) { this.setAttribute('class', String(value)); }

		get textContent() {
			return this._text + this.children.map(child => child.textContent).join('');
		}

		set textContent(value) {
			this.children.forEach(child => { child.parentElement = null; });
			this.children = [];
			this._text = String(value == null ? '' : value);
		}

		get hidden() { return this.hasAttribute('hidden'); }

		set hidden(value) {
			if (value)
				this.setAttribute('hidden', 'hidden');
			else
				this.attributes.delete('hidden');
		}

		setAttribute(name, value) {
			this.attributes.set(String(name), String(value));

			if (name === 'hidden')
				hiddenRecords.add(this);
		}

		removeAttribute(name) { this.attributes.delete(String(name)); }
		hasAttribute(name) { return this.attributes.has(String(name)); }

		getAttribute(name) {
			return this.attributes.has(String(name)) ? this.attributes.get(String(name)) : null;
		}

		appendChild(node) {
			if (node.parentElement)
				node.parentElement.removeChild(node);

			node.parentElement = this;
			this.children.push(node);
			return node;
		}

		insertBefore(node, reference) {
			/* Record every move, with the parent relationship before the move:
			 * a same-parent re-insertion of a focused node drops the focus in a
			 * real browser, so the shell must not do it. */
			moves.push({ node, sameParent: node.parentElement === this });

			if (node.parentElement)
				node.parentElement.removeChild(node);

			const index = reference ? this.children.indexOf(reference) : -1;

			if (index === -1)
				this.children.push(node);
			else
				this.children.splice(index, 0, node);

			node.parentElement = this;
			return node;
		}

		removeChild(node) {
			const index = this.children.indexOf(node);

			if (index !== -1)
				this.children.splice(index, 1);

			node.parentElement = null;
			return node;
		}

		replaceChildren(...nodes) {
			this.children.forEach(child => { child.parentElement = null; });
			this.children = [];
			nodes.forEach(node => this.appendChild(node));
		}

		descendants() {
			const found = [];

			for (const child of this.children) {
				found.push(child, ...child.descendants());
			}

			return found;
		}

		querySelectorAll(selector) {
			return this.descendants().filter(node =>
				node instanceof FakeElement && matchesSelector(node, selector));
		}

		querySelector(selector) {
			return this.querySelectorAll(selector)[0] || null;
		}

		closest(selector) {
			let node = this;

			while (node) {
				if (node instanceof FakeElement && matchesSelector(node, selector))
					return node;

				node = node.parentElement;
			}

			return null;
		}

		contains(node) {
			while (node) {
				if (node === this)
					return true;

				node = node.parentElement;
			}

			return false;
		}

		focus() { activeElement = this; }
		blur() { if (activeElement === this) activeElement = null; }

		addEventListener(type, handler) {
			if (!this.listeners.has(type))
				this.listeners.set(type, []);

			this.listeners.get(type).push(handler);
		}

		removeEventListener() {}
	}

	const document = {
		documentElement: new FakeElement('html'),
		createElement: (tagName) => new FakeElement(tagName),
		createTextNode: (text) => new TextNode(text),
		getElementById: (id) => document.documentElement.querySelector('#' + id),
		querySelector: (selector) => document.documentElement.querySelector(selector),
		querySelectorAll: (selector) => document.documentElement.querySelectorAll(selector),
		addEventListener: (type, handler) => {
			if (!documentListeners.has(type))
				documentListeners.set(type, []);

			documentListeners.get(type).push(handler);
		},
		get activeElement() { return activeElement; },
		visibilityState: 'visible'
	};

	const window = {
		document,
		matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
		localStorage: { getItem: () => null, setItem() {} },
		sessionStorage: {
			data: new Map(),
			getItem(key) { return this.data.has(key) ? this.data.get(key) : null; },
			setItem(key, value) { this.data.set(key, String(value)); }
		},
		setTimeout: (fn) => { timers.set(++timerId, fn); return timerId; },
		clearTimeout: (id) => timers.delete(id),
		requestAnimationFrame: (fn) => { fn(); return 1; },
		addEventListener: (type, handler) => {
			if (!windowListeners.has(type))
				windowListeners.set(type, []);

			windowListeners.get(type).push(handler);
		},
		removeEventListener() {}
	};

	return {
		document,
		window,
		hiddenRecords,
		moves,
		activeElement: () => activeElement,
		dispatchDocument: (type, event) => (documentListeners.get(type) || []).forEach(handler => handler(event)),
		dispatchWindow: (type, event) => (windowListeners.get(type) || []).forEach(handler => handler(event)),
		flushTimers: () => {
			const pending = Array.from(timers.values());
			timers.clear();
			pending.forEach(fn => fn());
		}
	};
}

/* --- Fixtures ----------------------------------------------------------- */

/* A menu tree that yields one item in each of the nine theme domains. */
function menuTree() {
	return {
		children: {
			admin: {
				title: 'Administration',
				satisfied: true,
				action: { type: 'firstchild' },
				children: {
					bbr: {
						title: 'BBR',
						satisfied: true,
						action: { type: 'firstchild' },
						children: {
							dashboard: { title: 'Dashboard', satisfied: true, action: { type: 'view', path: 'bbr/dashboard' } },
							clients: { title: 'Clients', satisfied: true, action: { type: 'view', path: 'bbr/clients' } }
						}
					},
					network: {
						title: 'Network',
						satisfied: true,
						action: { type: 'firstchild' },
						children: {
							network: { title: 'Interfaces', satisfied: true, action: { type: 'view', path: 'admin/network/network' } },
							wireless: { title: 'Wireless', satisfied: true, action: { type: 'view', path: 'admin/network/wireless' } },
							firewall: { title: 'Firewall', satisfied: true, action: { type: 'view', path: 'admin/network/firewall' } }
						}
					},
					vpn: {
						title: 'VPN',
						satisfied: true,
						action: { type: 'firstchild' },
						children: {
							openvpn: { title: 'OpenVPN', satisfied: true, action: { type: 'view', path: 'admin/vpn/openvpn' } }
						}
					},
					services: {
						title: 'Services',
						satisfied: true,
						action: { type: 'firstchild' },
						children: {
							ssh: { title: 'SSH', satisfied: true, action: { type: 'view', path: 'admin/services/ssh' } }
						}
					},
					status: {
						title: 'Status',
						satisfied: true,
						action: { type: 'firstchild' },
						children: {
							overview: { title: 'Overview', satisfied: true, action: { type: 'view', path: 'admin/status/overview' } }
						}
					},
					system: {
						title: 'System',
						satisfied: true,
						action: { type: 'firstchild' },
						children: {
							system: { title: 'System', satisfied: true, action: { type: 'view', path: 'admin/system/system' } }
						}
					},
					custom: {
						title: 'Custom',
						satisfied: true,
						action: { type: 'firstchild' },
						children: {
							tool: { title: 'Tool', satisfied: true, action: { type: 'view', path: 'admin/custom/tool' } }
						}
					}
				}
			}
		}
	};
}

/* Build the static page skeleton the shell expects. */
function buildPage(document) {
	const body = document.documentElement.appendChild(document.createElement('body'));

	function make(tagName, attributes) {
		const node = document.createElement(tagName);

		for (const [ name, value ] of Object.entries(attributes || {}))
			node.setAttribute(name, value);

		body.appendChild(node);
		return node;
	}

	const topbar = make('header', { id: 'bbr-topbar' });
	const brand = document.createElement('a');
	brand.setAttribute('class', 'bbr-brand');
	topbar.appendChild(brand);
	make('button', { class: 'bbr-drawer-toggle' });
	make('nav', { id: 'bbr-domains' });
	make('div', { class: 'bbr-search' });

	const clock = document.createElement('time');
	clock.setAttribute('id', 'bbr-clock');
	topbar.appendChild(clock);

	make('div', { id: 'indicators' });

	const progress = document.createElement('div');
	progress.setAttribute('id', 'bbr-progress');
	progress.setAttribute('hidden', 'hidden');
	topbar.appendChild(progress);

	const shell = make('div', { id: 'bbr-shell' });
	shell.appendChild(document.createElement('aside')).setAttribute('id', 'bbr-context');

	const main = document.createElement('main');
	main.setAttribute('id', 'maincontent');
	shell.appendChild(main);

	const view = document.createElement('div');
	view.setAttribute('id', 'view');
	main.appendChild(view);
}

/* Load the real shell module against the DOM double. */
function createHarness(options = {}) {
	const dom = createHeadlessDom();

	buildPage(dom.document);

	const lifecycleCalls = [];
	const lifecycleMock = {
		shellGenerationId: 900,
		beginGeneration(kind) {
			return kind === 'shell' ? this.shellGenerationId : 1;
		},
		setIntervalIn(fn, ms, generation) {
			lifecycleCalls.push({ kind: 'interval', fn, ms, generation });
			return lifecycleCalls.length;
		},
		onDocument(type, fn, opts, generation) {
			lifecycleCalls.push({ kind: 'listener', type, fn, generation });
		}
	};

	const uciModule = options.uciModule !== undefined
		? options.uciModule
		: (options.changesFailure
			? { changes: () => Promise.reject(new Error('access denied')) }
			: { changes: () => Promise.resolve(options.changes || { changes: {} }) });

	const saved = {
		window: globalThis.window,
		document: globalThis.document,
		location: globalThis.location,
		L: globalThis.L,
		lifecycle: globalThis.lifecycle
	};

	/* The shell must never navigate on its own; record every attempt. */
	const locationCalls = [];
	const locationMock = {
		pathname: SCRIPTNAME + '/admin',
		get href() { return 'http://device' + this.pathname; },
		set href(value) { locationCalls.push({ kind: 'href', value }); },
		assign(value) { locationCalls.push({ kind: 'assign', value }); },
		replace(value) { locationCalls.push({ kind: 'replace', value }); }
	};

	globalThis.window = dom.window;
	globalThis.document = dom.document;
	globalThis.location = locationMock;
	globalThis.lifecycle = lifecycleMock;

	/* Evaluate the real IA module first, exactly as the loader would. */
	const iaModule = new Function(iaSrc)();

	globalThis.L = {
		env: { scriptname: SCRIPTNAME },
		url: (path) => SCRIPTNAME + '/' + path,
		ui: { menu: { load: () => Promise.resolve(menuTree()) } },
		require: (name) => {
			if (name === 'bbr-ia')
				return Promise.resolve(iaModule);

			if (name === 'uci')
				return uciModule ? Promise.resolve(uciModule) : Promise.reject(new Error('uci unavailable'));

			return Promise.reject(new Error('unexpected require: ' + name));
		}
	};

	const shellApi = new Function(shellSrc)();

	const restore = () => {
		globalThis.window = saved.window;
		globalThis.document = saved.document;
		globalThis.location = saved.location;
		globalThis.L = saved.L;
		globalThis.lifecycle = saved.lifecycle;
	};

	return {
		dom,
		shellApi,
		restore,
		lifecycleCalls,
		lifecycleMock,
		locationCalls,
		byId: (id) => dom.document.getElementById(id)
	};
}

function tabLinks(node) {
	return node.querySelectorAll('button[data-bbr-domain]');
}

function stripTabs(dom) {
	return tabLinks(dom.document.getElementById('bbr-domains'));
}

function menuTabs(dom) {
	return tabLinks(dom.document.getElementById('bbr-domains-overflow'));
}

function allTabs(dom) {
	return [ ...stripTabs(dom), ...menuTabs(dom) ];
}

function setWidths(dom, available, tabWidth) {
	const nav = dom.document.getElementById('bbr-domains');
	const more = nav.querySelector('.bbr-domains-more');

	nav.clientWidth = available;

	if (more)
		more.offsetWidth = 40;

	for (const link of allTabs(dom))
		link.offsetWidth = tabWidth;
}

function resize(dom) {
	dom.dispatchWindow('resize', {});
	dom.flushTimers();
}

function settle() {
	return new Promise(resolve => setImmediate(resolve));
}

/* The recorded insertBefore() calls that moved a domain tab. */
function tabMoves(dom) {
	return dom.moves.filter(move => move.node.getAttribute &&
		move.node.getAttribute('data-bbr-domain') !== null);
}

function tabIds(nodes) {
	return nodes.map(link => link.getAttribute('data-bbr-domain'));
}

/* The visible strip must always be a strictly increasing subsequence of the
 * model: a tab may be missing (it lives in the popup), but no tab may appear
 * before its model predecessor. */
function assertModelSubsequence(dom, message) {
	const ids = tabIds(stripTabs(dom));
	const indices = ids.map(id => DOMAIN_IDS.indexOf(id));

	for (const index of indices)
		assert.notEqual(index, -1, `${message}: unknown domain in ${ids.join(',')}`);

	for (let i = 1; i < indices.length; i++)
		assert.ok(indices[i] > indices[i - 1],
			`${message}: ${ids[i]} comes after ${ids[i - 1]} but the model order is ${DOMAIN_IDS.join(',')}`);

	assert.equal(new Set(ids).size, ids.length, `${message}: no duplicate tabs`);
}

function assertModelOrder(nodes, message) {
	const ids = tabIds(nodes);
	const indices = ids.map(id => DOMAIN_IDS.indexOf(id));

	for (let i = 1; i < indices.length; i++)
		assert.ok(indices[i] > indices[i - 1],
			`${message}: ${ids[i]} comes after ${ids[i - 1]} in the popup`);
}

/* Make one of the fixture domains the active one before the shell renders. */
function setActiveDomain(dom, domainId) {
	const paths = {
		bbr: '/admin/bbr/dashboard',
		network: '/admin/network/network',
		wireless: '/admin/network/wireless',
		security: '/admin/network/firewall',
		vpn: '/admin/vpn/openvpn',
		services: '/admin/services/ssh',
		monitor: '/admin/status/overview',
		system: '/admin/system/system',
		extensions: '/admin/custom/tool'
	};

	globalThis.location.pathname = SCRIPTNAME + paths[domainId];
	return dom;
}

/* --- Tests -------------------------------------------------------------- */

test('domain tabs are buttons in model order and switch context without navigation', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);

	const navigations = [];
	harness.shellApi.setNavigationHook((...args) => { navigations.push(args); return true; });
	harness.shellApi.startShell();
	await settle();

	const dom = harness.dom;
	const tabs = allTabs(dom);

	assert.deepEqual(tabIds(tabs).sort((a, b) => DOMAIN_IDS.indexOf(a) - DOMAIN_IDS.indexOf(b)), DOMAIN_IDS);
	for (const tab of tabs) {
		assert.equal(tab.tagName, 'BUTTON');
		assert.equal(tab.getAttribute('type'), 'button');
		assert.equal(tab.hasAttribute('href'), false);
	}

	const beforeLocation = globalThis.location.href;
	const beforePath = globalThis.location.pathname;
	const network = tabs.find(tab => tab.getAttribute('data-bbr-domain') === 'network');
	network.listeners.get('click')[0]({ target: network });

	assert.equal(globalThis.location.href, beforeLocation);
	assert.equal(globalThis.location.pathname, beforePath);
	assert.deepEqual(harness.locationCalls, []);
	assert.deepEqual(navigations, []);
	assert.ok(dom.document.getElementById('bbr-context').textContent.includes('Interfaces'));
	assert.equal(network.getAttribute('aria-current'), 'true');
});

test('a group heading that repeats its only item is not rendered twice', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);

	/* The bbr domain now has two pages, so its heading is useful. */
	setActiveDomain(harness.dom, 'bbr');
	harness.shellApi.startShell();
	await settle();

	const context = harness.dom.document.getElementById('bbr-context');
	const headings = context.querySelectorAll('.bbr-group-title').map(node => node.textContent);
	const links = context.querySelectorAll('a').map(node => node.textContent);

	assert.deepEqual(headings, [ 'BBR' ], 'the group heading is shown for the two pages');
	assert.ok(links.some(text => text.includes('Dashboard')), 'the dashboard link is rendered');
	assert.ok(links.some(text => text.includes('Clients')), 'the clients link is rendered');
});

test('refresh follows the current page after a manual domain switch', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);
	harness.shellApi.startShell();
	await settle();
	const services = allTabs(harness.dom).find(tab => tab.getAttribute('data-bbr-domain') === 'services');
	services.listeners.get('click')[0]({ target: services });
	harness.shellApi.refresh('admin/network/network', { focus: false });
	const selected = allTabs(harness.dom).filter(tab => tab.getAttribute('aria-current') === 'true');
	assert.equal(selected.length, 1);
	assert.equal(selected[0].getAttribute('data-bbr-domain'), 'network');
});

test('activating an overflowed domain tab moves focus to the visible overflow button', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);
	harness.shellApi.startShell();
	await settle();

	const dom = harness.dom;

	setWidths(dom, 250, 100);
	resize(dom);

	const nav = dom.document.getElementById('bbr-domains');
	const more = nav.querySelector('.bbr-domains-more');
	const menu = dom.document.getElementById('bbr-domains-overflow');

	/* Open the popup so the tab is both rendered and focusable. */
	more.listeners.get('click')[0]({});
	const tab = menuTabs(dom)[0];

	assert.ok(tab, 'the overflow popup owns at least one tab');
	assert.equal(menu.hidden, false, 'the popup is open before the click');

	/* A real popup click focuses the tab, then bubbles to the popup handler. */
	tab.focus();
	tab.listeners.get('click')[0]({ target: tab });
	menu.listeners.get('click')[0]({ target: tab });

	assert.equal(menu.hidden, true, 'the popup closes');
	assert.equal(more.hidden, false, 'the overflow button stays visible');

	const active = harness.dom.activeElement();

	assert.equal(active, more, 'the focus lands on the overflow button');
	assert.equal(menu.contains(active), false, 'the focus never stays inside the hidden popup');

	/* The selected tab returns to the strip at its model position. */
	const selected = stripTabs(dom).filter(entry => entry.getAttribute('aria-current') === 'true');

	assert.equal(selected.length, 1, 'exactly one strip tab is selected');
	assert.equal(selected[0].getAttribute('data-bbr-domain'),
		tab.getAttribute('data-bbr-domain'));
	assert.equal(harness.dom.activeElement(), more, 'the focus stays on the overflow button');
});

test('closing the overflow popup moves the focus out of the hidden container', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);
	harness.shellApi.startShell();
	await settle();

	const dom = harness.dom;

	setWidths(dom, 250, 100);
	resize(dom);

	const nav = dom.document.getElementById('bbr-domains');
	const more = nav.querySelector('.bbr-domains-more');
	const menu = dom.document.getElementById('bbr-domains-overflow');

	/* Opening focuses the first popup tab. */
	more.listeners.get('click')[0]({});
	assert.equal(menu.hidden, false);
	assert.ok(menu.contains(harness.dom.activeElement()), 'opening moves focus into the popup');

	/* A click outside closes the popup while it holds the focus. */
	dom.dispatchDocument('click', { target: dom.document.documentElement });

	assert.equal(menu.hidden, true, 'the outside click closes the popup');
	assert.equal(harness.dom.activeElement(), more, 'the focus returns to the overflow button');

	/* Escape is the explicit close and must behave the same. */
	more.listeners.get('click')[0]({});
	assert.ok(menu.contains(harness.dom.activeElement()));

	menu.listeners.get('keydown')[0]({ key: 'Escape', preventDefault() {} });

	assert.equal(menu.hidden, true, 'Escape closes the popup');
	assert.equal(harness.dom.activeElement(), more, 'Escape returns the focus to the overflow button');
});

test('a strip tab click keeps the focus on that tab', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);
	harness.shellApi.startShell();
	await settle();

	const dom = harness.dom;

	/* A roomy strip puts every tab in the strip. */
	setWidths(dom, 4000, 100);
	resize(dom);

	const tab = stripTabs(dom).find(entry => entry.getAttribute('data-bbr-domain') === 'network');

	assert.ok(tab, 'the network tab is in the strip');

	tab.focus();
	tab.listeners.get('click')[0]({ target: tab });

	assert.equal(harness.dom.activeElement(), tab, 'the clicked strip tab keeps the focus');
	assert.equal(tab.getAttribute('aria-current'), 'true');
});

test('the tab set survives repeated resize passes', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);

	harness.shellApi.startShell();
	await settle();

	const dom = harness.dom;

	/* The first layout pass ran with a zero width: every tab overflows. */
	assert.equal(allTabs(dom).length, DOMAIN_IDS.length);

	setWidths(dom, 4000, 100);
	resize(dom);
	assert.equal(allTabs(dom).length, DOMAIN_IDS.length, 'every tab returns when the strip is roomy');
	assert.equal(menuTabs(dom).length, 0, 'a roomy strip needs no overflow menu');

	setWidths(dom, 250, 100);
	resize(dom);
	assert.equal(allTabs(dom).length, DOMAIN_IDS.length, 'crowding only moves tabs');
	assert.ok(menuTabs(dom).length > 0, 'the crowded strip overflows');

	/* The regression: a second crowded pass used to lose the overflowed
	 * tabs, because they were queried from the strip instead of the model. */
	resize(dom);
	assert.equal(allTabs(dom).length, DOMAIN_IDS.length, 'a repeated resize keeps every tab');
	assert.equal(stripTabs(dom).length + menuTabs(dom).length, DOMAIN_IDS.length);

	setWidths(dom, 4000, 100);
	resize(dom);
	assert.equal(allTabs(dom).length, DOMAIN_IDS.length);
	assert.equal(menuTabs(dom).length, 0);

	setWidths(dom, 250, 100);
	resize(dom);
	resize(dom);
	resize(dom);
	assert.equal(allTabs(dom).length, DOMAIN_IDS.length);
});

test('every domain stays reachable exactly once across layouts', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);

	harness.shellApi.startShell();
	await settle();

	const dom = harness.dom;

	for (const available of [ 250, 4000, 120, 640, 250 ]) {
		setWidths(dom, available, 100);
		resize(dom);
		resize(dom);

		const ids = allTabs(dom).map(link => link.getAttribute('data-bbr-domain')).sort();

		assert.deepEqual(ids, [ ...DOMAIN_IDS ].sort(), `every domain is reachable at width ${available}`);
	}
});

test('the overflow menu lists the overflowed tabs with their labels', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);

	harness.shellApi.startShell();
	await settle();

	const dom = harness.dom;

	setWidths(dom, 250, 100);
	resize(dom);

	const nav = dom.document.getElementById('bbr-domains');
	const more = nav.querySelector('.bbr-domains-more');

	assert.ok(more, 'the overflow button exists');
	assert.equal(more.hasAttribute('hidden'), false, 'the crowded strip shows the overflow button');
	assert.equal(more.getAttribute('aria-haspopup'), 'true');
	assert.equal(more.getAttribute('aria-expanded'), 'false');

	const overflowed = menuTabs(dom);

	assert.ok(overflowed.length > 0, 'the overflow menu owns the tabs that do not fit');

	for (const link of overflowed) {
		assert.notEqual(link.textContent.trim(), '', 'an overflowed tab keeps its label');
		assert.equal(link.tagName, 'BUTTON', 'an overflowed tab is a button');
		assert.equal(link.getAttribute('type'), 'button');
		assert.equal(link.hasAttribute('href'), false);
	}

	/* A roomy strip hides the button again. */
	setWidths(dom, 4000, 100);
	resize(dom);

	assert.equal(more.hasAttribute('hidden'), true, 'the roomy strip hides the overflow button');
	assert.equal(menuTabs(dom).length, 0, 'and leaves no popup content behind');
});

test('a layout pass never re-inserts a tab that is already in the strip', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);

	harness.shellApi.startShell();
	await settle();

	const dom = harness.dom;

	/* Crowd the strip so a set of tabs moves into the popup. */
	setWidths(dom, 250, 100);
	resize(dom);
	assert.ok(menuTabs(dom).length > 0);

	/* A roomy pass must recover them. Those tabs come from the hidden popup,
	 * so moving them cannot drop the focus - they are recorded with a
	 * different parent. */
	dom.moves.length = 0;
	setWidths(dom, 4000, 100);
	resize(dom);

	const recovered = tabMoves(dom);

	assert.ok(recovered.length > 0, 'the popup tabs are recovered');
	assert.ok(recovered.every(move => move.sameParent === false),
		'recovery only moves tabs that actually left the strip');
	assert.equal(allTabs(dom).length, DOMAIN_IDS.length);

	/* A crowded pass from a full strip moves tabs into the popup through
	 * appendChild; no tab that stays in the strip is re-inserted. */
	dom.moves.length = 0;
	setWidths(dom, 250, 100);
	resize(dom);

	assert.equal(tabMoves(dom).length, 0,
		'no tab that stays in the strip is re-inserted');
	assert.equal(allTabs(dom).length, DOMAIN_IDS.length);

	/* The repeated crowded pass recovers the popup tabs first; those moves are
	 * cross-parent only. */
	dom.moves.length = 0;
	resize(dom);

	assert.ok(tabMoves(dom).length > 0, 'the popup tabs are recovered again');
	assert.ok(tabMoves(dom).every(move => move.sameParent === false),
		'the recovery never re-inserts a tab inside the same parent');
	assert.equal(allTabs(dom).length, DOMAIN_IDS.length);

	/* Growing the strip while the active tab (the last model tab) is kept
	 * beyond the fitting prefix must still restore model order, and still only
	 * through cross-parent moves. */
	setWidths(dom, 4000, 100);
	resize(dom);
	setWidths(dom, 250, 100);
	resize(dom);

	assert.deepEqual(tabIds(stripTabs(dom)), [ 'bbr', 'network', 'extensions' ],
		'the narrow strip is the fitting prefix plus the active tab');

	dom.moves.length = 0;
	setWidths(dom, 640, 100);
	resize(dom);

	assert.ok(tabMoves(dom).length > 0, 'a growing strip recovers overflowed tabs');
	assert.ok(tabMoves(dom).every(move => move.sameParent === false),
		'the growth recovery only moves tabs that were in the popup');
	assert.deepEqual(tabIds(stripTabs(dom)),
		[ 'bbr', 'network', 'wireless', 'security', 'vpn', 'extensions' ],
		'the active tab returns to its model position when the strip grows');
	assertModelSubsequence(dom, 'after growth');
});

test('an active tab beyond the prefix returns to model order as the strip grows', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);

	/* The last model domain is active, so the narrow strip keeps the fitting
	 * prefix plus a tab that belongs after every other kept tab. */
	setActiveDomain(harness.dom, 'extensions');
	harness.shellApi.startShell();
	await settle();

	const dom = harness.dom;

	setWidths(dom, 250, 100);
	resize(dom);

	assert.deepEqual(tabIds(stripTabs(dom)), [ 'bbr', 'network', 'extensions' ],
		'the narrow strip is the fitting prefix plus the active tab');
	assertModelSubsequence(dom, 'narrow');
	assertModelOrder(menuTabs(dom), 'the narrow popup keeps model order');

	/* Widening in two steps: the tab that was kept ahead of its predecessors
	 * must move behind them instead of staying out of order. */
	setWidths(dom, 450, 100);
	resize(dom);

	assert.deepEqual(tabIds(stripTabs(dom)),
		[ 'bbr', 'network', 'wireless', 'extensions' ],
		'the first growth restores the active tab to its model position');
	assertModelSubsequence(dom, 'first growth');
	assertModelOrder(menuTabs(dom), 'the first growth popup keeps model order');

	setWidths(dom, 640, 100);
	resize(dom);

	assert.deepEqual(tabIds(stripTabs(dom)),
		[ 'bbr', 'network', 'wireless', 'security', 'vpn', 'extensions' ],
		'the second growth keeps the active tab last, in model order');
	assert.deepEqual(tabIds(menuTabs(dom)), [ 'services', 'monitor', 'system' ],
		'the popup still holds the remaining tabs in model order');
	assertModelSubsequence(dom, 'second growth');

	/* Fully roomy: every tab returns to the strip in model order. */
	setWidths(dom, 900, 100);
	resize(dom);

	assert.deepEqual(tabIds(stripTabs(dom)), DOMAIN_IDS,
		'the roomy strip shows every tab in model order');
	assert.equal(menuTabs(dom).length, 0);
	assert.equal(allTabs(dom).length, DOMAIN_IDS.length);
});

test('an active tab in the middle of the model keeps model order as the strip grows', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);

	setActiveDomain(harness.dom, 'services');
	harness.shellApi.startShell();
	await settle();

	const dom = harness.dom;

	setWidths(dom, 250, 100);
	resize(dom);

	assert.deepEqual(tabIds(stripTabs(dom)), [ 'bbr', 'network', 'services' ],
		'the narrow strip is the fitting prefix plus the middle active tab');
	assertModelSubsequence(dom, 'narrow');
	assertModelOrder(menuTabs(dom), 'the narrow popup keeps model order');

	setWidths(dom, 450, 100);
	resize(dom);

	assert.deepEqual(tabIds(stripTabs(dom)),
		[ 'bbr', 'network', 'wireless', 'services' ],
		'the first growth inserts the recovered tab before the active one');
	assertModelSubsequence(dom, 'first growth');
	assertModelOrder(menuTabs(dom), 'the first growth popup keeps model order');

	setWidths(dom, 640, 100);
	resize(dom);

	assert.deepEqual(tabIds(stripTabs(dom)),
		[ 'bbr', 'network', 'wireless', 'security', 'vpn', 'services' ],
		'the second growth keeps the model order around the active tab');
	assert.deepEqual(tabIds(menuTabs(dom)), [ 'monitor', 'system', 'extensions' ],
		'the popup still holds the remaining tabs in model order');
	assertModelSubsequence(dom, 'second growth');

	const active = stripTabs(dom).filter(link => link.getAttribute('aria-current') === 'true');
	assert.equal(active.length, 1, 'exactly one tab is marked active');
	assert.equal(active[0].getAttribute('data-bbr-domain'), 'services');
});

test('a shell refresh rebuilds the tab set without duplicates', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);

	harness.shellApi.startShell();
	await settle();

	const dom = harness.dom;

	/* Put the strip into an overflowing state first. */
	setWidths(dom, 250, 100);
	resize(dom);
	assert.ok(menuTabs(dom).length > 0);

	/* A re-render replaces the whole tab set. */
	harness.shellApi.refresh('admin/network/network');

	const strip = stripTabs(dom);
	const ids = allTabs(dom).map(link => link.getAttribute('data-bbr-domain'));

	assert.equal(allTabs(dom).length, DOMAIN_IDS.length, 'the re-render keeps every tab');
	assert.equal(new Set(ids).size, ids.length, 'the re-render creates no duplicate tabs');
	assert.equal(menuTabs(dom).length, 0, 'the stale popup content is dropped');
	assert.deepEqual(strip.map(link => link.getAttribute('data-bbr-domain')), DOMAIN_IDS,
		'the strip keeps the model order');
});

test('the drawer backdrop keeps its class', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);

	harness.shellApi.startShell();
	await settle();

	const shell = harness.dom.document.getElementById('bbr-shell');
	const backdrop = shell.querySelector('.bbr-drawer-backdrop');

	assert.ok(backdrop, 'the backdrop is reachable through its class');
	assert.equal(backdrop.className, 'bbr-drawer-backdrop');
	assert.equal(backdrop.getAttribute('aria-label'), 'Close menu');
});

test('every control toggled through .hidden has a matching [hidden] rule', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);

	harness.shellApi.startShell();
	await settle();

	const dom = harness.dom;

	/* Drive the overflow toggle so the popup and the button are both seen. */
	setWidths(dom, 250, 100);
	resize(dom);
	setWidths(dom, 4000, 100);
	resize(dom);

	const checked = [];

	for (const node of harness.dom.hiddenRecords) {
		const id = node.getAttribute('id');
		const classes = (node.getAttribute('class') || '').split(/\s+/).filter(Boolean);
		const selectors = [];

		if (id)
			selectors.push('#' + id);

		for (const name of classes)
			selectors.push('.' + name);

		if (!selectors.length)
			continue;

		checked.push(...selectors);

		const styled = selectors.some(selector => {
			const rule = new RegExp(selector.replace(/[.#]/g, '\\$&') + '\\[hidden\\][^{]*\\{[^}]*display:\\s*none');

			return rule.test(css);
		});

		assert.ok(styled, `the hidden state of ${selectors.join(' / ')} must be styled`);
	}

	/* The controls this regression cares about must all have been checked. */
	const covered = (fragment) => checked.some(selector => selector.indexOf(fragment) !== -1);

	assert.ok(covered('bbr-domains-more'), 'the overflow button is covered');
	assert.ok(covered('bbr-domains-overflow'), 'the overflow popup is covered');
	assert.ok(covered('bbr-search-results'), 'the search result list is covered');
});

test('the clock renders immediately and refreshes on a shell-generation timer', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);

	harness.shellApi.startShell();
	await settle();

	const clock = harness.byId('bbr-clock');

	assert.ok(clock);
	assert.match(clock.textContent, /\d{1,2}:\d{2}/, 'the clock shows a time');
	assert.ok(clock.getAttribute('datetime'), 'the clock carries a machine readable datetime');

	const timer = harness.lifecycleCalls.find(call => call.kind === 'interval' && call.ms === 60000);

	assert.ok(timer, 'the clock registers a one-minute timer');
	assert.equal(timer.generation, harness.lifecycleMock.shellGenerationId,
		'the clock timer belongs to the shell generation');
});

test('the pending changes badge shows a non-zero count', async (t) => {
	const harness = createHarness({ changes: { network: [ [ 'set', 'lan', 'up', '1' ] ], system: [ [ 'set', 'system', 'hostname', 'x' ] ] } });
	t.after(harness.restore);

	harness.shellApi.startShell();
	await settle();

	const badge = harness.byId('bbr-changes');

	assert.ok(badge, 'the badge is created');
	assert.equal(badge.hidden, false, 'a non-zero count reveals the badge');
	assert.equal(badge.textContent, '2');
	assert.match(badge.getAttribute('aria-label'), /2/, 'the count reaches the accessible label');
});

test('the pending changes badge stays hidden on an empty change set', async (t) => {
	const harness = createHarness({ changes: { changes: {} } });
	t.after(harness.restore);

	harness.shellApi.startShell();
	await settle();

	const badge = harness.byId('bbr-changes');

	assert.ok(badge, 'the badge exists so a later poll can reveal it');
	assert.equal(badge.hidden, true);
});

test('the pending changes badge hides silently when uci.changes() fails', async (t) => {
	const originalError = console.error;
	const errors = [];

	console.error = (...args) => errors.push(args);
	t.after(() => { console.error = originalError; });

	const harness = createHarness({ changesFailure: true });
	t.after(harness.restore);

	harness.shellApi.startShell();
	await settle();

	const badge = harness.byId('bbr-changes');

	assert.equal(badge.hidden, true, 'a denied call hides the badge');
	assert.equal(errors.length, 1, 'the failure is logged exactly once');
});

test('the pending changes poll pauses while the document is hidden', async (t) => {
	let calls = 0;
	const harness = createHarness({ uciModule: { changes: () => { calls++; return Promise.resolve({ changes: {} }); } } });
	t.after(harness.restore);

	harness.shellApi.startShell();
	await settle();

	const poll = harness.lifecycleCalls.find(call => call.kind === 'interval' && call.ms === 30000);
	assert.ok(poll, 'the badge registers a poll timer');
	assert.equal(calls, 1, 'the first poll ran on start');

	harness.dom.document.visibilityState = 'hidden';
	poll.fn();
	await settle();
	assert.equal(calls, 1, 'a hidden document does not poll');

	harness.dom.document.visibilityState = 'visible';
	poll.fn();
	await settle();
	assert.equal(calls, 2, 'a visible document polls again');
});

test('the user menu toggles aria-expanded and closes on Escape with focus return', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);

	harness.shellApi.startShell();
	await settle();

	const toggle = harness.dom.document.querySelector('.bbr-user-toggle');
	const panel = harness.byId('bbr-user-menu');

	assert.ok(toggle, 'the user menu has an accessible toggle');
	assert.ok(panel, 'the user menu has a panel');
	assert.equal(toggle.getAttribute('aria-haspopup'), 'true');
	assert.equal(toggle.getAttribute('aria-controls'), 'bbr-user-menu');
	assert.equal(toggle.getAttribute('aria-expanded'), 'false');
	assert.equal(panel.hidden, true);

	toggle.listeners.get('click')[0]({});
	assert.equal(toggle.getAttribute('aria-expanded'), 'true');
	assert.equal(panel.hidden, false);
	assert.equal(harness.dom.activeElement(), panel.querySelector('a'),
		'opening moves focus to the first menu entry');

	const escape = { key: 'Escape', preventDefault() {} };
	panel.listeners.get('keydown')[0](escape);
	assert.equal(toggle.getAttribute('aria-expanded'), 'false');
	assert.equal(panel.hidden, true);
	assert.equal(harness.dom.activeElement(), toggle, 'Escape returns focus to the toggle');
});

test('the user menu links to the language settings and the logout action', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);

	harness.shellApi.startShell();
	await settle();

	const panel = harness.byId('bbr-user-menu');
	const links = panel.querySelectorAll('a');

	assert.deepEqual(links.map(link => link.getAttribute('href')), [
		SCRIPTNAME + '/admin/system/system',
		SCRIPTNAME + '/admin/logout'
	]);
	assert.equal(links[0].textContent, 'Language and Style');
	assert.equal(links[1].textContent, 'Log out');
	assert.ok(links[1].classList.contains('bbr-logout'));
});

test('the shell exposes a progress bar toggle for the router', async (t) => {
	const harness = createHarness();
	t.after(harness.restore);

	harness.shellApi.startShell();
	await settle();

	const bar = harness.byId('bbr-progress');

	assert.ok(bar, 'the topbar carries the progress bar');
	assert.equal(bar.hidden, true, 'the bar starts hidden');

	harness.shellApi.setProgress(true);
	assert.equal(bar.hidden, false);
	assert.equal(bar.getAttribute('aria-hidden'), 'false');

	harness.shellApi.setProgress(false);
	assert.equal(bar.hidden, true);
	assert.equal(bar.getAttribute('aria-hidden'), 'true');
});
