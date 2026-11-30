'require ui';
'require baseclass';
'require bbr-lifecycle as lifecycle';

/*
 * Navigation shell for the bbr theme.
 *
 * The module is split into a pure model (renderShellModel) and a DOM renderer
 * (startShell). The model never touches the DOM, so it can be exercised by
 * the node test suite; the renderer only consumes the model.
 */

const FALLBACK_DOMAIN_ID = 'extensions';

/*
 * LuCI reports a request that the browser cancelled as an Error("XHR request
 * aborted by browser"). That is not a failure of the theme: the page is
 * navigating away (for example a third-party view redirected while the theme
 * was still loading its own module). Only this exact condition is treated as
 * a cancellation; a timeout or a genuine error stays an error.
 */
function isAbortedRequestError(err) {
	return !!err && /aborted by browser/i.test(String(err.message == null ? '' : err.message));
}

let navigationHook = null;
let shellInstance = null;

/*
 * Key of the persisted colour scheme preference in the browser storage. The
 * theme's own header script uses the same key for the first paint.
 */
const DARK_MODE_KEY = 'bbr-theme-darkmode';

/*
 * The server's menu tree, loaded once by the shell. The landing probe reuses
 * that copy instead of asking the server a second time.
 */
let menuTreePromise = null;
let shellMenuTree = null;

/*
 * Key of the theme version that the cached menu tree was built with. LuCI
 * keeps the menu tree in the browser session storage for the whole session,
 * so a theme upgrade that changes the menu (a new page, a new section shape)
 * would keep serving the old tree until the browser session ends. Recording
 * the theme version next to it lets the shell flush the cache once per
 * version.
 */
const MENU_VERSION_KEY = 'bbr-theme-menu-version';

/*
 * LuCI provides a global translation helper (cbi.js). The module aliases it
 * so the literal msgids below stay visible to the translation scanner and so
 * the module also works without browser globals (node test suite).
 */
const _ = (typeof window !== 'undefined' && typeof window._ === 'function')
	? window._
	: (text) => text;

/*
 * The lifecycle module is a loader dependency in the browser and absent in
 * the node test harness, where the module is evaluated as a plain function
 * body. Every registration goes through this guard.
 */
function lifecycleModule() {
	return (typeof lifecycle !== 'undefined' && lifecycle) ? lifecycle : null;
}

/*
 * Count the pending UCI changes for the shell badge. Accepts both the raw
 * ubus shape ({ changes: { <config>: [ <record>, ... ] } }) and the shape
 * returned by LuCI's uci.changes() ({ <config>: [ <record>, ... ] }). A
 * non-object or empty change set means no pending changes.
 */
function countUciChanges(data) {
	let changes = data;

	if (changes && typeof changes === 'object' && changes.changes &&
		typeof changes.changes === 'object')
		changes = changes.changes;

	if (!changes || typeof changes !== 'object')
		return 0;

	return Object.keys(changes).reduce((sum, config) => {
		const records = changes[config];

		if (Array.isArray(records))
			return sum + records.length;

		if (records && typeof records === 'object')
			return sum + Object.keys(records).length;

		return sum;
	}, 0);
}

/* Strip leading and trailing slashes without touching the path body. */
function stripSlashes(value) {
	return String(value == null ? '' : value).replace(/^\/+|\/+$/g, '');
}

/* Derive a CGI scriptname prefix such as /cgi-bin/luci from a bare path. */
function detectScriptname(pathname) {
	const match = /^\/(cgi-bin\/[^/]+)(\/|$)/.exec(String(pathname || ''));

	return match ? match[1] : '';
}

/* Turn a browser location or a route string into a dispatcher route path. */
function normalizedPath(location) {
	let pathname;
	let scriptname;

	if (typeof location === 'string') {
		pathname = location;
		scriptname = detectScriptname(location);
	}
	else {
		pathname = location && (location.pathname != null ? location.pathname : location.path);
		scriptname = location && location.scriptname;
	}

	let path = stripSlashes(pathname);
	const prefix = stripSlashes(scriptname);

	if (prefix && (path === prefix || path.startsWith(`${prefix}/`)))
		path = path.slice(prefix.length);

	return stripSlashes(path);
}

/*
 * Normalize a request path into a dispatcher route using the router's rules:
 * the CGI scriptname is only stripped on an exact boundary, and empty, dot or
 * malformed segments invalidate the whole path. Returns null when the path is
 * not a safe route below the scriptname.
 */
function normalizeRequestPath(pathname, scriptname) {
	const prefix = stripSlashes(scriptname);
	let raw = String(pathname == null ? '' : pathname).split(/[?#]/, 1)[0];

	if (prefix) {
		const base = '/' + prefix;

		if (raw === base)
			raw = '';
		else if (raw.startsWith(base + '/'))
			raw = raw.slice(base.length);
		else
			return null;
	}

	/* A trailing slash is the same route; an empty segment in between is not. */
	raw = raw.replace(/\/+$/, '');

	if (!raw)
		return null;

	const parts = raw.split('/');

	if (parts[0] === '')
		parts.shift();

	if (!parts.length)
		return null;

	const segments = [];

	for (const segment of parts) {
		let value;

		try {
			value = decodeURIComponent(segment);
		}
		catch (e) {
			return null;
		}

		if (value === '' || value === '.' || value === '..' ||
			value.indexOf('/') !== -1 || value.indexOf('\\') !== -1)
			return null;

		segments.push(value);
	}

	return segments.join('/');
}

/*
 * True for the bare dispatcher root: "/cgi-bin/luci" or "/cgi-bin/luci/" when
 * a scriptname is configured. www/index.html meta-refreshes to that URL after
 * login, so it is a landing candidate next to the admin root. Without a
 * scriptname the browser root "/" is the dispatcher root.
 */
function isScriptnameRootPath(pathname, scriptname) {
	const prefix = stripSlashes(scriptname);
	const raw = String(pathname == null ? '' : pathname).split(/[?#]/, 1)[0];

	if (prefix) {
		const base = '/' + prefix;

		return raw === base || raw === base + '/';
	}

	return raw === '' || raw === '/';
}

/*
 * True only for the admin/landing roots: the bare dispatcher root, "admin" or
 * "admin/". A deeper page or a dot-segment path is never redirected, so a
 * bookmark to a specific page is never sent to the bbr.
 */
function isAdminRootPath(pathname, scriptname) {
	return normalizeRequestPath(pathname, scriptname) === 'admin' ||
		isScriptnameRootPath(pathname, scriptname);
}

/*
 * Look up a node of the server's menu tree by its route path, e.g.
 * "admin/bbr". The tree nests one child per path segment.
 */
function findMenuNode(tree, path) {
	let node = tree;

	for (const segment of String(path == null ? '' : path).split('/')) {
		if (!node || typeof node !== 'object' || !node.children ||
			typeof node.children !== 'object')
			return null;

		node = node.children[segment];
	}

	return node && typeof node === 'object' ? node : null;
}

/*
 * True only when every node on the path exists and is satisfied. The server
 * filters unsatisfied nodes out of the menu tree it serves, but a stale or
 * partial tree must never make the theme navigate into a denied branch: an
 * unsatisfied ancestor means the dispatcher would answer with its own error
 * page, even when the leaf itself still looks available.
 */
function menuPathSatisfied(tree, path) {
	let node = tree;

	for (const segment of String(path == null ? '' : path).split('/')) {
		if (!node || typeof node !== 'object' || !node.children ||
			typeof node.children !== 'object')
			return false;

		node = node.children[segment];

		if (!node || typeof node !== 'object' || node.satisfied === false)
			return false;
	}

	return true;
}

/*
 * True when the server actually offers the bbr action: every ancestor and
 * the admin/bbr node itself are satisfied, and the leaf points at the
 * theme's own dashboard view. An unsatisfied or missing node means the server
 * would answer the landing URL with its own error page, so the redirect must
 * not happen.
 */
function bbrActionAvailable(tree) {
	if (!menuPathSatisfied(tree, 'admin/bbr'))
		return false;

	const node = findMenuNode(tree, 'admin/bbr');

	if (!node || node.firstchild_ineligible === true)
		return false;

	const action = node.action;

	/* The section shape: the bbr holds the dashboard and the client
	 * pages, and the dashboard child carries the view. */
	if (action && typeof action === 'object' && action.type === 'firstchild') {
		if (!menuPathSatisfied(tree, 'admin/bbr/dashboard'))
			return false;

		const dashboard = findMenuNode(tree, 'admin/bbr/dashboard');

		return !!dashboard && dashboard.firstchild_ineligible !== true &&
			!!dashboard.action && dashboard.action.type === 'view' &&
			dashboard.action.path === 'bbr/dashboard';
	}

	/* The flat shape of an older menu: admin/bbr is the dashboard. */
	return !!action && typeof action === 'object' &&
		action.type === 'view' && action.path === 'bbr/dashboard';
}

/*
 * Route keys of a menu item, most specific first. The menu path is the
 * canonical key; aliases and rewrites additionally carry their target route.
 */
function routeKeys(item) {
	const keys = [];

	if (typeof item.path === 'string' && item.path.length)
		keys.push(item.path);

	if (typeof item.url === 'string' && item.url.length && item.url !== item.path)
		keys.push(item.url);

	if ((item.actionType === 'alias' || item.actionType === 'rewrite') &&
		typeof item.actionPath === 'string' && item.actionPath.length &&
		item.actionPath !== item.path && item.actionPath !== item.url)
		keys.push(item.actionPath);

	return keys;
}

/*
 * Resolve the active menu item for a route. Exact route matches win over
 * prefix matches; among prefix matches the longest route wins, so a child
 * page highlights its parent entry.
 */
function resolveActiveItem(items, path) {
	const exact = items.find(item => routeKeys(item).indexOf(path) !== -1);

	if (exact)
		return exact;

	let best = null;
	let bestLength = 0;

	for (const item of items) {
		for (const key of routeKeys(item)) {
			if (path.startsWith(`${key}/`) && key.length > bestLength) {
				best = item;
				bestLength = key.length;
			}
		}
	}

	return best;
}

/*
 * A group that holds exactly one page titled like the group would repeat
 * itself ("BBR" over "BBR"), so the heading is dropped.
 */
function groupHeadingHidden(group) {
	return group.items.length === 1 && group.items[0].title === group.group;
}

/* Group items by their translatable group title, falling back to the raw
 * group key, preserving the domain item order. */
function groupItems(items) {
	const groups = new Map();

	for (const item of items) {
		const group = item.groupTitle || item.group || '';

		if (!groups.has(group))
			groups.set(group, []);

		groups.get(group).push(item);
	}

	return Array.from(groups, ([ group, groupedItems ]) => ({ group, items: groupedItems }));
}

/* The active section first: a page's destination should not be below a long
 * list of unrelated sections in the sidebar. */
function activeGroupItems(items, activePath) {
	const groups = groupItems(items);
	const active = resolveActiveItem(items, activePath || '');

	if (!active)
		return groups;

	const title = active.groupTitle || active.group || '';
	const index = groups.findIndex(group => group.group === title);

	if (index > 0)
		groups.unshift(groups.splice(index, 1)[0]);

	return groups;
}

/*
 * Build the complete shell state for a menu and a location. Pure function:
 * it never touches the DOM and never reads globals.
 */
function renderShellModel(domains, location) {
	domains = Array.isArray(domains) ? domains : [];

	const path = normalizedPath(location || '');
	const allItems = [];

	for (const domain of domains) {
		for (const item of (domain.items || []))
			allItems.push(Object.assign({}, item, { domain: domain.id }));
	}

	const activeItem = resolveActiveItem(allItems, path);
	const activeDomain = activeItem
		? domains.find(domain => domain.id === activeItem.domain)
		: domains.find(domain => domain.id === FALLBACK_DOMAIN_ID);

	const activeGroup = activeItem ? (activeItem.group || null) : null;
	const activeGroupTitle = activeItem && typeof activeItem.groupTitle === 'string'
		? activeItem.groupTitle
		: '';
	/*
	 * Build the trail without repeating a crumb: the bbr's own page is
	 * titled after its domain, and a section titled after its domain would
	 * otherwise render as "BBR / BBR" or "System / System".
	 */
	const breadcrumbs = [];
	if (activeItem && activeDomain) {
		for (const part of [ activeDomain.title, activeGroupTitle, activeItem.title ]) {
			if (part == null || part === '')
				continue;

			if (!breadcrumbs.length || breadcrumbs[breadcrumbs.length - 1] !== part)
				breadcrumbs.push(part);
		}
	}
	else {
		breadcrumbs.push(activeDomain ? activeDomain.title : 'Extensions');
	}

	return {
		activeDomainId: activeDomain ? activeDomain.id : FALLBACK_DOMAIN_ID,
		activeItemPath: activeItem ? activeItem.path : null,
		activeGroup,
		breadcrumbs,
		tabs: domains.map(domain => ({
			id: domain.id,
			title: domain.title,
			itemCount: (domain.items || []).length,
			active: !!activeDomain && domain.id === activeDomain.id
		})),
		contextGroups: activeDomain ? groupItems(activeDomain.items || []) : [],
		searchIndex: allItems
	};
}

/* Register the router hook used for theme owned (SPA eligible) routes. */
function setNavigationHook(hook) {
	navigationHook = typeof hook === 'function' ? hook : null;
}

/*
 * Load the server's menu tree, flushing the browser session cache when the
 * theme version changed since it was stored. Without this a theme upgrade
 * that adds a page keeps showing the previous navigation for the rest of the
 * session.
 */
function loadMenuTree() {
	const version = (L && L.env && typeof L.env.resource_version === 'string')
		? L.env.resource_version
		: '';

	try {
		if (typeof window !== 'undefined' && window.sessionStorage) {
			if (window.sessionStorage.getItem(MENU_VERSION_KEY) !== version) {
				if (L.ui && L.ui.menu && typeof L.ui.menu.flushCache === 'function')
					L.ui.menu.flushCache();

				/* A singleton may already hold the old tree for this page. */
				if (L.ui && L.ui.menu)
					L.ui.menu.menu = null;

				window.sessionStorage.setItem(MENU_VERSION_KEY, version);
			}
		}
	}
	catch (error) {
		/* Storage disabled: LuCI keeps no session cache to invalidate. */
	}

	return L.ui.menu.load();
}

/*
 * Build the DOM. Every menu label is inserted as a text node; no menu title
 * is ever interpolated into an HTML string.
 */
function buildShell() {
	if (typeof document === 'undefined' || typeof L === 'undefined' || !L.ui || !L.ui.menu)
		return { refresh: function() {} };

	const domainsNav = document.getElementById('bbr-domains');
	const contextNav = document.getElementById('bbr-context');
	const main = document.getElementById('maincontent');

	if (!domainsNav || !contextNav)
		return { refresh: function() {} };

	const shell = document.getElementById('bbr-shell');
	const toggle = document.querySelector('.bbr-drawer-toggle');
	const actions = document.getElementById('indicators');
	const searchHost = document.querySelector('.bbr-search');
	const topbar = document.getElementById('bbr-topbar');
	const backdrop = document.createElement('button');
	backdrop.type = 'button';
	backdrop.className = 'bbr-drawer-backdrop';
	/* TRANSLATOR: accessible label of the backdrop that closes the menu drawer */
	backdrop.setAttribute('aria-label', _('Close menu'));
	backdrop.tabIndex = -1;
	if (shell)
		shell.appendChild(backdrop);

	let domains = [];
	let model = renderShellModel([], '');
	let searchInput = null;
	let searchResults = null;
	let searchActive = -1;
	let domainsMore = null;
	let domainsMenu = null;
	let domainsResizeTimer = null;
	let selectedDomainId = null;
	/*
	 * The domain tabs of the current render, in model order. The list is kept
	 * here instead of being queried from the DOM: the overflow popup is a
	 * sibling of the tab strip, so a query would only see the tabs that are
	 * currently visible and the overflowed ones would be lost.
	 */
	let domainTabLinks = [];

	/*
	 * Every shell-level timer and listener is registered against the
	 * permanent shell generation. It therefore survives theme-route
	 * navigations (the router only ends view generations) and is never
	 * cleared by a view teardown.
	 */
	const life = lifecycleModule();
	const shellGeneration = (life && typeof life.beginGeneration === 'function')
		? life.beginGeneration('shell')
		: null;

	function el(name, attrs, text) {
		const node = document.createElement(name);

		for (const key of Object.keys(attrs || {}))
			node.setAttribute(key, attrs[key]);

		if (text != null)
			node.textContent = text;

		return node;
	}

	function itemHref(item) {
		return L.url(item.url || item.path);
	}

	/*
	 * The theme owns its domain labels. bbr-ia supplies them, already
	 * translated through the browser's catalog; the shell renders domain.title
	 * directly so a new domain only needs an entry in bbr-ia's table.
	 */
	function domainTitle(id) {
		const domain = domains.find(entry => entry.id === id);

		return domain ? domain.title : id;
	}

	function domainById(id) {
		return domains.find(entry => entry.id === id) || null;
	}

	/* Keep aria-current on the selected tab; the current page's domain may be a
	 * different one while the user browses another domain's context list. */
	function markSelectedDomain() {
		for (const tab of domainTabLinks) {
			if (tab.getAttribute('data-bbr-domain') === selectedDomainId)
				tab.setAttribute('aria-current', 'true');
			else
				tab.removeAttribute('aria-current');
		}
	}

	/*
	 * Switch the context list to another domain. The main content, the URL and
	 * the history stay untouched: the domain tabs filter the left context list,
	 * they do not navigate. The selected tab remains where it is, so the focus
	 * of a keyboard user is not dropped.
	 */
	function selectDomain(id) {
		if (!domainById(id))
			return;

		selectedDomainId = id;
		markSelectedDomain();
		renderContext();

		/* The topbar search is still open: keep its filter on the new list. */
		if (searchInput && searchInput.value)
			filterContext(searchInput.value);

		/* A tab picked from the popup returns to the strip at its model
		 * position. The layout pass closes the popup first, so the focus moves
		 * to the overflow button before the tab is re-inserted; tabs that are
		 * already in the strip are never moved, so a strip click keeps the
		 * focus on its tab. */
		scheduleDomainsLayout();
	}

	/* --- Colour scheme ---------------------------------------------------- */

	/*
	 * The manual switch writes data-darkmode on the document root; the CSS
	 * gives that attribute precedence over the media query. The preference is
	 * remembered per browser, and a blocked storage only costs persistence,
	 * never the switch itself.
	 */
	function readDarkModePreference() {
		try {
			const value = window.localStorage.getItem(DARK_MODE_KEY);

			if (value === 'true' || value === 'false')
				return value === 'true';
		}
		catch (e) { /* storage may be blocked entirely */ }

		return null;
	}

	function writeDarkModePreference(dark) {
		try {
			window.localStorage.setItem(DARK_MODE_KEY, dark ? 'true' : 'false');
		}
		catch (e) { /* the choice simply does not survive this session */ }
	}

	function systemPrefersDark() {
		return typeof window.matchMedia === 'function' &&
			window.matchMedia('(prefers-color-scheme: dark)').matches;
	}

	function currentDarkMode() {
		const attribute = document.documentElement.getAttribute('data-darkmode');

		if (attribute === 'true' || attribute === 'false')
			return attribute === 'true';

		return systemPrefersDark();
	}

	function applyDarkMode(dark) {
		document.documentElement.setAttribute('data-darkmode', dark ? 'true' : 'false');
	}

	function darkModeButton() {
		return actions ? actions.querySelector('.bbr-darkmode') : null;
	}

	function syncDarkModeButton() {
		const button = darkModeButton();

		if (!button)
			return;

		const dark = currentDarkMode();

		button.setAttribute('aria-pressed', dark ? 'true' : 'false');
		button.textContent = dark ? '☾' : '☀';
	}

	/* The switch itself. aria-pressed carries the state for screen readers. */
	function ensureDarkModeToggle() {
		if (!actions || darkModeButton())
			return;

		const button = el('button', {
			type: 'button',
			class: 'bbr-darkmode',
			'aria-pressed': currentDarkMode() ? 'true' : 'false',
			/* TRANSLATOR: accessible label of the colour scheme switch */
			'aria-label': _('Dark mode')
		});

		button.textContent = currentDarkMode() ? '☾' : '☀';

		button.addEventListener('click', () => {
			const dark = !currentDarkMode();

			applyDarkMode(dark);
			writeDarkModePreference(dark);
			syncDarkModeButton();
		});

		actions.insertBefore(button, actions.firstChild);
	}

	/* Without an explicit choice the page keeps following the system. */
	function followSystemDarkMode() {
		if (typeof window.matchMedia !== 'function')
			return;

		const query = window.matchMedia('(prefers-color-scheme: dark)');
		const listener = event => {
			if (readDarkModePreference() != null)
				return;

			applyDarkMode(event.matches);
			syncDarkModeButton();
		};

		if (typeof query.addEventListener === 'function')
			query.addEventListener('change', listener);
		else if (typeof query.addListener === 'function')
			query.addListener(listener);
	}

	/* --- Topbar clock ----------------------------------------------------- */

	/*
	 * The clock shows the local time in the topbar and is refreshed once per
	 * minute. The timer belongs to the shell generation, so it survives
	 * theme-route navigation and is never cleared with a view generation.
	 */
	function formatClock(date) {
		try {
			return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
		}
		catch (e) {
			const hours = String(date.getHours()).padStart(2, '0');
			const minutes = String(date.getMinutes()).padStart(2, '0');

			return `${hours}:${minutes}`;
		}
	}

	function updateClock() {
		const clock = document.getElementById('bbr-clock');

		if (!clock)
			return;

		const now = new Date();

		clock.textContent = formatClock(now);

		if (typeof now.toISOString === 'function')
			clock.setAttribute('datetime', now.toISOString());
	}

	updateClock();

	if (life && typeof life.setIntervalIn === 'function')
		life.setIntervalIn(updateClock, 60000, shellGeneration);

	/* --- Pending changes badge ------------------------------------------- */

	/*
	 * The badge polls LuCI's own uci.changes() through the lifecycle timer.
	 * A hidden document pauses the poll; a denied or failing call hides the
	 * badge silently (one console.error at most) instead of showing a stale
	 * count.
	 */
	let changesModule = null;
	let changesErrorLogged = false;

	function changesVisible() {
		return typeof document === 'undefined' || !document.visibilityState ||
			document.visibilityState === 'visible';
	}

	function changesBadge() {
		return document.getElementById('bbr-changes');
	}

	function ensureChangesBadge() {
		if (!actions)
			return null;

		let badge = changesBadge();

		if (badge)
			return badge;

		badge = el('button', {
			id: 'bbr-changes',
			type: 'button',
			class: 'bbr-changes',
			hidden: 'hidden',
			/* TRANSLATOR: accessible label of the pending configuration changes badge */
			'aria-label': _('Pending changes')
		});

		badge.addEventListener('click', () => {
			if (typeof ui !== 'undefined' && ui && ui.changes &&
				typeof ui.changes.displayChanges === 'function') {
				try {
					ui.changes.displayChanges();
					return;
				}
				catch (e) { /* fall through to the bbr page */ }
			}

			location.assign(L.url('admin/bbr/dashboard'));
		});

		actions.insertBefore(badge, actions.firstChild);

		return badge;
	}

	function applyChangesCount(count) {
		const badge = ensureChangesBadge();

		if (!badge)
			return;

		if (!count || count < 1) {
			badge.hidden = true;
			badge.textContent = '';
			/* TRANSLATOR: accessible label of the pending configuration changes badge */
			badge.setAttribute('aria-label', _('Pending changes'));
			return;
		}

		badge.hidden = false;
		badge.textContent = String(count);
		badge.setAttribute('aria-label', `${_('Pending changes')}: ${count}`);
	}

	function pollChanges() {
		if (!changesModule || !changesVisible())
			return;

		Promise.resolve().then(() => changesModule.changes()).then(
			data => {
				changesErrorLogged = false;
				applyChangesCount(countUciChanges(data));
			},
			error => {
				if (!changesErrorLogged) {
					changesErrorLogged = true;
					console.error('bbr-shell: unable to read the pending changes', error);
				}

				/* A denied or failing call hides the badge silently. */
				applyChangesCount(0);
			});
	}

	function startChangesPolling(uciModule) {
		if (!uciModule || typeof uciModule.changes !== 'function')
			return;

		changesModule = uciModule;

		ensureChangesBadge();
		pollChanges();

		if (life && typeof life.setIntervalIn === 'function')
			life.setIntervalIn(pollChanges, 30000, shellGeneration);

		const refresh = () => {
			if (changesVisible())
				pollChanges();
		};

		if (life && typeof life.onDocument === 'function')
			life.onDocument('visibilitychange', refresh, undefined, shellGeneration);
		else if (typeof document !== 'undefined' && typeof document.addEventListener === 'function')
			document.addEventListener('visibilitychange', refresh);
	}

	/* --- User menu -------------------------------------------------------- */

	/*
	 * The user menu bundles the language/style page and the logout action
	 * behind an accessible toggle. Logout stays an ordinary full-page link, so
	 * the router never intercepts it. The dark mode control already lives in
	 * the topbar and is intentionally not duplicated here.
	 */
	let userMenu = null;

	function closeUserMenu(restoreFocus) {
		if (!userMenu)
			return;

		userMenu.panel.hidden = true;
		userMenu.toggle.setAttribute('aria-expanded', 'false');

		if (restoreFocus)
			userMenu.toggle.focus();
	}

	function openUserMenu() {
		if (!userMenu)
			return;

		userMenu.panel.hidden = false;
		userMenu.toggle.setAttribute('aria-expanded', 'true');

		const first = userMenu.panel.querySelector('a');

		if (first)
			first.focus();
	}

	function ensureUserMenu() {
		if (!actions || userMenu)
			return;

		const toggle = el('button', {
			type: 'button',
			class: 'bbr-user-toggle',
			'aria-haspopup': 'true',
			'aria-expanded': 'false',
			'aria-controls': 'bbr-user-menu',
			/* TRANSLATOR: accessible label of the user menu toggle */
			'aria-label': _('User menu')
		}, _('User menu'));

		const panel = el('div', {
			id: 'bbr-user-menu',
			class: 'bbr-user-panel',
			hidden: 'hidden'
		});

		/* TRANSLATOR: menu entry leading to the language and theme settings */
		panel.appendChild(el('a', {
			class: 'bbr-user-link',
			href: L.url('admin/system/system')
		}, _('Language and Style')));

		panel.appendChild(el('a', {
			class: 'bbr-logout',
			href: L.url('admin/logout')
		}, _('Log out')));

		const wrapper = el('div', { class: 'bbr-user' });

		wrapper.appendChild(toggle);
		wrapper.appendChild(panel);
		actions.appendChild(wrapper);

		userMenu = { wrapper, toggle, panel };

		toggle.addEventListener('click', () => {
			if (panel.hidden)
				openUserMenu();
			else
				closeUserMenu(true);
		});

		panel.addEventListener('keydown', ev => {
			if (ev.key === 'Escape') {
				ev.preventDefault();
				closeUserMenu(true);
			}
		});

		document.addEventListener('click', ev => {
			if (!panel.hidden && !wrapper.contains(ev.target))
				closeUserMenu(false);
		});
	}

	/* --- Domain tab overflow ---------------------------------------------- */

	/*
	 * Close the overflow popup. The popup may hold the keyboard focus (opening
	 * it focuses its first tab), so hiding it with the focus inside would leave
	 * the focus on an invisible control: hand it back to the overflow button,
	 * which always stays visible.
	 */
	function closeDomainsMenu(restoreFocus) {
		if (!domainsMenu || !domainsMore)
			return;

		const active = (typeof document !== 'undefined') ? document.activeElement : null;
		const focusInside = !!active &&
			(active === domainsMenu || domainsMenu.contains(active));

		domainsMenu.hidden = true;
		domainsMore.setAttribute('aria-expanded', 'false');

		if (restoreFocus || focusInside)
			domainsMore.focus();
	}

	function openDomainsMenu() {
		if (!domainsMenu || !domainsMore)
			return;

		/*
		 * Anchor the popup under the button that opened it. It lives in the
		 * topbar (the scrolling strip would clip it), so the left offset is
		 * measured against that parent and kept inside the window.
		 */
		if (typeof domainsMore.getBoundingClientRect === 'function' &&
			typeof window !== 'undefined' && typeof window.innerWidth === 'number') {
			const button = domainsMore.getBoundingClientRect();
			const parent = domainsMenu.offsetParent && typeof domainsMenu.offsetParent.getBoundingClientRect === 'function'
				? domainsMenu.offsetParent.getBoundingClientRect()
				: { left: 0 };

			const width = Math.min(320, window.innerWidth - 16);
			const left = Math.max(8, Math.min(button.left - parent.left, window.innerWidth - width - 8));

			domainsMenu.style.setProperty('--bbr-overflow-left', `${Math.round(left)}px`);
		}

		domainsMenu.hidden = false;
		domainsMore.setAttribute('aria-expanded', 'true');

		const first = domainsMenu.querySelector('button[data-bbr-domain]');

		if (first)
			first.focus();
	}

	/*
	 * The "⋯" button owns the tabs that do not fit into the strip. It is
	 * keyboard reachable, exposes its state through aria-expanded and closes
	 * on Escape with the focus returned to itself. The tabs that stay visible
	 * keep their own tab order.
	 */
	function ensureDomainsOverflow() {
		if (domainsMore)
			return;

		domainsMore = el('button', {
			type: 'button',
			class: 'bbr-domains-more',
			'aria-haspopup': 'true',
			'aria-expanded': 'false',
			'aria-controls': 'bbr-domains-overflow',
			/* TRANSLATOR: label of the button listing the domain tabs that do not fit */
			'aria-label': _('More domains'),
			hidden: 'hidden'
		}, '⋯');

		domainsMenu = el('div', {
			id: 'bbr-domains-overflow',
			class: 'bbr-domains-overflow',
			hidden: 'hidden'
		});

		domainsMore.addEventListener('click', () => {
			if (domainsMenu.hidden)
				openDomainsMenu();
			else
				closeDomainsMenu(true);
		});

		domainsMenu.addEventListener('keydown', ev => {
			if (ev.key === 'Escape') {
				ev.preventDefault();
				closeDomainsMenu(true);
			}
		});

		domainsMenu.addEventListener('click', ev => {
			if (ev.target.closest('[data-bbr-domain]'))
				closeDomainsMenu(false);
		});

		document.addEventListener('click', ev => {
			if (domainsMenu.hidden)
				return;

			if (!domainsMenu.contains(ev.target) && !domainsMore.contains(ev.target))
				closeDomainsMenu(false);
		});

		/* The popup is anchored to the topbar: the tab strip itself scrolls
		 * and would clip an absolutely positioned child. */
		if (topbar)
			topbar.appendChild(domainsMenu);
		else
			domainsNav.appendChild(domainsMenu);
	}

	/*
	 * Recompute which tabs fit. The model list is projected into the strip
	 * first, so a layout pass always starts from the complete tab set no matter
	 * where the previous pass left the tabs; then the overflow is moved into
	 * the menu and the active tab is kept in the strip so the current domain
	 * stays visible.
	 *
	 * Only tabs that are not in the strip are moved back: re-inserting a link
	 * that never left the strip would drop keyboard focus (a DOM move of the
	 * focused node resets document.activeElement). The strip is kept as an
	 * ordered subsequence of the model list, so every recovered tab is inserted
	 * at its model position: walking the list backwards, each missing tab goes
	 * before its next model successor - which is either already in the strip or
	 * has just been placed. That also keeps model order when the active tab was
	 * kept beyond the fitting prefix on an earlier pass: the tabs recovered
	 * before it push it to its real position instead of leaving it stranded
	 * ahead of them.
	 */
	function layoutDomains() {
		if (!domainsMore || !domainsMenu)
			return;

		const links = domainTabLinks;

		closeDomainsMenu(false);

		/* Recover the tabs that the previous pass moved into the popup, each at
		 * its model position. They live in a hidden container, so they cannot
		 * hold the focus; a tab that is already a child of the strip is never
		 * moved. */
		let nextReference = domainsMore;

		for (let i = links.length - 1; i >= 0; i--) {
			const link = links[i];

			link.hidden = false;

			if (link.parentElement !== domainsNav)
				domainsNav.insertBefore(link, nextReference);

			nextReference = link;
		}

		domainsMenu.replaceChildren();
		domainsMore.hidden = false;

		if (!links.length) {
			domainsMore.hidden = true;
			return;
		}

		const gap = 4;
		const moreWidth = domainsMore.offsetWidth || 40;
		const available = domainsNav.clientWidth;
		const widths = links.map(link => link.offsetWidth);
		let used = 0;
		let visible = links.length;

		for (let i = 0; i < links.length; i++) {
			const width = widths[i] + (i ? gap : 0);

			if (used + width > available - moreWidth) {
				visible = i;
				break;
			}

			used += width;
		}

		if (visible >= links.length) {
			domainsMore.hidden = true;
			return;
		}

		/* The visible tabs are a prefix of the model, plus the active domain
		 * when it would otherwise be hidden. Moving the non-kept tabs into the
		 * popup in model order leaves the strip an ordered subsequence of the
		 * model, which the recovery walk above relies on for the next pass. */
		const keep = new Set(links.slice(0, visible));
		const active = links.find(link => link.getAttribute('aria-current') === 'true');

		if (active)
			keep.add(active);

		links.filter(link => !keep.has(link)).forEach(link => domainsMenu.appendChild(link));
	}

	function scheduleDomainsLayout() {
		if (typeof window.requestAnimationFrame !== 'function') {
			layoutDomains();
			return;
		}

		window.requestAnimationFrame(layoutDomains);
	}

	function itemLink(item) {
		const link = el('a', { href: itemHref(item), 'data-bbr-path': item.path }, _(item.title));

		if (item.spaEligible)
			link.setAttribute('data-bbr-spa', 'true');

		if (item.path === model.activeItemPath)
			link.setAttribute('aria-current', 'page');

		return link;
	}

	/* Hide context entries that do not match the current search term. */
	function filterContext(query) {
		const needle = String(query || '').trim().toLocaleLowerCase();

		contextNav.querySelectorAll('a[data-bbr-path]').forEach(link => {
			link.hidden = !!needle && link.textContent.toLocaleLowerCase().indexOf(needle) === -1;
		});

		contextNav.querySelectorAll('.bbr-group').forEach(group => {
			group.hidden = !!needle && !group.querySelector('a[data-bbr-path]:not([hidden])');
		});
	}

	function searchOptions() {
		return searchResults ? Array.from(searchResults.querySelectorAll('[role="option"]')) : [];
	}

	/* Render the global result list of the keyboard search. */
	function renderSearch(query) {
		if (!searchResults)
			return;

		searchResults.replaceChildren();
		searchActive = -1;

		if (!query)
			return;

		const needle = query.toLocaleLowerCase();
		const matches = model.searchIndex.filter(item =>
			[ item.title, item.path, item.group, item.groupTitle, item.domain ].some(value =>
				String(value || '').toLocaleLowerCase().indexOf(needle) !== -1)).slice(0, 20);

		matches.forEach((item, index) => {
			const option = el('li', {
				role: 'option',
				id: `bbr-search-option-${index}`,
				'data-bbr-path': item.path
			});

			option.setAttribute('aria-selected', 'false');
			option.appendChild(el('span', { class: 'bbr-search-title' }, _(item.title)));
			option.appendChild(el('span', { class: 'bbr-search-domain' }, domainTitle(item.domain)));
			searchResults.appendChild(option);
		});
	}

	/* Move the keyboard selection within the result list. */
	function moveSearch(delta) {
		const list = searchOptions();

		if (!list.length)
			return;

		searchActive = (searchActive + delta + list.length) % list.length;

		list.forEach((option, index) =>
			option.setAttribute('aria-selected', index === searchActive ? 'true' : 'false'));

		searchInput.setAttribute('aria-activedescendant', list[searchActive].id);
	}

	/*
	 * Ask the router to claim an eligible link. The hook is the only thing
	 * that may take over a navigation: when it is missing or fails, the link
	 * stays an ordinary full page navigation.
	 */
	function tryNavigate(href, ev) {
		if (!navigationHook)
			return false;

		try {
			return !!navigationHook(href, ev);
		}
		catch (e) {
			console.error('bbr-shell: the navigation hook failed', e);
			return false;
		}
	}

	/* Navigate to the highlighted (or first) search result. */
	function activateSearch() {
		const list = searchOptions();

		if (!list.length)
			return;

		const option = list[searchActive < 0 ? 0 : searchActive];
		const item = model.searchIndex.find(entry => entry.path === option.dataset.bbrPath);

		if (!item)
			return;

		const target = itemHref(item);

		if (item.spaEligible && tryNavigate(target))
			return;

		location.assign(target);
	}

	function closeSearch() {
		if (!searchInput)
			return;

		searchInput.value = '';
		searchInput.removeAttribute('aria-activedescendant');
		renderSearch('');
		filterContext('');
		searchResults.hidden = true;
		searchInput.setAttribute('aria-expanded', 'false');
		searchInput.blur();
	}

	/* Create the keyboard search widget inside the topbar search region. */
	function ensureSearch() {
		if (searchInput || !searchHost)
			return;

		searchInput = el('input', {
			id: 'bbr-context-search',
			type: 'search',
			role: 'combobox',
			autocomplete: 'off',
			'aria-autocomplete': 'list',
			/* TRANSLATOR: accessible label and placeholder of the page search field */
			'aria-label': _('Search pages'),
			'aria-controls': 'bbr-search-results',
			'aria-expanded': 'false',
			placeholder: _('Search pages')
		});

		searchResults = el('ul', { id: 'bbr-search-results', role: 'listbox', hidden: 'hidden' });

		searchHost.appendChild(searchInput);
		searchHost.appendChild(searchResults);

		searchInput.addEventListener('input', () => {
			const query = searchInput.value.trim();

			renderSearch(query);
			filterContext(query);
			searchResults.hidden = !query;
			searchInput.setAttribute('aria-expanded', query ? 'true' : 'false');
		});

		searchInput.addEventListener('keydown', ev => {
			if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
				ev.preventDefault();
				moveSearch(ev.key === 'ArrowDown' ? 1 : -1);
			}
			else if (ev.key === 'Enter') {
				ev.preventDefault();
				activateSearch();
			}
			else if (ev.key === 'Escape') {
				ev.preventDefault();
				closeSearch();
			}
		});

		searchResults.addEventListener('click', ev => {
			const option = ev.target.closest('[role="option"]');

			if (!option)
				return;

			searchActive = Array.from(searchOptions()).indexOf(option);
			activateSearch();
		});
	}

	/* Render the domain tab bar. #bbr-domains already is a labelled nav.
	 * The tabs are buttons, not links: they switch the context list of the
	 * selected domain and never navigate, so the main content and the URL stay
	 * where they are. */
	function renderDomains() {
		ensureDomainsOverflow();

		domainsNav.replaceChildren();

		const links = [];

		model.tabs.forEach(tab => {
			const link = el('button', {
				type: 'button',
				'data-bbr-domain': tab.id
			});

			link.appendChild(el('span', { class: 'bbr-domain-label' }, domainTitle(tab.id)));
			link.appendChild(el('span', { class: 'bbr-domain-count', 'aria-hidden': 'true' }, `${tab.itemCount}`));

			if (tab.id === selectedDomainId)
				link.setAttribute('aria-current', 'true');

			link.addEventListener('click', () => selectDomain(tab.id));

			links.push(link);
			domainsNav.appendChild(link);
		});

		/* The model list drives every later layout pass. */
		domainTabLinks = links;

		if (domainsMore)
			domainsNav.appendChild(domainsMore);

		scheduleDomainsLayout();
	}

	/* Render the context list of the selected domain, grouped by group title. */
	function renderContext() {
		contextNav.replaceChildren();

		const domain = domainById(selectedDomainId);

		/* TRANSLATOR: accessible label of the context list of the active domain */
		const pages = el('nav', { 'aria-label': _('Domain pages') });

		activeGroupItems(domain ? (domain.items || []) : [], model.activeItemPath).forEach(group => {
			const container = el('div', { class: 'bbr-group' });

			if (group.group && !groupHeadingHidden(group))
				container.appendChild(el('h2', { class: 'bbr-group-title' }, _(group.group)));

			for (const item of group.items)
				container.appendChild(itemLink(item));

			pages.appendChild(container);
		});

		contextNav.appendChild(pages);
	}

	/*
	 * The tab bar of an app page: the children of the current section
	 * (admin/<section>/<app>) are the app's own tabs, as the stock LuCI menu
	 * renders them. The theme's own section is served by the sidebar instead,
	 * and pages without children get no bar at all.
	 */
	function renderTabMenu() {
		const host = document.getElementById('tabmenu');

		if (!host)
			return;

		host.replaceChildren();
		host.style.display = 'none';

		const dispatch = (L && L.env && Array.isArray(L.env.dispatchpath)) ? L.env.dispatchpath : [];

		if (dispatch.length < 3 || dispatch[1] === 'bbr' || !shellMenuTree)
			return;

		let node = shellMenuTree;
		let url = '';

		for (let i = 0; i < 3 && node; i++) {
			const name = dispatch[i];

			node = node.children ? node.children[name] : null;
			url = url + (url ? '/' : '') + name;
		}

		if (!node)
			return;

		let rendered = false;

		const level = (parentNode, baseUrl, depth) => {
			const kids = parentNode && parentNode.children ? parentNode.children : {};
			const names = Object.keys(kids);

			if (!names.length)
				return;

			const list = el('ul', { 'class': 'tabs' });
			let active = null;

			names.forEach(name => {
				const child = kids[name];

				if (!child || child.satisfied === false || typeof child.title !== 'string')
					return;

				const isActive = dispatch[depth] === name;
				const entry = el('li', { 'class': isActive ? 'active' : '' });
				const link = el('a', { href: L.url(baseUrl, name) });

				link.textContent = _(child.title);
				entry.appendChild(link);
				list.appendChild(entry);

				if (isActive)
					active = { node: child, url: baseUrl + '/' + name };
			});

			if (!list.children.length)
				return;

			host.appendChild(list);
			rendered = true;

			if (active)
				level(active.node, active.url, depth + 1);
		};

		level(node, url, 3);

		if (rendered)
			host.style.display = '';
	}

	/* Render the breadcrumb of the active route. */
	function renderBreadcrumb() {
		if (!main)
			return;

		let breadcrumb = document.getElementById('bbr-breadcrumb');

		if (!breadcrumb) {
			const view = document.getElementById('view');

			/* TRANSLATOR: accessible label of the breadcrumb trail */
			breadcrumb = el('nav', { id: 'bbr-breadcrumb', 'aria-label': _('Breadcrumb') });
			main.insertBefore(breadcrumb, view && view.parentElement === main ? view : main.firstChild);
		}
		else {
			breadcrumb.replaceChildren();
		}

		/* Drop a group crumb that repeats the domain title once translated. */
		const crumbs = model.breadcrumbs.filter((part, index) =>
			index !== 1 || _(part) !== _(model.breadcrumbs[0]));

		crumbs.forEach((part, index) => {
			if (index)
				breadcrumb.appendChild(document.createTextNode(' / '));

			breadcrumb.appendChild(el('span', index === crumbs.length - 1 ? { 'aria-current': 'page' } : {}, _(part)));
		});
	}

	/* Add the topbar controls: colour scheme switch and the user menu. */
	function renderUserArea() {
		if (!actions)
			return;

		ensureDarkModeToggle();
		ensureUserMenu();
	}

	function render(pathname) {
		model = renderShellModel(domains, {
			pathname: pathname || (typeof location !== 'undefined' ? location.pathname : ''),
			scriptname: L.env && L.env.scriptname
		});

		/* A route render follows the current page's domain. */
		selectedDomainId = model.activeDomainId;
		renderDomains();
		renderContext();
		renderBreadcrumb();
		renderUserArea();
		ensureSearch();
	}

	/*
	 * After a theme-route navigation, move keyboard focus to the main region so
	 * screen readers announce the new page instead of leaving focus on the
	 * clicked link. A page heading is preferred; the main region is the
	 * fallback and is always focusable.
	 */
	function focusMainRegion() {
		if (!main || typeof main.focus !== 'function')
			return;

		const heading = typeof main.querySelector === 'function'
			? main.querySelector('h1')
			: null;
		const target = heading || main;

		if (!target.hasAttribute('tabindex'))
			target.setAttribute('tabindex', '-1');

		try {
			target.focus({ preventScroll: true });
		}
		catch (e) {
			try { target.focus(); } catch (e2) {}
		}
	}

	function closeDrawer(restoreFocus) {
		if (!shell)
			return;

		shell.classList.remove('drawer-open');

		if (toggle) {
			toggle.setAttribute('aria-expanded', 'false');

			if (restoreFocus)
				toggle.focus();
		}
	}

	/*
	 * Only theme owned routes may be claimed by the router hook; every other
	 * link stays an ordinary full page navigation.
	 */
	contextNav.addEventListener('click', ev => {
		const link = ev.target.closest('a[data-bbr-path]');

		if (link && link.hasAttribute('data-bbr-spa') && tryNavigate(link.href, ev))
			ev.preventDefault();
	});

	document.addEventListener('keydown', ev => {
		if (ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey)
			return;

		const active = document.activeElement;
		const typing = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable);

		if (ev.key === '/' && !typing && searchInput) {
			ev.preventDefault();
			searchInput.focus();
			searchInput.select();
		}
		else if (ev.key === 'Escape') {
			if (searchInput && active === searchInput) {
				closeSearch();
			}
			else if (userMenu && !userMenu.panel.hidden) {
				closeUserMenu(true);
			}
			else if (shell && shell.classList.contains('drawer-open')) {
				closeDrawer(true);
			}
		}
	});

	backdrop.addEventListener('click', () => closeDrawer(true));

	if (toggle && shell) {
		toggle.setAttribute('aria-controls', 'bbr-context');
		toggle.setAttribute('aria-expanded', 'false');
		toggle.addEventListener('click', () => {
			const open = !shell.classList.contains('drawer-open');

			shell.classList.toggle('drawer-open', open);
			toggle.setAttribute('aria-expanded', open ? 'true' : 'false');

			if (open) {
				const first = contextNav.querySelector('a[data-bbr-path]');
				if (first)
					first.focus();
			}
		});

		contextNav.addEventListener('click', ev => {
			if (ev.target.closest('a'))
				closeDrawer(false);
		});
	}

	followSystemDarkMode();

	if (typeof window.addEventListener === 'function') {
		window.addEventListener('resize', () => {
			if (domainsResizeTimer != null)
				window.clearTimeout(domainsResizeTimer);

			domainsResizeTimer = window.setTimeout(layoutDomains, 100);
		});
	}

	menuTreePromise = loadMenuTree();

	/* Fonts change every tab width; measure the strip again once they are
	 * ready instead of keeping the first (pre-font) layout. */
	if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) {
		document.fonts.ready.then(() => scheduleDomainsLayout());
	}

	/* uci is optional: a denied module only hides the pending-changes badge. */
	const uciPromise = (typeof L.require === 'function')
		? L.require('uci').catch(() => null)
		: Promise.resolve(null);

	Promise.all([ menuTreePromise, L.require('bbr-ia'), uciPromise ]).then(([ tree, ia, uciModule ]) => {
		if (!ia || typeof ia.buildDomains !== 'function')
			throw new TypeError('bbr-ia does not expose buildDomains()');

		domains = ia.buildDomains(tree || {});
		shellMenuTree = tree || {};
		render();
		renderTabMenu();

		if (uciModule)
			startChangesPolling(uciModule);
	}).catch(err => {
		/*
		 * The browser cancelled the request because it is navigating away.
		 * Reporting the cancellation would only produce a spurious bbr
		 * error, and re-rendering an empty shell would flash on the page that
		 * is already being left. Stay silent and let the navigation happen.
		 */
		if (isAbortedRequestError(err))
			return;

		console.error('bbr-shell: unable to load the bbr-ia module', err);
		domains = [];
		render();
	});

	/*
	 * Re-render the shell and move focus to the main region. The router calls
	 * this after every theme-route navigation; the initial render does not
	 * steal focus from the page load.
	 */
	return {
		refresh: (pathname, options) => {
			render(pathname);
			renderTabMenu();

			if (!options || options.focus !== false)
				focusMainRegion();
		}
	};
}

/*
 * Browser entry point. It may be called once per page; repeated calls return
 * the already running shell instance.
 */
function startShell() {
	if (!shellInstance)
		shellInstance = buildShell();

	return shellApi;
}

/* --- Landing route ------------------------------------------------------ */

/*
 * Root-only landing redirect (spec 6.4).
 *
 * Runs when the browser is at the bare dispatcher root, "admin" or "admin/".
 * www/index.html meta-refreshes to the bare root after login, and the
 * dispatcher then resolves the firstchild app (on the device the Vantage
 * dashboard), so both URL shapes are landing candidates. A deeper page, a
 * bookmark or a dot-segment path is never redirected.
 *
 * The availability probe runs first: the server's menu tree must offer a
 * satisfied admin/bbr action - every ancestor satisfied and the leaf a
 * view pointing at the theme's dashboard. When the action is missing or
 * denied, neither the URL nor the server rendered page is touched.
 *
 * The redirect is a full-page location.replace(), not a history entry plus
 * an SPA mount. On /admin the server has already rendered and started the
 * firstchild app view; the theme cannot tear that view down, so an SPA mount
 * would leave its timers and listeners running behind the bbr.
 * location.replace() lets the server render the bbr directly: no
 * leftover app view, no blank mount and no new history entry (the landing
 * costs one extra page load).
 *
 * The shell and router arguments are accepted for API symmetry with the boot
 * sequence; the redirect owns no SPA work.
 */
function handleRootRedirect(env, shellModule, routerInstance) {
	const L = env.L;
	const location = env.location;
	const log = typeof env.log === 'function' ? env.log : function() {};

	if (!L || !location || typeof L.url !== 'function')
		return Promise.resolve(false);

	const scriptname = (L.env && L.env.scriptname) || '';

	if (!isAdminRootPath(location.pathname, scriptname))
		return Promise.resolve(false);

	const target = L.url('admin/bbr/dashboard');
	const tree = (env && env.menu != null) ? env.menu : menuTreePromise;

	return Promise.resolve(tree).then(menu => {
		/* The server does not offer the bbr action: keep the landing page. */
		if (!bbrActionAvailable(menu))
			return false;

		try {
			/* Replaces the current history entry: no extra Back step. */
			if (typeof location.replace === 'function')
				location.replace(target);
			else if (typeof location.assign === 'function')
				location.assign(target);
			else
				return false;
		}
		catch (error) {
			log('bbr-shell: unable to open the bbr landing page', error);
			return false;
		}

		return true;
	}).catch(error => {
		/* An unreadable menu tree must not break the page: stay put. */
		log('bbr-shell: unable to probe the bbr action', error);
		return false;
	});
}

/*
 * Show or hide the navigation progress bar in the topbar. The router calls
 * this around a theme-route mount; ordinary full-page navigations unload the
 * page and need no handling here. The bar is hidden in the static markup, so
 * it stays invisible until a theme-route mount actually begins.
 */
function setProgress(active) {
	if (typeof document === 'undefined' || typeof document.getElementById !== 'function')
		return;

	const bar = document.getElementById('bbr-progress');

	if (!bar)
		return;

	bar.hidden = !active;
	bar.setAttribute('aria-hidden', active ? 'false' : 'true');
}

const shellApi = {
	renderShellModel: renderShellModel,
	isAbortedRequestError: isAbortedRequestError,
	normalizeRequestPath: normalizeRequestPath,
	isAdminRootPath: isAdminRootPath,
	findMenuNode: findMenuNode,
	bbrActionAvailable: bbrActionAvailable,
	loadMenuTree: loadMenuTree,
	groupHeadingHidden: groupHeadingHidden,
	countUciChanges: countUciChanges,
	handleRootRedirect: handleRootRedirect,
	startShell: startShell,
	setNavigationHook: setNavigationHook,
	setProgress: setProgress,

	/* Re-render the running shell after a client-side route change. */
	refresh: function(pathname, options) {
		if (shellInstance && typeof shellInstance.refresh === 'function')
			shellInstance.refresh(pathname, options);
	}
};

/*
 * startShell() returns the module API, including refresh(path), which
 * re-renders the tabs, context list, breadcrumb and active state for the
 * given route.
 *
 * The router (Task 5) owns history: it calls refresh() after pushState() and
 * on popstate, so the shell deliberately registers no popstate listener of its
 * own. A plain full-page load needs no refresh() call - startShell() already
 * renders the current location.
 *
 * LuCI's module loader instantiates class modules and rejects plain object
 * exports, while the node test harness evaluates this file as a function body
 * where no baseclass exists. Serve both consumers: a baseclass subclass when
 * running inside LuCI, the plain API object otherwise.
 */
if (typeof baseclass !== 'undefined')
	return baseclass.extend(shellApi);

return shellApi;
