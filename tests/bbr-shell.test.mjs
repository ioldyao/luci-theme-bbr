import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/* LuCI's loader evaluates a module file as a function body ending in a
 * `return`; do the same here so the shell can be imported without a DOM. */
const src = readFileSync(new URL('../htdocs/luci-static/resources/bbr-shell.js', import.meta.url), 'utf8');
const shellApi = new Function(src)();
const { renderShellModel } = shellApi;
const iaSrc = readFileSync(new URL('../htdocs/luci-static/resources/bbr-ia.js', import.meta.url), 'utf8');
const { buildDomains } = new Function(iaSrc)();
const tree = JSON.parse(readFileSync(new URL('./fixtures/menu-tree.json', import.meta.url), 'utf8'));
const domains = buildDomains(tree);

const resolve = (pathname, scriptname = '/cgi-bin/luci') => renderShellModel(domains, { pathname, scriptname });

test('matches a direct route after stripping the CGI scriptname', () => {
	const model = resolve('/cgi-bin/luci/admin/network/network');
	assert.equal(model.activeDomainId, 'network');
	assert.equal(model.activeItemPath, 'admin/network/network');
	assert.equal(model.activeGroup, 'network');
});

test('a child route highlights its longest matching parent item', () => {
	const model = resolve('/cgi-bin/luci/admin/status/logs/syslog/details');
	assert.equal(model.activeDomainId, 'monitor');
	/* The app is one entry; its tabs live inside the page. */
	assert.equal(model.activeItemPath, 'admin/status/logs');
});

test('matches an alias item through its target route url', () => {
	const aliasDomains = [ {
		id: 'extensions',
		title: 'Extensions',
		items: [ {
			path: 'admin/vantage/firewall-link',
			title: 'Firewall Link',
			actionType: 'alias',
			actionPath: 'admin/network/firewall/overview',
			url: 'admin/network/firewall/overview',
			domain: 'extensions',
			group: 'vantage',
			spaEligible: false
		} ]
	} ];
	const model = renderShellModel(aliasDomains, { pathname: '/cgi-bin/luci/admin/network/firewall/overview', scriptname: '/cgi-bin/luci' });
	assert.equal(model.activeItemPath, 'admin/vantage/firewall-link');
	assert.equal(model.activeDomainId, 'extensions');
});

test('normalizes a bare route string without a scriptname argument', () => {
	const model = renderShellModel(domains, '/cgi-bin/luci/admin/system/system');
	assert.equal(model.activeDomainId, 'system');
	assert.equal(model.activeItemPath, 'admin/system/system');
});

test('unmatched routes fall back to Extensions with only its breadcrumb', () => {
	const model = resolve('/cgi-bin/luci/admin/not-installed/page');
	assert.equal(model.activeDomainId, 'extensions');
	assert.equal(model.activeItemPath, null);
	assert.deepEqual(model.breadcrumbs, [ 'Extensions' ]);
});

test('composes the breadcrumb from domain, group, and item titles', () => {
	const model = resolve('/cgi-bin/luci/admin/network/firewall/zones');
	/* The group and the item share the name "Firewall"; it is not repeated. */
	assert.deepEqual(model.breadcrumbs, [ 'Security', 'Firewall' ]);
});

test('collapses a group title that repeats the domain title', () => {
	assert.deepEqual(resolve('/cgi-bin/luci/admin/network/network').breadcrumbs, [ 'Network', 'Interfaces' ]);
});

test('never repeats a crumb that repeats the one before it', () => {
	assert.deepEqual(resolve('/cgi-bin/luci/admin/system/system').breadcrumbs, [ 'System' ]);
});

test('does not repeat the BBR breadcrumb for its own dashboard', () => {
	assert.deepEqual(resolve('/cgi-bin/luci/admin/bbr/dashboard').breadcrumbs, [ 'BBR', 'Dashboard' ]);
	assert.deepEqual(resolve('/cgi-bin/luci/admin/bbr/clients').breadcrumbs, [ 'BBR', 'Clients' ]);
});

test('a group heading that repeats its only item is dropped', () => {
	assert.equal(shellApi.groupHeadingHidden({ group: 'BBR', items: [ { title: 'BBR' } ] }), true);
	assert.equal(shellApi.groupHeadingHidden({ group: 'BBR', items: [ { title: 'Dashboard' }, { title: 'Clients' } ] }), false);
});

test('the bbr landing is available with the section menu shape', () => {
	const section = {
		children: { admin: { children: { bbr: {
			title: 'BBR',
			satisfied: true,
			action: { type: 'firstchild' },
			children: {
				dashboard: { title: 'Dashboard', satisfied: true, action: { type: 'view', path: 'bbr/dashboard' } },
				clients: { title: 'Clients', satisfied: true, action: { type: 'view', path: 'bbr/clients' } }
			}
		} } } }
	};

	assert.equal(shellApi.bbrActionAvailable(section), true);

	/* A section without a dashboard page cannot be landed on. */
	const withoutDashboard = structuredClone(section);
	delete withoutDashboard.children.admin.children.bbr.children.dashboard;
	assert.equal(shellApi.bbrActionAvailable(withoutDashboard), false);

	/* The flat shape of an older menu still works. */
	const flat = {
		children: { admin: { children: { bbr: {
			title: 'BBR', satisfied: true, action: { type: 'view', path: 'bbr/dashboard' }
		} } } }
	};
	assert.equal(shellApi.bbrActionAvailable(flat), true);
});

test('the cached menu tree is flushed when the theme version changed', async () => {
	const calls = [];
	const storage = new Map();
	const saved = { window: globalThis.window, L: globalThis.L };

	globalThis.window = {
		sessionStorage: {
			getItem: key => (storage.has(key) ? storage.get(key) : null),
			setItem: (key, value) => storage.set(key, String(value))
		}
	};
	globalThis.L = {
		env: { resource_version: 'v1' },
		ui: { menu: {
			load: () => { calls.push('load'); return Promise.resolve({}); },
			flushCache: () => calls.push('flush')
		} }
	};

	await shellApi.loadMenuTree();
	assert.deepEqual(calls, [ 'flush', 'load' ], 'a first load flushes the stale cache');

	/* The same version keeps the cached tree. */
	calls.length = 0;
	await shellApi.loadMenuTree();
	assert.deepEqual(calls, [ 'load' ]);

	/* A new theme version flushes it again. */
	globalThis.L.env.resource_version = 'v2';
	calls.length = 0;
	await shellApi.loadMenuTree();
	assert.deepEqual(calls, [ 'flush', 'load' ]);

	globalThis.window = saved.window;
	globalThis.L = saved.L;
});

test('the landing redirect opens the bbr dashboard page', async () => {
	const calls = [];
	const env = {
		L: { env: { scriptname: '/cgi-bin/luci' }, url: path => '/cgi-bin/luci/' + path },
		location: { pathname: '/cgi-bin/luci/admin', replace: value => calls.push(value) },
		menu: Promise.resolve({
			children: { admin: { children: { bbr: {
				title: 'BBR',
				satisfied: true,
				action: { type: 'firstchild' },
				children: {
					dashboard: { title: 'Dashboard', satisfied: true, action: { type: 'view', path: 'bbr/dashboard' } }
				}
			} } } }
		})
	};

	assert.equal(await shellApi.handleRootRedirect(env), true);
	assert.deepEqual(calls, [ '/cgi-bin/luci/admin/bbr/dashboard' ]);
});

test('uses the translatable IA group title for context headings', () => {
	const system = resolve('/cgi-bin/luci/admin/system/system');
	const headings = system.contextGroups.map(group => group.group);
	assert.ok(headings.includes('System'));
	assert.ok(!headings.includes('system'));
	/* The Administration page is one entry, not a group of its own. */
	assert.ok(system.contextGroups.some(group => group.items.some(item => item.path === 'admin/system/admin')));
});

test('exports renderShellModel and startShell without requiring a DOM', () => {
	assert.equal(typeof shellApi.renderShellModel, 'function');
	assert.equal(typeof shellApi.startShell, 'function');
	assert.equal(typeof shellApi.setNavigationHook, 'function');
});

test('lists nonempty domains with counts and an active flag', () => {
	const model = resolve('/cgi-bin/luci/admin/network/network');
	assert.deepEqual(
		model.tabs.map(({ id, itemCount, active }) => [ id, itemCount, active ]),
		domains.map(domain => [ domain.id, domain.items.length, domain.id === 'network' ])
	);
});

test('groups only active-domain items into context groups', () => {
	const model = resolve('/cgi-bin/luci/admin/network/network');
	assert.ok(model.contextGroups.length > 0);
	assert.ok(model.contextGroups.every(group => group.items.every(item => item.domain === 'network')));
	assert.ok(model.contextGroups.some(group => group.items.some(item => item.path === 'admin/network/network')));
});

test('indexes every reachable item with its domain for keyboard search', () => {
	const model = resolve('/cgi-bin/luci/admin/network/network');
	assert.equal(model.searchIndex.length, domains.reduce((n, domain) => n + domain.items.length, 0));
	assert.equal(model.searchIndex.some(item => item.path === 'admin/dashboard'), false);
	assert.ok(model.searchIndex.some(item => item.path === 'admin/thirdparty/widgets' && item.domain === 'extensions'));
});

test('handles an empty menu without tabs or context items', () => {
	const model = renderShellModel([], { pathname: '/cgi-bin/luci/admin/system/system', scriptname: '/cgi-bin/luci' });
	assert.deepEqual(model.tabs, []);
	assert.deepEqual(model.contextGroups, []);
	assert.deepEqual(model.searchIndex, []);
	assert.equal(model.activeDomainId, 'extensions');
	assert.deepEqual(model.breadcrumbs, [ 'Extensions' ]);
});
