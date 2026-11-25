import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../htdocs/luci-static/resources/bbr-ia.js', import.meta.url), 'utf8');
const { buildDomains } = new Function(src)();
const tree = JSON.parse(readFileSync(new URL('./fixtures/menu-tree.json', import.meta.url), 'utf8'));
const domains = buildDomains(tree);
const byId = Object.fromEntries(domains.map(domain => [domain.id, domain]));
const item = (domain, path) => byId[domain]?.items.find(entry => entry.path === path);
const allItems = domains.flatMap(domain => domain.items);
const paths = allItems.map(entry => entry.path).sort();

/* Every reachable leaf verified in device-snapshot.md, plus the theme's own
 * bbr entry and the single alias whose target does not exist in the tree. */
const EXPECTED_PATHS = [
	'admin/bbr/clients',
	'admin/bbr/dashboard',
	'admin/network/dhcp',
	'admin/network/diagnostics',
	'admin/network/dns',
	'admin/network/firewall/custom',
	'admin/network/firewall/forwards',
	'admin/network/firewall/ipsets',
	'admin/network/firewall/overview',
	'admin/network/firewall/rules',
	'admin/network/firewall/snats',
	'admin/network/firewall/zones',
	'admin/network/network',
	'admin/network/routes',
	'admin/network/switch',
	'admin/network/switch-vlan',
	'admin/services/dhcp/ranges',
	'admin/services/honk',
	'admin/status/iptables',
	'admin/status/logs/dmesg',
	'admin/status/logs/syslog',
	'admin/status/nftables',
	'admin/status/overview',
	'admin/status/processes',
	'admin/status/realtime/bandwidth',
	'admin/status/realtime/connections',
	'admin/status/realtime/load',
	'admin/status/routes',
	'admin/status/routesj',
	'admin/system/admin/dropbear',
	'admin/system/admin/password',
	'admin/system/admin/pwpolicy',
	'admin/system/admin/repokeys',
	'admin/system/admin/sshkeys',
	'admin/system/admin/uhttpd',
	'admin/system/crontab',
	'admin/system/flash',
	'admin/system/leds',
	'admin/system/mounts',
	'admin/system/package-manager',
	'admin/system/plugins',
	'admin/system/reboot',
	'admin/system/startup',
	'admin/system/system',
	'admin/thirdparty/widgets',
	'admin/vantage/unavailable'
];

test('exposes the domain metadata with english msgid titles', () => {
	assert.deepEqual(domains.map(domain => [domain.id, domain.title]), [
		[ 'bbr', 'BBR' ],
		[ 'network', 'Network' ],
		[ 'security', 'Security' ],
		[ 'services', 'Services' ],
		[ 'monitor', 'Monitoring' ],
		[ 'system', 'System' ],
		[ 'extensions', 'Extensions' ]
	]);
});

test('surfaces exactly the reachable inventory routes', () => {
	assert.deepEqual(paths, [ ...EXPECTED_PATHS ].sort());
});

test('maps real network entries and keeps raw titles and route urls', () => {
	const interfaces = item('network', 'admin/network/network');
	assert.ok(interfaces);
	assert.equal(interfaces.title, 'Interfaces');
	assert.equal(interfaces.url, 'admin/network/network');
	assert.equal(interfaces.actionType, 'view');
	assert.equal(interfaces.actionPath, 'network/interfaces');
	assert.equal(interfaces.domain, 'network');
	assert.equal(interfaces.group, 'network');
	assert.equal(interfaces.groupTitle, 'Network');
});

test('carries a translatable group title taken from the titled container ancestor', () => {
	assert.equal(item('network', 'admin/services/dhcp/ranges').groupTitle, 'Services');
	assert.equal(item('services', 'admin/services/honk').groupTitle, 'Services');
	assert.equal(item('monitor', 'admin/status/overview').groupTitle, 'Status');
	assert.equal(item('monitor', 'admin/status/logs/syslog').groupTitle, 'Status');
	assert.equal(item('system', 'admin/system/system').groupTitle, 'System');
	assert.equal(item('system', 'admin/system/admin/password').groupTitle, 'Administration');
	assert.equal(item('extensions', 'admin/thirdparty/widgets').groupTitle, 'Third Party');
});

test('gives the firewall section its own group title', () => {
	for (const path of [
		'admin/network/firewall/zones', 'admin/network/firewall/forwards', 'admin/network/firewall/rules',
		'admin/network/firewall/snats', 'admin/network/firewall/ipsets', 'admin/network/firewall/custom'
	])
		assert.equal(item('security', path).groupTitle, 'Firewall', path);
	assert.equal(item('security', 'admin/network/firewall/overview').groupTitle, 'Firewall');
});

test('falls back to the capitalised path segment when no titled ancestor exists', () => {
	const loose = structuredClone(tree);
	loose.children.admin.children.loose = {
		title: 'Loose page',
		satisfied: true,
		action: { type: 'view', path: 'loose/page' }
	};
	const looseLeaf = buildDomains(loose).flatMap(domain => domain.items)
		.find(entry => entry.path === 'admin/loose');

	assert.ok(looseLeaf);
	assert.equal(looseLeaf.groupTitle, 'Loose');
	assert.equal(item('bbr', 'admin/bbr/dashboard').groupTitle, 'BBR');

	/* A titled top-level branch is not a section ancestor, so the leaf falls
	 * back to its capitalised path segment rather than the branch title. */
	const extra = structuredClone(tree);
	extra.children.extra = {
		title: 'Extra Root',
		satisfied: true,
		action: { type: 'firstchild' },
		children: {
			leaf: { title: 'Leaf', satisfied: true, action: { type: 'view', path: 'extra/leaf' } }
		}
	};
	const leaf = buildDomains(extra).find(domain => domain.id === 'extensions').items
		.find(entry => entry.path === 'extra/leaf');

	assert.ok(leaf);
	assert.equal(leaf.groupTitle, 'Extra');
});

test('classifies the device switch and firewall routes in their correct domains', () => {
	assert.ok(item('network', 'admin/network/switch'), 'the switch page belongs to Network');
	assert.equal(item('network', 'admin/network/switch').domain, 'network');
	assert.ok(item('network', 'admin/network/switch-vlan'), 'the switch VLAN page belongs to Network');
	assert.equal(item('network', 'admin/network/switch-vlan').domain, 'network');

	const withRules = structuredClone(tree);
	withRules.children.admin.children.network.children.fwrules = {
		title: 'Firewall rules', order: 45, satisfied: true,
		action: { type: 'view', path: 'network/fwrules' }
	};

	const rules = buildDomains(withRules).find(domain => domain.id === 'security')
		.items.find(entry => entry.path === 'admin/network/fwrules');

	assert.ok(rules, 'the firewall rules page belongs to Security');
	assert.equal(rules.domain, 'security');
	assert.equal(buildDomains(withRules).flatMap(domain => domain.items)
		.some(entry => entry.path === 'admin/dashboard'), false);
});

test('classifies the network config leaves', () => {
	for (const path of [ 'admin/network/dhcp', 'admin/network/dns', 'admin/network/routes', 'admin/network/diagnostics' ])
		assert.ok(item('network', path), `${path} should be in Network`);
});

test('classifies admin/network/bandwidth as Monitoring per spec 6.2', () => {
	const bandwidth = structuredClone(tree);
	bandwidth.children.admin.children.network.children.bandwidth = {
		title: 'Bandwidth', order: 50, satisfied: true,
		action: { type: 'view', path: 'network/bandwidth' }
	};

	const bandwidthDomains = buildDomains(bandwidth);
	const monitor = bandwidthDomains.find(domain => domain.id === 'monitor');
	const entry = monitor && monitor.items.find(item => item.path === 'admin/network/bandwidth');

	assert.ok(entry, 'the bandwidth route belongs to the Monitoring domain');
	assert.equal(entry.domain, 'monitor');
	assert.ok(!bandwidthDomains.some(domain =>
		domain.id !== 'monitor' && domain.items.some(item => item.path === 'admin/network/bandwidth')));
});

test('classifies firewall leaves and the Vantage firewall overview as Security', () => {
	for (const path of [
		'admin/network/firewall/zones', 'admin/network/firewall/forwards', 'admin/network/firewall/rules',
		'admin/network/firewall/snats', 'admin/network/firewall/ipsets', 'admin/network/firewall/custom',
		'admin/network/firewall/overview'
	])
		assert.ok(item('security', path), `${path} should be in Security`);
	assert.equal(item('security', 'admin/network/firewall/overview').actionPath, 'vantage/firewall');
	assert.equal(item('security', 'admin/network/firewall/snats').actionPath, 'firewall/snats');
	assert.equal(item('security', 'admin/network/firewall/ipsets').actionPath, 'firewall/ipsets');
	assert.equal(item('security', 'admin/network/firewall/custom').actionPath, 'firewall/custom');
	/* The "Firewall" menu node is an alias to the zones leaf and is collapsed. */
	assert.equal(item('security', 'admin/network/firewall'), undefined);
});

test('classifies DHCP Pro under Network and collapses the alias into its target', () => {
	assert.ok(item('network', 'admin/services/dhcp/ranges'));
	assert.equal(item('network', 'admin/services/dhcp/ranges').title, 'DHCP Ranges');
	assert.equal(item('network', 'admin/services/dhcp'), undefined);
});

test('routes Honk to Services and does not surface the Vantage dashboard', () => {
	assert.ok(item('services', 'admin/services/honk'));
	assert.equal(item('services', 'admin/services/honk').actionPath, 'honk/main');
	assert.equal(item('extensions', 'admin/dashboard'), undefined);
});

test('keeps template actions as full-page entries', () => {
	const status = item('monitor', 'admin/status/overview');
	assert.equal(status.actionType, 'template');
	assert.equal(status.actionPath, 'admin_status/index');
	assert.equal(status.spaEligible, false);
});

test('marks the theme dashboard and clients pages as SPA eligible', () => {
	assert.equal(item('bbr', 'admin/bbr/dashboard').spaEligible, true);
	assert.equal(item('bbr', 'admin/bbr/clients').spaEligible, true);
	assert.equal(item('bbr', 'admin/bbr/dashboard').actionPath, 'bbr/dashboard');
	assert.equal(item('bbr', 'admin/bbr/clients').actionPath, 'bbr/clients');
	assert.equal(item('extensions', 'admin/thirdparty/widgets').spaEligible, false);
	assert.equal(item('network', 'admin/network/network').spaEligible, false);
});

test('excludes unsatisfied nodes and their subtree', () => {
	assert.equal(item('monitor', 'admin/status/dashboard'), undefined);
	assert.equal(item('network', 'admin/network/wireless'), undefined);
	assert.equal(item('monitor', 'admin/status/realtime/wireless'), undefined);
	assert.equal(item('monitor', 'admin/status/channel_analysis'), undefined);

	const blocked = structuredClone(tree);
	blocked.children.admin.children.blocked = { title: 'Blocked', satisfied: false, action: { type: 'firstchild' }, children: { leak: { title: 'Leak', satisfied: true, action: { type: 'view', path: 'leak' } } } };
	const blockedPaths = buildDomains(blocked).flatMap(domain => domain.items.map(entry => entry.path));
	assert.equal(blockedPaths.some(path => path.includes('blocked')), false);
});

test('omits an unsatisfied DHCP Pro alias together with its subtree', () => {
	const variant = structuredClone(tree);
	variant.children.admin.children.services.children.dhcp.satisfied = false;
	const variantPaths = buildDomains(variant).flatMap(domain => domain.items.map(entry => entry.path));
	assert.equal(variantPaths.includes('admin/services/dhcp'), false);
	assert.equal(variantPaths.includes('admin/services/dhcp/ranges'), false);
	assert.ok(variantPaths.includes('admin/services/honk'));
});

test('hides domains without reachable entries', () => {
	assert.equal(byId.wireless, undefined);
	assert.equal(byId.vpn, undefined);
	assert.ok(domains.every(domain => domain.items.length > 0));
});

test('sends unknown reachable pages to Extensions', () => {
	assert.ok(item('extensions', 'admin/thirdparty/widgets'));
	assert.equal(item('extensions', 'admin/thirdparty/widgets').actionType, 'view');
	assert.equal(allItems.some(entry => entry.path === 'admin/network/switch' && entry.domain === 'extensions'), false);
	assert.equal(allItems.some(entry => entry.path === 'admin/network/switch-vlan' && entry.domain === 'extensions'), false);
});

test('excludes dispatcher-ineligible and non-navigable entries such as logout', () => {
	assert.equal(allItems.some(entry => entry.path === 'admin/logout'), false);
	assert.equal(allItems.some(entry => entry.path === 'admin/network/remote_addr'), false);
	assert.equal(allItems.some(entry => entry.path === 'admin/uci/revert'), false);
	assert.equal(allItems.some(entry => entry.path === 'admin/menu'), false);

	const ineligible = structuredClone(tree);
	ineligible.children.admin.children.system.children.hidden = { title: 'Hidden helper', order: 99, satisfied: true, firstchild_ineligible: true, action: { type: 'view', path: 'system/hidden' } };
	ineligible.children.admin.children.system.children.callable = { title: 'Callable', order: 98, satisfied: true, action: { type: 'call', module: 'x', function: 'y' } };
	const ineligiblePaths = buildDomains(ineligible).flatMap(domain => domain.items.map(entry => entry.path));
	assert.equal(ineligiblePaths.includes('admin/system/hidden'), false);
	assert.equal(ineligiblePaths.includes('admin/system/callable'), false);
});

test('emits an alias whose target is absent, pointing at the target path', () => {
	const alias = item('extensions', 'admin/vantage/unavailable');
	assert.ok(alias);
	assert.equal(alias.title, 'Missing target alias');
	assert.equal(alias.url, 'admin/vantage/unavailable');
	assert.equal(alias.actionType, 'alias');
	assert.equal(alias.actionPath, 'admin/vantage/unavailable');
	assert.equal(alias.spaEligible, false);
});

test('omits an alias whose target exists but is unsatisfied', () => {
	assert.equal(allItems.some(entry => entry.path === 'admin/status/dashboard'), false);
	assert.equal(allItems.some(entry => entry.path === 'admin/network/wireless'), false);
	assert.equal(allItems.some(entry => entry.title === 'Status Dashboard Link'), false);
	assert.equal(allItems.some(entry => entry.title === 'Wireless Link'), false);

	/* admin/vantage/status-link targets the existing but unsatisfied
	 * admin/status/dashboard: no item is emitted for it. */
	const vantageAlias = structuredClone(tree);
	assert.equal(vantageAlias.children.admin.children.vantage.children['status-link'].action.path, 'admin/status/dashboard');
	assert.equal(buildDomains(vantageAlias).flatMap(domain => domain.items)
		.some(entry => entry.title === 'Status Dashboard Link'), false);
});

test('derives the group title of an emitted redirect from its target ancestors', () => {
	/* The alias lives under admin/vantage but resolves to a container inside
	 * admin/status, so the group title must come from the target. */
	const relocated = structuredClone(tree);
	relocated.children.admin.children.status.children.group = {
		title: 'Status Group',
		order: 90,
		satisfied: true,
		action: { type: 'firstchild' },
		children: {
			inner: { title: 'Inner', order: 1, satisfied: true, action: { type: 'view', path: 'status/inner' } }
		}
	};
	relocated.children.admin.children.vantage.children['group-link'] = {
		title: 'Status Group Link',
		order: 4,
		satisfied: true,
		action: { type: 'alias', path: 'admin/status/group' }
	};

	const domains = buildDomains(relocated);
	const placeholder = domains.flatMap(domain => domain.items)
		.find(entry => entry.path === 'admin/status/group' && entry.title === 'Status Group Link');

	assert.ok(placeholder);
	assert.equal(placeholder.groupTitle, 'Status');
	assert.notEqual(placeholder.groupTitle, 'Vantage');
});

test('falls back to the alias ancestors when the redirect target is absent', () => {
	/* The target path is not in the tree, so the alias's own titled
	 * container (admin/status) supplies the group title. */
	const dangling = structuredClone(tree);
	dangling.children.admin.children.status.children['dangling-link'] = {
		title: 'Dangling link',
		order: 5,
		satisfied: true,
		action: { type: 'alias', path: 'admin/missing/page' }
	};

	const domains = buildDomains(dangling);
	const placeholder = domains.flatMap(domain => domain.items)
		.find(entry => entry.path === 'admin/missing/page' && entry.title === 'Dangling link');

	assert.ok(placeholder);
	assert.equal(placeholder.groupTitle, 'Status');
});

test('resolves aliases and rewrites to reachable leaves without duplicate paths', () => {
	const aliased = structuredClone(tree);
	aliased.children.admin.children.network.children.duplicate = { title: 'Duplicate link', order: 1, satisfied: true, action: { type: 'rewrite', path: 'admin/network/network' } };
	const aliasedPaths = buildDomains(aliased).flatMap(domain => domain.items.map(entry => entry.path));
	assert.equal(aliasedPaths.filter(path => path === 'admin/network/network').length, 1);
	assert.equal(aliasedPaths.filter(path => path === 'admin/network/firewall/overview').length, 1);
	assert.equal(aliasedPaths.includes('admin/network/firewall/overview-link'), false);
	assert.equal(aliasedPaths.includes('admin/network/duplicate'), false);
});

test('follows alias chains before deciding to collapse them', () => {
	const chained = structuredClone(tree);
	chained.children.admin.children.system.children.chain = { title: 'Chained alias', order: 1, satisfied: true, action: { type: 'alias', 'path': 'admin/system/second' } };
	chained.children.admin.children.system.children.second = { title: 'Second alias', order: 2, satisfied: true, action: { type: 'alias', 'path': 'admin/system/system' } };
	const chainedPaths = buildDomains(chained).flatMap(domain => domain.items.map(entry => entry.path));
	assert.equal(chainedPaths.includes('admin/system/chain'), false);
	assert.equal(chainedPaths.includes('admin/system/second'), false);
	assert.equal(chainedPaths.filter(path => path === 'admin/system/system').length, 1);
});

test('keeps the real leaf when an alias would collide with its path', () => {
	const colliding = structuredClone(tree);
	const aliasNode = { title: 'Colliding alias', order: 1, satisfied: true, action: { type: 'alias', 'path': 'admin/system/system' } };
	colliding.children.admin.children = { first: aliasNode, ...colliding.children.admin.children };
	const collidingPaths = buildDomains(colliding).flatMap(domain => domain.items.map(entry => entry.path));
	assert.equal(collidingPaths.filter(path => path === 'admin/system/system').length, 1);
	assert.equal(collidingPaths.includes('admin/first'), false);
	const real = buildDomains(colliding).find(domain => domain.id === 'system').items.find(entry => entry.path === 'admin/system/system');
	assert.equal(real.title, 'System');
});

test('emits a single item when several aliases point at the same absent target', () => {
	const shared = structuredClone(tree);
	shared.children.admin.children.vantage.children['second-missing'] = { title: 'Second missing alias', order: 2, satisfied: true, action: { type: 'alias', 'path': 'admin/vantage/unavailable' } };
	const sharedPaths = buildDomains(shared).flatMap(domain => domain.items.map(entry => entry.path));
	assert.equal(sharedPaths.filter(path => path === 'admin/vantage/unavailable').length, 1);
});

test('keeps an alias when its reachable target is only a container', () => {
	const container = structuredClone(tree);
	container.children.admin.children.system.children.group = { title: 'System Group', order: 7, satisfied: true, action: { type: 'firstchild' }, children: {
		inner: { title: 'Inner', order: 1, satisfied: true, action: { type: 'view', path: 'system/inner' } }
	} };
	container.children.admin.children.vantage.children['group-link'] = { title: 'System Group Link', order: 4, satisfied: true, action: { type: 'alias', 'path': 'admin/system/group' } };
	const containerPaths = buildDomains(container).flatMap(domain => domain.items.map(entry => entry.path));
	assert.equal(containerPaths.filter(path => path === 'admin/system/group').length, 1);
	assert.ok(containerPaths.includes('admin/system/group/inner'));
	assert.equal(new Set(containerPaths).size, containerPaths.length);
});

test('never emits two items with the same path', () => {
	assert.equal(new Set(allItems.map(entry => entry.path)).size, allItems.length);
});

test('sorts deterministically by order, then title, then path', () => {
	const monitor = byId.monitor.items.map(entry => entry.path);
	assert.deepEqual(monitor, [
		'admin/status/realtime/load',
		'admin/status/overview',
		'admin/status/logs/syslog',
		'admin/status/realtime/bandwidth',
		'admin/status/logs/dmesg',
		'admin/status/routes',
		'admin/status/routesj',
		'admin/status/iptables',
		'admin/status/nftables',
		'admin/status/realtime/connections',
		'admin/status/processes'
	]);
	assert.deepEqual(buildDomains(tree), domains);
});

test('breaks order ties by title and then by path', () => {
	const ties = structuredClone(tree);
	ties.children.admin.children.system.children.tie = { title: 'Same Title', order: 500, satisfied: true, action: { type: 'view', path: 'system/tie' }, children: {
		b: { title: 'Same Title', order: 500, satisfied: true, action: { type: 'view', path: 'system/tie-b' } },
		a: { title: 'Same Title', order: 500, satisfied: true, action: { type: 'view', path: 'system/tie-a' } },
		c: { title: 'Another Title', order: 500, satisfied: true, action: { type: 'view', path: 'system/tie-c' } }
	} };
	const systemPaths = buildDomains(ties).find(domain => domain.id === 'system').items.map(entry => entry.path);
	assert.deepEqual(systemPaths.slice(-4), [
		'admin/system/tie/c',
		'admin/system/tie',
		'admin/system/tie/a',
		'admin/system/tie/b'
	]);
});

test('never surfaces the competing top-level dashboard in any domain', () => {
	assert.equal(allItems.some(entry => entry.path === 'admin/dashboard'), false);
	assert.equal(item('extensions', 'admin/dashboard'), undefined);
	assert.equal(domains.flatMap(domain => domain.items)
		.some(entry => entry.url === 'admin/dashboard'), false);

	/* An alias pointing at the excluded path must not smuggle it back in. */
	const aliased = structuredClone(tree);
	aliased.children.admin.children.vantage.children['dashboard-link'] = {
		title: 'Dashboard link', order: 5, satisfied: true,
		action: { type: 'alias', path: 'admin/dashboard' }
	};

	const aliasedPaths = buildDomains(aliased).flatMap(domain => domain.items.map(entry => entry.path));
	assert.equal(aliasedPaths.includes('admin/dashboard'), false);
});

test('keeps the theme bbr pages after the dashboard exclusion', () => {
	const dashboard = item('bbr', 'admin/bbr/dashboard');
	const clients = item('bbr', 'admin/bbr/clients');

	assert.ok(dashboard);
	assert.deepEqual(dashboard, {
		path: 'admin/bbr/dashboard',
		title: 'Dashboard',
		actionType: 'view',
		actionPath: 'bbr/dashboard',
		url: 'admin/bbr/dashboard',
		domain: 'bbr',
		group: 'bbr',
		groupTitle: 'BBR',
		spaEligible: true
	});

	assert.ok(clients);
	assert.equal(clients.actionPath, 'bbr/clients');
	assert.equal(clients.url, 'admin/bbr/clients');
});

test('drops the Extensions domain when the excluded entry was its only member', () => {
	const onlyDashboard = {
		action: { type: 'firstchild' },
		children: {
			admin: {
				title: 'Administration',
				order: 10,
				satisfied: true,
				action: { type: 'firstchild' },
				children: {
					dashboard: {
						title: 'Dashboard',
						order: 1,
						satisfied: true,
						action: { type: 'view', path: 'vantage/overview' }
					}
				}
			}
		}
	};

	const only = buildDomains(onlyDashboard);
	assert.equal(only.some(domain => domain.id === 'extensions'), false);
	assert.deepEqual(only, []);
});

test('keeps the Extensions domain when other members remain', () => {
	const extensions = domains.find(domain => domain.id === 'extensions');

	assert.ok(extensions);
	assert.ok(extensions.items.length > 0);
	assert.equal(extensions.items.some(entry => entry.path === 'admin/thirdparty/widgets'), true);
	assert.equal(extensions.items.some(entry => entry.path === 'admin/vantage/unavailable'), true);
});

test('does not affect the other entries of the same domain as the excluded path', () => {
	const extensions = domains.find(domain => domain.id === 'extensions');
	const widgets = extensions.items.find(entry => entry.path === 'admin/thirdparty/widgets');

	assert.deepEqual(widgets, {
		path: 'admin/thirdparty/widgets',
		title: 'Third Party Widgets',
		actionType: 'view',
		actionPath: 'third-party/widgets',
		url: 'admin/thirdparty/widgets',
		domain: 'extensions',
		group: 'thirdparty',
		groupTitle: 'Third Party',
		spaEligible: false
	});
});
