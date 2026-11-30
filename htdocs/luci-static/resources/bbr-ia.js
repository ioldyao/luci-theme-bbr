'require baseclass';

/*
 * LuCI provides a global translation helper (cbi.js). The module aliases it
 * so the literal msgids below stay visible to the translation scanner and so
 * the module also works without browser globals (node test suite).
 */
const _ = (typeof window !== 'undefined' && typeof window._ === 'function')
	? window._
	: (text) => text;

/*
 * The theme owned domain labels. Every domain id maps to exactly one label
 * here; the shell renders domain.title directly, so a new domain only needs
 * an entry in this table.
 */
const DOMAIN_TITLES = {
	bbr: _('BBR'),
	/* TRANSLATOR: label of the network domain tab */
	network: _('Network'),
	/* TRANSLATOR: label of the wireless domain tab */
	wireless: _('Wireless'),
	/* TRANSLATOR: label of the security domain tab */
	security: _('Security'),
	/* TRANSLATOR: label of the VPN domain tab */
	vpn: _('VPN'),
	/* TRANSLATOR: label of the services domain tab */
	services: _('Services'),
	/* TRANSLATOR: label of the monitoring domain tab */
	monitor: _('Monitoring'),
	/* TRANSLATOR: label of the system domain tab */
	system: _('System'),
	/* TRANSLATOR: label of the domain collecting third party entries */
	extensions: _('Extensions')
};

/* The theme owns the dashboard role; Vantage's top-level dashboard redirects
 * to LuCI's overview, so leave it URL-reachable but out of the theme IA. */
const EXCLUDED_PATHS = [ 'admin/dashboard' ];

const CLASSIFICATION_RULES = [
	{ domain: 'bbr', prefixes: [ 'admin/bbr' ] },
	{ domain: 'network', prefixes: [
		'admin/network/network', 'admin/network/dhcp', 'admin/network/dns',
		'admin/network/routes', 'admin/network/diagnostics',
		'admin/network/switch', 'admin/network/switch-vlan',
		'admin/services/dhcp', 'admin/services/dnsmasq', 'admin/services/odhcpd'
	] },
	{ domain: 'wireless', prefixes: [ 'admin/network/wireless', 'admin/wireless' ] },
	{ domain: 'security', prefixes: [
		'admin/network/firewall', 'admin/network/firewall4', 'admin/network/fwrules',
		'admin/services/firewall'
	] },
	{ domain: 'vpn', prefixes: [ 'admin/vpn' ] },
	{ domain: 'services', prefixes: [ 'admin/services' ] },
	{ domain: 'monitor', prefixes: [ 'admin/status', 'admin/statistics', 'admin/network/bandwidth' ] },
	{ domain: 'system', prefixes: [ 'admin/system', 'admin/uci' ] }
];

const NAVIGABLE_ACTION_TYPES = [ 'view', 'template', 'cbi', 'form' ];

/* Translation of the firewall section title, kept as a msgid for the scanner. */
const FIREWALL_TITLE = _('Firewall');

const MATCHES = [];

CLASSIFICATION_RULES.forEach((rule) => {
	rule.prefixes.forEach((prefix) => MATCHES.push({ domain: rule.domain, prefix }));
});

MATCHES.sort((a, b) => b.prefix.length - a.prefix.length || a.prefix.localeCompare(b.prefix));

function nodeAction(node) {
	return node && typeof node.action === 'object' && node.action !== null ? node.action : {};
}

function isRedirect(action) {
	return action.type === 'alias' || action.type === 'rewrite';
}

function isNavigableAction(action) {
	return NAVIGABLE_ACTION_TYPES.indexOf(action.type) !== -1 &&
		typeof action.path === 'string' && action.path.length > 0;
}

function childPath(path, key) {
	return path ? `${path}/${key}` : key;
}

function orderOf(node) {
	return node && typeof node.order === 'number' ? node.order : 1000;
}

/*
 * The route a branch opens: its first child, in menu order, that leads to a
 * real page. LuCI resolves a "firstchild" action the same way, so the theme
 * link lands where the stock menu would.
 */
function firstNavigableDescendant(node, path, nodes) {
	const kids = children(node);

	if (!kids)
		return null;

	const keys = Object.keys(kids).sort((a, b) =>
		orderOf(kids[a]) - orderOf(kids[b]) || a.localeCompare(b));

	for (const key of keys) {
		const child = kids[key];

		if (!child || child.satisfied === false || typeof child.title !== 'string')
			continue;

		const childPathValue = childPath(path, key);
		const action = nodeAction(child);

		if (isRedirect(action)) {
			const target = resolveRedirect(nodes, action);

			if (target.state === 'present' && !isExcluded(target.path))
				return target.path;

			if (target.state === 'absent' && typeof target.path === 'string' && target.path.length)
				return target.path;

			continue;
		}

		if (isNavigableAction(action))
			return childPathValue;

		const deeper = firstNavigableDescendant(child, childPathValue, nodes);

		if (deeper)
			return deeper;
	}

	return null;
}

function children(node) {
	return node && typeof node.children === 'object' && node.children !== null ? node.children : null;
}

/* Every node by route path, regardless of satisfied/title state, so a redirect
 * target can be distinguished from a genuinely absent path. */
function collectNodes(tree) {
	const nodes = new Map();

	function walk(node, path) {
		if (!node || typeof node !== 'object')
			return;

		if (path && !nodes.has(path))
			nodes.set(path, node);

		const kids = children(node);
		if (kids)
			Object.keys(kids).forEach((key) => walk(kids[key], childPath(path, key)));
	}

	walk(tree, '');
	return nodes;
}

/* A leaf is a nav item candidate: titled, eligible, and backed by an action
 * carrying a non-empty route path. It must also be reachable itself. */
function isLeaf(node) {
	return typeof node.title === 'string' &&
		node.firstchild_ineligible !== true &&
		isNavigableAction(nodeAction(node));
}

/* Paths of nodes the LuCI menu itself would surface (titled, satisfied
 * ancestors). Untitled branches are hidden, matching ui.menu.getChildren(). */
function collectReachable(tree) {
	const reachable = new Set();

	function walk(node, path, isRoot) {
		if (!node || typeof node !== 'object' || node.satisfied === false)
			return;

		/* LuCI's own menu renderer hides untitled branches entirely. */
		if (!isRoot && typeof node.title !== 'string')
			return;

		if (path)
			reachable.add(path);

		const kids = children(node);
		if (kids)
			Object.keys(kids).forEach((key) => walk(kids[key], childPath(path, key), false));
	}

	walk(tree, '', true);
	return reachable;
}

function resolveRedirect(nodes, action) {
	let target = action.path;
	const seen = new Set();

	for (let i = 0; i < 8; i++) {
		if (typeof target !== 'string' || target.length === 0)
			return { state: 'absent', path: target };

		if (seen.has(target))
			return { state: 'absent', path: target };

		seen.add(target);

		const targetNode = nodes.get(target);
		if (!targetNode)
			return { state: 'absent', path: target };

		const targetAction = nodeAction(targetNode);
		if (!isRedirect(targetAction) || typeof targetAction.path !== 'string')
			return { state: 'present', path: target, node: targetNode };

		target = targetAction.path;
	}

	return { state: 'absent', path: target };
}

function classify(path) {
	for (let i = 0; i < MATCHES.length; i++)
		if (path === MATCHES[i].prefix || path.startsWith(`${MATCHES[i].prefix}/`))
			return MATCHES[i].domain;

	return 'extensions';
}

/* Excluded routes stay reachable, but never become theme navigation entries.
 * Redirects pointing at them are filtered by their resolved target path. */
function isExcluded(path) {
	return EXCLUDED_PATHS.indexOf(path) !== -1;
}

/*
 * Group containers are the titled sections of the menu tree below the
 * administration root; their raw title is used as the group title.
 */
function isGroupContainer(node, path) {
	return path.split('/').length >= 2 &&
		typeof node.title === 'string' &&
		nodeAction(node).type === 'firstchild';
}

/* Fallback for items without any titled container ancestor. */
function fallbackGroupTitle(path) {
	const parts = path.split('/');
	const segment = parts[0] === 'admin' ? (parts[1] || '') : (parts[0] || '');

	return segment ? segment.charAt(0).toUpperCase() + segment.slice(1) : '';
}

/*
 * Ancestor containers of an arbitrary path, derived from the collected node
 * map rather than from the current traversal position. Used to resolve the
 * group of a redirect target, which may live in another section.
 */
function containersOfPath(path, nodes) {
	const parts = path.split('/');
	const containers = [];

	for (let i = 1; i < parts.length; i++) {
		const ancestorPath = parts.slice(0, i).join('/');
		const ancestor = nodes.get(ancestorPath);

		if (ancestor && isGroupContainer(ancestor, ancestorPath))
			containers.push({ path: ancestorPath, title: ancestor.title });
	}

	return containers;
}

/*
 * Raw translatable title of the group an item belongs to. The firewall
 * section carries its own title, other items inherit the title of their
 * nearest titled container ancestor.
 */
function groupTitleOf(path, containers) {
	if (path === 'admin/network/firewall' || path.startsWith('admin/network/firewall/'))
		return FIREWALL_TITLE;

	if (containers.length)
		return containers[containers.length - 1].title;

	return fallbackGroupTitle(path);
}

function buildDomains(tree) {
	const nodes = collectNodes(tree);
	const reachable = collectReachable(tree);
	const leafRecords = [];
	const placeholderRecords = [];
	const containerRecords = [];

	function walk(node, path, isRoot, containers, depth) {
		if (!node || typeof node !== 'object' || node.satisfied === false)
			return;

		if (!isRoot && typeof node.title !== 'string')
			return;

		const currentContainers = containers;
		const action = nodeAction(node);
		const eligible = typeof node.title === 'string' && node.firstchild_ineligible !== true;

		if (eligible) {
			if (isRedirect(action) && typeof action.path === 'string' && action.path.length > 0) {
				const target = resolveRedirect(nodes, action);
				const emit = target.path.length > 0 && !isExcluded(target.path) &&
					(/* Target path is not in the tree at all: keep the alias link. */
					target.state === 'absent' ||
					/* Target exists and is a titled, reachable container, but not a
					 * surfaceable leaf; retain the alias entry for it. */
					(target.state === 'present' && reachable.has(target.path) &&
						nodeAction(target.node).type === 'firstchild'));

				if (emit) {
					const parts = target.path.split('/');

					/* A resolved target carries its own group; only an absent
					 * target falls back to the alias's own ancestor containers. */
					const targetContainers = target.state === 'present'
						? containersOfPath(target.path, nodes)
						: currentContainers;

					placeholderRecords.push({
						path: target.path,
						title: node.title,
						actionType: action.type,
						actionPath: target.path,
						url: target.path,
						domain: classify(target.path),
						group: parts[0] === 'admin' ? (parts[1] || '') : (parts[0] || ''),
						groupTitle: groupTitleOf(target.path, targetContainers),
						spaEligible: false,
						order: typeof node.order === 'number' ? node.order : 1000
					});
				}
			}
			else if (isLeaf(node) && reachable.has(path) && !isExcluded(path)) {
				const parts = path.split('/');
				leafRecords.push({
					path: path,
					title: node.title,
					actionType: action.type,
					actionPath: action.path,
					url: path,
					domain: classify(path),
					group: parts[0] === 'admin' ? (parts[1] || '') : (parts[0] || ''),
					groupTitle: groupTitleOf(path, currentContainers),
					spaEligible: action.type === 'view' && action.path.startsWith('bbr/'),
					order: typeof node.order === 'number' ? node.order : 1000
				});
			}
		}

		/*
		 * Below an app (admin/<section>/<app>) the children are the app's own
		 * tabs, not navigation entries: LuCI renders them inside the page.
		 * The branch keeps one entry that opens its first page, and the tab
		 * bar in the shell takes over from there.
		 */
		const kids = children(node);

		if (depth === 3 && kids && eligible && !isLeaf(node)) {
			let target = null;

			if (isRedirect(action)) {
				const resolved = resolveRedirect(nodes, action);

				if (resolved.state === 'present' && !isExcluded(resolved.path))
					target = resolved.path;
				else if (resolved.state === 'absent' && typeof resolved.path === 'string' && resolved.path.length)
					target = resolved.path;
			}
			else {
				target = firstNavigableDescendant(node, path, nodes);
			}

			if (target) {
				const parts = path.split('/');

				containerRecords.push({
					path: path,
					title: node.title,
					actionType: action.type,
					actionPath: typeof action.path === 'string' && action.path.length ? action.path : target,
					url: target,
					domain: classify(path),
					group: parts[0] === 'admin' ? (parts[1] || '') : (parts[0] || ''),
					groupTitle: groupTitleOf(path, currentContainers),
					spaEligible: false,
					order: orderOf(node)
				});
			}
		}

		if (kids && depth < 3) {
			const childContainers = isGroupContainer(node, path)
				? containers.concat([ { path: path, title: node.title } ])
				: containers;

			Object.keys(kids).forEach((key) => walk(kids[key], childPath(path, key), false, childContainers, depth + 1));
		}
	}

	walk(tree, '', true, [], 0);

	/* Real reachable leaves win over branch entries, which win over redirect
	 * placeholders; an entry that leads where another already leads (an alias
	 * to the same page) is dropped. */
	const seenPaths = new Set();
	const seenTargets = new Set();
	const seen = new Map();

	[ leafRecords, containerRecords, placeholderRecords ].forEach((records) => {
		records.forEach((entry) => {
			if (seenPaths.has(entry.path) || seenTargets.has(entry.url))
				return;

			seenPaths.add(entry.path);
			seenTargets.add(entry.url);
			seen.set(entry.path, entry);
		});
	});

	const grouped = new Map();
	seen.forEach((entry) => {
		if (!grouped.has(entry.domain))
			grouped.set(entry.domain, []);
		grouped.get(entry.domain).push(entry);
	});

	const domains = [];

	Object.keys(DOMAIN_TITLES).forEach((id) => {
		const items = grouped.get(id);
		if (!items || items.length === 0)
			return;

		items.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title) || a.path.localeCompare(b.path));

		domains.push({
			id: id,
			title: DOMAIN_TITLES[id],
			items: items.map((entry) => ({
				path: entry.path,
				title: entry.title,
				actionType: entry.actionType,
				actionPath: entry.actionPath,
				url: entry.url,
				domain: entry.domain,
				group: entry.group,
				groupTitle: entry.groupTitle,
				spaEligible: entry.spaEligible
			}))
		});
	});

	return domains;
}

const iaApi = { buildDomains: buildDomains };

if (typeof baseclass !== 'undefined')
	return baseclass.extend(iaApi);

return iaApi;
