'use strict';
'require baseclass';

/*
 * Theme ownership for the bbr pages.
 *
 * The entry that owns /cgi-bin/luci/admin lives in
 * /usr/share/luci/menu.d/luci-theme-bbr.json, and menu.d is not scoped by the
 * active theme: while this package is installed its "admin/bbr" node (order 0,
 * firstchild) wins the dispatcher's server side firstchild under any theme.
 * The pages below it are ordinary LuCI views, so the dispatcher mounts them
 * into whichever shell the active theme provides - and only the bbr header
 * loads the bbr stylesheets. Under another theme the page therefore renders
 * without CSS: the buttons degrade to plain text and the chart loses the
 * geometry its classes impose.
 *
 * LuCI evaluates menu dependencies once, while it builds the (cached) page
 * tree, so a "depends.uci" on luci.main.mediaurlbase would keep the entry
 * alive for the theme that was active when that cache was filled. The guard
 * lives in the pages instead: when the active media directory is not this
 * theme, the view hands the browser over to the landing page of the theme
 * that is actually active.
 */

const THEME = 'bbr';

/*
 * Where to go when the menu reports no admin level view to land on.
 * admin/status/overview comes from luci-mod-status and exists everywhere.
 */
const FALLBACK = [ 'admin', 'status', 'overview' ];

/*
 * The theme name behind a media directory. LuCI reports the active media
 * directory as L.env.media ("/luci-static/vantage"), so the theme name is its
 * last path segment.
 */
function themeOf(media) {
	if (typeof media !== 'string')
		return null;

	const parts = media.split('/').filter(part => part.length > 0);

	return parts.length ? parts[parts.length - 1] : null;
}

/*
 * Whether the page may render. A missing media directory means the environment
 * does not tell (the offline preview and the node test suite), and then the
 * page renders as usual.
 */
function ownsPage(env) {
	if (!env)
		return true;

	const theme = themeOf(env.media);

	return theme === null || theme === THEME;
}

/*
 * The landing page of the active theme, read from the live menu: the first
 * admin level view in menu order that is not ours. Themes register their
 * dashboard there ("admin/dashboard"), so this is the page a visitor would
 * have reached if this package had not taken the firstchild.
 */
function landing(menu) {
	const admin = menu && menu.children && menu.children.admin;
	const children = admin && admin.children;

	if (!children)
		return FALLBACK;

	const names = Object.keys(children).filter(name => {
		const node = children[name];

		return name !== THEME &&
			node &&
			node.satisfied !== false &&
			node.action &&
			node.action.type === 'view';
	});

	names.sort((a, b) => {
		const orderA = typeof children[a].order === 'number' ? children[a].order : Number.MAX_SAFE_INTEGER;
		const orderB = typeof children[b].order === 'number' ? children[b].order : Number.MAX_SAFE_INTEGER;

		return orderA - orderB;
	});

	return names.length ? [ 'admin', names[0] ] : FALLBACK;
}

/*
 * Hand the browser over to the active theme.
 *
 * Returns null when this theme owns the page. Otherwise it returns a promise
 * that never settles: the navigation replaces the document, so the dispatcher
 * must not render a second time into a page that is going away.
 */
function stepAside(env, ctx) {
	if (ownsPage(env))
		return null;

	const redirected = ctx.fetch(ctx.url('admin', 'menu'))
		.then(response => (response && response.ok ? response.json() : null))
		.catch(() => null)
		.then(menu => ctx.replace(ctx.url.apply(null, landing(menu))))
		.catch(() => null);

	return redirected.then(() => new Promise(() => {}));
}

/*
 * stepAside() bound to the running LuCI instance. The browser facilities are
 * resolved here, so the module itself still loads where they do not exist.
 */
function stepAsideFrom(luci) {
	const env = (luci && luci.env) ? luci.env : null;

	return stepAside(env, {
		url: (...parts) => luci.url(...parts),
		fetch: (...args) => fetch(...args),
		replace: url => window.location.replace(url)
	});
}

const api = {
	themeOf,
	ownsPage,
	landing,
	stepAside,
	stepAsideFrom
};

if (typeof baseclass !== 'undefined')
	return baseclass.extend(api);

return api;
