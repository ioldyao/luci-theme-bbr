'require baseclass';
'require bbr-lifecycle as lifecycle';

/*
 * Client-side router for the bbr theme.
 *
 * The theme owns two pages - its dashboard and its clients list. Every other
 * route in the LuCI installation belongs to an application view and is left
 * to the browser: those links are never intercepted and never receive a
 * preventDefault(), so they perform a regular full page navigation.
 *
 * The module is split into a pure part (isThemeRoute, resolveRoute,
 * shouldInterceptClick) and a runtime part (startRouter). The pure part never
 * touches the DOM and can be exercised by the node test suite; the runtime
 * part receives its browser dependencies through an explicit injection seam so
 * it stays testable without a DOM.
 */

/*
 * The theme owned view registry. The key is the view's action path, the value
 * is the LuCI module implementing it. The lookup is an explicit own-property
 * check: a prefix match would silently widen the SPA surface to every route
 * below the bbr domain.
 */
const THEME_VIEWS = {
	'bbr/dashboard': 'view.bbr.dashboard',
	'bbr/clients': 'view.bbr.clients'
};

/*
 * URL shapes that address a theme owned view. The menu exposes the pages
 * below "admin/bbr", while the view modules live at action paths such as
 * "bbr/dashboard"; the direct scriptname shapes are accepted as well.
 */
const URL_ROUTE_ALIASES = {
	'admin/bbr': 'bbr/dashboard',
	'admin/bbr/dashboard': 'bbr/dashboard',
	'admin/bbr/clients': 'bbr/clients'
};

/* Strip leading and trailing slashes without touching the path body. */
function stripSlashes(value) {
	return String(value == null ? '' : value).replace(/^\/+|\/+$/g, '');
}

/*
 * Decode a normalized route. Every segment is decoded on its own, so an
 * encoded dot segment can never sneak in as a traversal: it is rejected
 * instead of being silently resolved. A malformed escape is rejected too.
 */
function decodeRoute(route) {
	if (!route)
		return null;

	const segments = route.split('/');
	const decoded = [];

	for (const segment of segments) {
		let value;

		try {
			value = decodeURIComponent(segment);
		}
		catch (e) {
			return null;
		}

		if (value === '' || value === '.' || value === '..')
			return null;

		decoded.push(value);
	}

	return decoded.join('/');
}

/* Is the given action path a theme owned route? */
function isThemeRoute(path) {
	return Object.prototype.hasOwnProperty.call(THEME_VIEWS, path);
}

/* The configured CGI scriptname, e.g. "/cgi-bin/luci". */
function scriptnameOf(env) {
	if (!env)
		return '';

	if (typeof env.scriptname === 'string')
		return env.scriptname;

	const luci = env.L;

	if (luci && luci.env && typeof luci.env.scriptname === 'string')
		return luci.env.scriptname;

	return '';
}

function unsafeRawPath(input) {
	const value = String(input);
	const match = /^(?:[a-z][a-z0-9+.-]*:\/\/[^/?#]*)?([^?#]*)/i.exec(value);
	const rawPath = match ? match[1] : '';

	for (const segment of rawPath.split('/')) {
		let decoded;

		try {
			decoded = decodeURIComponent(segment);
		}
		catch (e) {
			return true;
		}

		if (decoded === '.' || decoded === '..' || decoded.indexOf('/') !== -1 || decoded.indexOf('\\') !== -1)
			return true;
	}

	return false;
}

/*
 * Resolve an input (href or URL) into a theme owned route.
 *
 * The result is null for everything the theme does not own: application
 * routes, foreign origins, unsafe schemes, paths outside the scriptname and
 * anything that is not registered. A resolved route carries the normalized
 * path, the action path of the theme view and the absolute URL, so the query
 * and the fragment of the original link survive the navigation.
 */
function resolveRoute(input, env) {
	if (input == null || !env || !env.location)
		return null;

	if (unsafeRawPath(input))
		return null;

	const baseHref = env.location.href || String(env.location);
	let base, url;

	try {
		base = new URL(baseHref);
		url = new URL(String(input), base.href);
	}
	catch (e) {
		return null;
	}

	/* Only same-origin http(s) targets are ever considered. */
	if (url.origin !== base.origin)
		return null;

	if (url.protocol !== 'http:' && url.protocol !== 'https:')
		return null;

	const scriptname = stripSlashes(scriptnameOf(env));
	let route;

	if (scriptname) {
		const prefix = `/${scriptname}`;

		if (url.pathname === prefix)
			route = '';
		else if (url.pathname.startsWith(`${prefix}/`))
			route = url.pathname.slice(prefix.length);
		else
			return null;
	}
	else {
		route = url.pathname;
	}

	const normalized = decodeRoute(stripSlashes(route));

	if (normalized === null)
		return null;

	const actionPath = Object.prototype.hasOwnProperty.call(URL_ROUTE_ALIASES, normalized)
		? URL_ROUTE_ALIASES[normalized]
		: normalized;

	if (!isThemeRoute(actionPath))
		return null;

	return { path: normalized, actionPath: actionPath, url: url };
}

/*
 * May this click be handled by the router?
 *
 * Only a plain left click on a same-origin anchor without target and without
 * a download attribute qualifies. Everything else - modified clicks, other
 * buttons, links opening a new tab and links offering a file - is left to the
 * browser.
 */
function shouldInterceptClick(event, link, resolved) {
	if (!event || !link || !resolved)
		return false;

	if (event.button !== 0)
		return false;

	if (event.defaultPrevented)
		return false;

	if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
		return false;

	if (link.target && link.target !== '_self')
		return false;

	if (typeof link.hasAttribute === 'function' && link.hasAttribute('download'))
		return false;

	if (link.download)
		return false;

	if (typeof link.href === 'string' && resolved.url) {
		let parsed;

		try {
			parsed = new URL(link.href, resolved.url.href);
		}
		catch (e) {
			return false;
		}

		if (parsed.origin !== resolved.url.origin)
			return false;
	}

	return true;
}

/* --- Runtime ------------------------------------------------------------- */

let installed = null;

function globalValue(name) {
	if (typeof globalThis === 'undefined')
		return null;

	return globalThis[name] !== undefined ? globalThis[name] : null;
}

/*
 * Collect the browser dependencies of the runtime. Everything is injectable so
 * the router can be exercised without a DOM; without a document and a window
 * there is nothing to install and the router stays inert.
 */
function buildContext(shellApi, lifecycleApi, env) {
	env = env || {};

	const win = env.window !== undefined ? env.window : globalValue('window');
	const doc = env.document !== undefined ? env.document : globalValue('document');
	const loc = env.location || (win && win.location) || globalValue('location');
	const hist = env.history || (win && win.history) || globalValue('history');
	const luci = env.L || (typeof L !== 'undefined' ? L : globalValue('L'));
	const life = lifecycleApi || env.lifecycle ||
		(typeof lifecycle !== 'undefined' ? lifecycle : null);

	if (!win || !doc || !loc || !luci || !life)
		return null;

	return {
		window: win,
		document: doc,
		location: loc,
		history: hist,
		L: luci,
		lifecycle: life,
		scriptname: env.scriptname || (luci.env && luci.env.scriptname) || '',
		shellApi: shellApi || null,
		shellInstance: null,
		loadedViews: new Set(),
		activeViewId: null,
		now: typeof env.now === 'function' ? env.now : () => Date.now(),
		paintTimeout: Number.isFinite(env.paintTimeout) ? env.paintTimeout : 20000,
		paintInterval: Number.isFinite(env.paintInterval) ? env.paintInterval : 100
	};
}

/* An absolute URL for the given input, used by the full page fallback. */
function absoluteUrl(input, ctx) {
	try {
		return new URL(String(input), ctx.location.href);
	}
	catch (e) {
		return null;
	}
}

/*
 * Empty the view mount and show the loading marker. The marker doubles as the
 * signal that the view module did not render on its own: LuCI's loader
 * instantiates the view class on the first require and renders it, while a
 * later require returns the cached instance untouched.
 */
function clearMount(ctx) {
	const doc = ctx.document;
	const mount = typeof doc.getElementById === 'function' ? doc.getElementById('view') : null;

	if (!mount)
		return { mount: null, marker: null };

	if (typeof mount.replaceChildren === 'function')
		mount.replaceChildren();
	else if (typeof mount.removeChild === 'function') {
		while (mount.firstChild)
			mount.removeChild(mount.firstChild);
	}

	let marker = null;

	if (typeof doc.createElement === 'function') {
		marker = doc.createElement('div');
		marker.className = 'spinning';
		marker.textContent = 'Loading view...';

		if (typeof mount.appendChild === 'function')
			mount.appendChild(marker);
	}

	return { mount: mount, marker: marker };
}

/* End the view generation owned by the previous mount, if any. */function teardownView(ctx) {
	if (ctx.activeViewId == null)
		return;

	try {
		if (typeof ctx.lifecycle.endGeneration === 'function')
			ctx.lifecycle.endGeneration(ctx.activeViewId);
	}
	catch (e) {}

	ctx.activeViewId = null;
}

/*
 * Establish the view generation before the view is instantiated, so the
 * resources the view registers (its refresh timer) belong to that generation
 * and are released on the next navigation. The id is returned: the navigation
 * owns it and checks it after every asynchronous step.
 */
function beginView(ctx) {
	if (typeof ctx.lifecycle.beginGeneration !== 'function')
		return null;

	ctx.activeViewId = ctx.lifecycle.beginGeneration('view');

	return ctx.activeViewId;
}

/*
 * Does this navigation still own the generation it started with?
 *
 * A navigation that has been superseded by a newer one must have no
 * user-visible effect at all: it may not construct a view, may not touch the
 * mount, may not start the watchdog, may not refresh the shell and may not
 * trigger a full page fallback.
 */
function ownsGeneration(ctx, gen) {
	if (gen == null)
		return true;

	if (typeof ctx.lifecycle.isCurrent === 'function')
		return !!ctx.lifecycle.isCurrent(gen);

	return ctx.activeViewId === gen;
}

/* Let the shell follow the URL: tabs, context list, breadcrumb, active item. */
function refreshShell(ctx, path) {
	const shell = ctx.shellInstance;

	if (shell && typeof shell.refresh === 'function') {
		shell.refresh(path);
		return;
	}

	if (ctx.shellApi && typeof ctx.shellApi.refresh === 'function')
		ctx.shellApi.refresh(path);
}

/*
 * Toggle the shell's navigation progress bar. It is shown when a theme-route
 * mount begins and hidden once the mount settled (or was superseded). A
 * missing shell or a shell without the hook is fine: the bar is cosmetic.
 */
function setProgress(ctx, active) {
	const shell = ctx.shellInstance || ctx.shellApi;

	if (shell && typeof shell.setProgress === 'function') {
		try {
			shell.setProgress(!!active);
		}
		catch (e) {}
	}
}

/*
 * Was this failure a request the browser cancelled?
 *
 * LuCI reports a cancelled XHR as an Error("XHR request aborted by browser").
 * That happens when the page is navigating away while a request is still in
 * flight: the browser aborts the request and the new document takes over. The
 * shell module owns the pure helper; the local fallback keeps the router
 * correct even when the shell module is unavailable.
 */
function isAbortedError(ctx, err) {
	if (ctx.shellApi && typeof ctx.shellApi.isAbortedRequestError === 'function')
		return !!ctx.shellApi.isAbortedRequestError(err);

	return !!err && /aborted by browser/i.test(String(err.message == null ? '' : err.message));
}

/* Fall back to a regular full page navigation. */
function fallback(ctx, resolved, gen) {
	/* A superseded navigation must not trigger a full page reload. */
	if (gen != null && !ownsGeneration(ctx, gen))
		return;

	teardownView(ctx);

	try {
		ctx.location.assign(resolved.url.href);
	}
	catch (e) {}
}

/* Is the node the LuCI loading placeholder ("<div class="spinning">")? */
function isSpinning(node) {
	if (!node || node.nodeType !== 1)
		return false;

	const classes = typeof node.className === 'string' ? node.className : '';

	return /(^|\s)spinning(\s|$)/.test(classes);
}

/*
 * Did the mount paint? The mount counts as painted as soon as it holds
 * something that is not the loading placeholder.
 */
function isPainted(mount) {
	if (!mount)
		return true;

	const nodes = mount.childNodes ||
		(mount.firstChild ? [ mount.firstChild ] : []);

	if (!nodes.length)
		return false;

	for (let i = 0; i < nodes.length; i++) {
		if (!isSpinning(nodes[i]))
			return true;
	}

	return false;
}

/*
 * Did LuCI surface a render error of its own? L.error() inserts an
 * ".alert-message error" block into #maincontent, and ui.addNotification()
 * inserts a "danger" banner there. Either way the user sees the error, so the
 * mount produced a result even though #view never painted - reloading the
 * page would only repeat the same error.
 */
function errorNoticed(doc) {
	if (!doc || typeof doc.querySelector !== 'function')
		return false;

	try {
		return !!doc.querySelector('#maincontent .alert-message.error, #maincontent .alert-message.danger');
	}
	catch (e) {
		return false;
	}
}

/*
 * Mount a resolved theme route.
 *
 * The order matters: the previous view generation is ended first, a new
 * generation is established, then the mount is cleared before the view is
 * loaded. The first require constructs and renders the view itself; a later
 * require returns the cached instance, which is then reconstructed exactly once
 * so the view lifecycle runs again.
 *
 * PAINT WATCHDOG
 *
 * LuCI's Class constructor calls View.__init__ and DISCARDS the promise it
 * returns, and View.__init__ ends with .catch(LuCI.prototype.error). A
 * rejected asynchronous load()/render() therefore cannot be observed by this
 * router - LuCI itself surfaces the error, as an .alert-message error block in
 * #maincontent or as a notification banner, exactly as a full page load would
 * show it. Awaiting the view's completion is not possible through LuCI's
 * public API, so the router cannot observe a render exception.
 *
 * What is observable is a mount that never paints at all: the loader failed
 * silently, or the view hung before rendering anything. The watchdog watches
 * #view until it holds content that is not the LuCI ".spinning" placeholder
 * and gives up after a bounded timeout (20 seconds by default), falling back
 * to the regular full page navigation. It covers hangs, not render
 * exceptions. A render error that LuCI already surfaced as an error banner
 * counts as a result: reloading would only repeat it.
 *
 * The watchdog timer is registered through the lifecycle module, so it is
 * owned by the current view generation and released with it; it is never a
 * raw interval.
 */
function mountRoute(ctx, resolved, options) {
	options = options || {};

	teardownView(ctx);

	const gen = beginView(ctx);

	if (!ownsGeneration(ctx, gen))
		return Promise.resolve(false);

	/* The router owns the progress bar for the whole mount lifecycle. */
	setProgress(ctx, true);

	if (options.history !== false) {
		const method = options.replace ? 'replaceState' : 'pushState';

		try {
			if (ctx.history && typeof ctx.history[method] === 'function')
				ctx.history[method]({ bbrRoute: resolved.actionPath }, '', resolved.url.href);
		}
		catch (e) {
			setProgress(ctx, false);
			fallback(ctx, resolved, gen);
			return Promise.resolve(false);
		}
	}

	/* A synchronous hook may have started a newer navigation. */
	if (!ownsGeneration(ctx, gen))
		return Promise.resolve(false);

	const mount = clearMount(ctx);
	const name = THEME_VIEWS[resolved.actionPath];
	const startedAt = ctx.now();

	return new Promise(resolve => {
		let settled = false;
		let watchdog = null;

		function stopWatchdog() {
			if (watchdog == null)
				return;

			try {
				if (ctx.window && typeof ctx.window.clearInterval === 'function')
					ctx.window.clearInterval(watchdog);
			}
			catch (e) {}

			watchdog = null;
		}

		/*
		 * Exactly one outcome is reported per mount. A superseded navigation
		 * still settles, but silently: it performs no user-visible effect.
		 */
		function abortStale() {
			if (settled)
				return;

			settled = true;
			stopWatchdog();
			/* A superseded navigation never owns the progress bar. */
			resolve(false);
		}

		function settle(success) {
			if (settled)
				return;

			settled = true;
			stopWatchdog();

			if (!ownsGeneration(ctx, gen)) {
				resolve(false);
				return;
			}

			setProgress(ctx, false);

			if (success) {
				refreshShell(ctx, resolved.path);
				resolve(true);
			}
			else {
				fallback(ctx, resolved, gen);
				resolve(false);
			}
		}

		function checkPaint() {
			if (settled)
				return;

			if (isPainted(mount.mount) || errorNoticed(ctx.document))
				settle(true);
			else if (ctx.now() - startedAt >= ctx.paintTimeout)
				settle(false);
		}

		function startWatchdog() {
			if (!mount.mount || !ctx.lifecycle ||
				typeof ctx.lifecycle.setIntervalIn !== 'function') {
				/* Without a mount or without a timer there is nothing to watch. */
				settle(isPainted(mount.mount));
				return;
			}

			/* Registered against this navigation's generation, so ending that
			 * generation always clears the watchdog. */
			watchdog = ctx.lifecycle.setIntervalIn(checkPaint, ctx.paintInterval, gen);

			checkPaint();
		}

		Promise.resolve()
			.then(() => ctx.L.require(name))
			.then(instance => {
				/*
				 * A newer navigation has taken over while the module was
				 * loading. Abort silently: do not construct, do not touch the
				 * mount, do not start the watchdog, do not refresh the shell
				 * and do not fall back.
				 */
				if (!ownsGeneration(ctx, gen)) {
					abortStale();
					return;
				}

				if (!instance || typeof instance.constructor !== 'function')
					throw new TypeError(`view module ${name} did not yield a view instance`);

				/*
				 * LuCI's loader instantiates the view class while the first
				 * require is running and renders it; a later require returns the
				 * cached instance untouched. Reconstruct the cached instance
				 * exactly once so the view lifecycle runs again - never in
				 * addition to a separate view instantiation.
				 *
				 * The loading marker tells whether the loader rendered at all:
				 * a render replaces the mount content, so the marker is gone.
				 */
				const rendered = !(mount.mount && mount.marker &&
					typeof mount.mount.contains === 'function' && mount.mount.contains(mount.marker));

				if (ctx.loadedViews.has(name) || !rendered) {
					/* Re-check after the gap; the constructor may be slow. */
					if (!ownsGeneration(ctx, gen)) {
						abortStale();
						return;
					}

					new instance.constructor();
				}

				ctx.loadedViews.add(name);

				startWatchdog();
			})
			.catch(error => {
				/*
				 * A cancelled request means the browser is already navigating
				 * away, so a full page fallback could only start a reload loop.
				 * Settle the navigation without any user-visible effect.
				 */
				if (isAbortedError(ctx, error)) {
					if (settled)
						return;

					settled = true;
					stopWatchdog();

					if (ownsGeneration(ctx, gen))
						setProgress(ctx, false);

					resolve(false);
					return;
				}

				settle(false);
			});
	});
}

/*
 * Install the router.
 *
 * Returns null when there is no browser environment to hook into; the node
 * test suite relies on that to exercise the pure helpers only. A second call
 * returns the already installed runtime instead of adding a second listener.
 */
function startRouter(shellApi, lifecycleApi, env) {
	if (installed)
		return installed;

	const ctx = buildContext(shellApi, lifecycleApi, env);

	if (!ctx)
		return null;

	/*
	 * Navigate to a theme owned route. Returns a promise for a theme route
	 * and false for everything else, which performs a full page navigation.
	 */
	function navigate(input, options) {
		const resolved = resolveRoute(input, ctx);

		if (!resolved) {
			const url = absoluteUrl(input, ctx);

			if (url) {
				try {
					ctx.location.assign(url.href);
				}
				catch (e) {}
			}

			return false;
		}

		return mountRoute(ctx, resolved, options || {});
	}

	/* The shell's eligible links claim their navigation through the router. */
	if (ctx.shellApi && typeof ctx.shellApi.setNavigationHook === 'function')
		ctx.shellApi.setNavigationHook(href => navigate(href));

	if (ctx.shellApi && typeof ctx.shellApi.startShell === 'function') {
		try {
			ctx.shellInstance = ctx.shellApi.startShell() || null;
		}
		catch (e) {}
	}

	function onClick(event) {
		const target = event && event.target;
		const link = target && typeof target.closest === 'function' ? target.closest('a[href]') : null;

		if (!link)
			return;

		const resolved = resolveRoute(link.href, ctx);

		if (!shouldInterceptClick(event, link, resolved))
			return;

		event.preventDefault();

		navigate(link.href);
	}

	function onPopState() {
		const resolved = resolveRoute(ctx.location.href, ctx);

		/* Any other route is reached by a regular navigation; nothing to do. */
		if (!resolved)
			return;

		mountRoute(ctx, resolved, { history: false });
	}

	ctx.document.addEventListener('click', onClick);
	ctx.window.addEventListener('popstate', onPopState);

	installed = {
		navigate: navigate,
		resolve: input => resolveRoute(input, ctx),
		isThemeRoute: isThemeRoute,
		dispose: function() {
			ctx.document.removeEventListener('click', onClick);
			ctx.window.removeEventListener('popstate', onPopState);
			installed = null;
		}
	};

	return installed;
}

const api = {
	THEME_VIEWS: THEME_VIEWS,
	isThemeRoute: isThemeRoute,
	resolveRoute: resolveRoute,
	shouldInterceptClick: shouldInterceptClick,
	startRouter: startRouter
};

/*
 * LuCI's loader instantiates class modules and rejects plain object exports,
 * while the node test harness evaluates this file as a function body where no
 * baseclass exists. Serve both consumers.
 */
if (typeof baseclass !== 'undefined')
	return baseclass.extend(api);

return api;
