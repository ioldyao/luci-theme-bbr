import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/* LuCI's loader evaluates a module file as a function body ending in a
 * `return`; do the same here so the shell can be imported without a DOM. */
const src = readFileSync(new URL('../htdocs/luci-static/resources/bbr-shell.js', import.meta.url), 'utf8');
const shellApi = new Function(src)();
const {
	normalizeRequestPath,
	isAdminRootPath,
	findMenuNode,
	bbrActionAvailable,
	handleRootRedirect
} = shellApi;

const SCRIPTNAME = '/cgi-bin/luci';

test('normalizes a request path below the CGI scriptname', () => {
	assert.equal(normalizeRequestPath('/cgi-bin/luci/admin/network/network', SCRIPTNAME), 'admin/network/network');
	assert.equal(normalizeRequestPath('/cgi-bin/luci/admin/', SCRIPTNAME), 'admin');
	assert.equal(normalizeRequestPath('/cgi-bin/luci', SCRIPTNAME), null);
});

test('normalization only strips the scriptname on an exact boundary', () => {
	assert.equal(normalizeRequestPath('/cgi-bin/luciX/admin', SCRIPTNAME), null);
	assert.equal(normalizeRequestPath('/other/admin', SCRIPTNAME), null);
});

test('normalization rejects dot segments and malformed escapes', () => {
	assert.equal(normalizeRequestPath('/cgi-bin/luci/admin/../admin', SCRIPTNAME), null);
	assert.equal(normalizeRequestPath('/cgi-bin/luci/admin/./network', SCRIPTNAME), null);
	assert.equal(normalizeRequestPath('/cgi-bin/luci/admin/%2e%2e/admin', SCRIPTNAME), null);
	assert.equal(normalizeRequestPath('/cgi-bin/luci/admin/%zz', SCRIPTNAME), null);
	assert.equal(normalizeRequestPath('/cgi-bin/luci//admin', SCRIPTNAME), null);
});

test('a trailing slash is the same route, an empty segment is not', () => {
	assert.equal(normalizeRequestPath('/cgi-bin/luci/admin/', SCRIPTNAME), 'admin');
	assert.equal(normalizeRequestPath('/cgi-bin/luci/admin/network/network/', SCRIPTNAME), 'admin/network/network');
});

test('the admin root and the bare dispatcher root qualify for the landing redirect', () => {
	assert.equal(isAdminRootPath('/cgi-bin/luci/admin', SCRIPTNAME), true);
	assert.equal(isAdminRootPath('/cgi-bin/luci/admin/', SCRIPTNAME), true);
	assert.equal(isAdminRootPath('/cgi-bin/luci/admin?x=1', SCRIPTNAME), true);
	/* www/index.html meta-refreshes to the bare root; it is a landing too. */
	assert.equal(isAdminRootPath('/cgi-bin/luci', SCRIPTNAME), true);
	assert.equal(isAdminRootPath('/cgi-bin/luci/', SCRIPTNAME), true);
	assert.equal(isAdminRootPath('/cgi-bin/luci?x=1', SCRIPTNAME), true);
});

test('a deeper page or a bookmark is never redirected', () => {
	assert.equal(isAdminRootPath('/cgi-bin/luci/admin/network/network', SCRIPTNAME), false);
	assert.equal(isAdminRootPath('/cgi-bin/luci/admin/bbr', SCRIPTNAME), false);
	assert.equal(isAdminRootPath('/cgi-bin/luci/administrator', SCRIPTNAME), false);
	assert.equal(isAdminRootPath('/cgi-bin/luci/admin/../admin', SCRIPTNAME), false);
});

/* Minimal browser doubles for the redirect helper. */
function makeEnv(pathname, menu) {
	const calls = { replace: [], assign: [], refresh: [], navigate: [] };

	const env = {
		calls,
		menu,
		L: {
			env: { scriptname: SCRIPTNAME },
			url: (path) => SCRIPTNAME + '/' + path
		},
		location: {
			pathname,
			replace: (target) => calls.replace.push(target),
			assign: (target) => calls.assign.push(target)
		},
		log: () => {}
	};

	return env;
}

/* The part of the server menu tree the landing probe looks at. */
function menuTree(node) {
	return {
		children: {
			admin: {
				children: {
					bbr: node || {
						satisfied: true,
						title: 'BBR',
						action: { type: 'firstchild' },
						children: {
							dashboard: { satisfied: true, title: 'Dashboard', action: { type: 'view', path: 'bbr/dashboard' } },
							clients: { satisfied: true, title: 'Clients', action: { type: 'view', path: 'bbr/clients' } }
						}
					}
				}
			}
		}
	};
}

test('findMenuNode walks the menu tree by route path', () => {
	const tree = menuTree();

	assert.equal(findMenuNode(tree, 'admin/bbr').title, 'BBR');
	assert.equal(findMenuNode(tree, 'admin/missing'), null);
	assert.equal(findMenuNode(tree, 'admin/bbr/extra'), null);
	assert.equal(findMenuNode(null, 'admin/bbr'), null);
});

test('the bbr action is only available when the server offers it', () => {
	assert.equal(bbrActionAvailable(menuTree()), true);
	assert.equal(bbrActionAvailable(menuTree({ satisfied: false })), false);
	assert.equal(bbrActionAvailable(menuTree({ satisfied: true })), false);
	assert.equal(bbrActionAvailable(menuTree({
		satisfied: true,
		action: { type: 'view', path: 'bbr/other' }
	})), false);
	assert.equal(bbrActionAvailable(menuTree({
		satisfied: true,
		action: { type: 'cbi', path: 'bbr/dashboard' }
	})), false);
	assert.equal(bbrActionAvailable(null), false);

	/* A section without a dashboard page cannot be landed on. */
	const withoutDashboard = menuTree({
		satisfied: true,
		title: 'BBR',
		action: { type: 'firstchild' },
		children: { clients: { satisfied: true, title: 'Clients', action: { type: 'view', path: 'bbr/clients' } } }
	});
	assert.equal(bbrActionAvailable(withoutDashboard), false);
});

test('an unsatisfied ancestor blocks the bbr action even when the leaf is satisfied', () => {
	const blocked = menuTree();
	blocked.children.admin.satisfied = false;

	assert.equal(bbrActionAvailable(blocked), false);

	/* The leaf alone is still satisfied, proving the ancestor is what blocks it. */
	assert.equal(findMenuNode(blocked, 'admin/bbr').satisfied, true);

	const missingAdmin = { children: { other: { satisfied: true } } };
	assert.equal(bbrActionAvailable(missingAdmin), false);
});

test('the admin root is replaced with a full-page bbr navigation', async () => {
	const env = makeEnv('/cgi-bin/luci/admin', menuTree());
	const shell = { refresh: (path, options) => env.calls.refresh.push([ path, options ]) };
	const router = { navigate: (url) => env.calls.navigate.push(url) };

	assert.equal(await handleRootRedirect(env, shell, router), true);
	assert.deepEqual(env.calls.replace, [ SCRIPTNAME + '/admin/bbr/dashboard' ]);
	assert.deepEqual(env.calls.navigate, [], 'the redirect never mounts the SPA');
	/* A full-page replace renders the bbr server-side; nothing to refresh. */
	assert.deepEqual(env.calls.refresh, []);
	assert.deepEqual(env.calls.assign, []);
});

test('the bare dispatcher root is also replaced', async () => {
	const env = makeEnv('/cgi-bin/luci', menuTree());
	const shell = { refresh: () => env.calls.refresh.push('refresh') };
	const router = { navigate: (url) => env.calls.navigate.push(url) };

	assert.equal(await handleRootRedirect(env, shell, router), true);
	assert.deepEqual(env.calls.replace, [ SCRIPTNAME + '/admin/bbr/dashboard' ]);
	assert.deepEqual(env.calls.navigate, []);
});

test('a deeper page is left untouched', async () => {
	const env = makeEnv('/cgi-bin/luci/admin/network/network', menuTree());
	const shell = { refresh: () => env.calls.refresh.push('refresh') };
	const router = { navigate: (url) => env.calls.navigate.push(url) };

	assert.equal(await handleRootRedirect(env, shell, router), false);
	assert.deepEqual(env.calls.replace, []);
	assert.deepEqual(env.calls.navigate, []);
	assert.deepEqual(env.calls.refresh, []);
});

test('the landing redirect does not need the router', async () => {
	const env = makeEnv('/cgi-bin/luci/admin', menuTree());
	const shell = { refresh: () => env.calls.refresh.push('refresh') };

	assert.equal(await handleRootRedirect(env, shell, null), true);
	assert.deepEqual(env.calls.replace, [ SCRIPTNAME + '/admin/bbr/dashboard' ]);
	assert.deepEqual(env.calls.navigate, []);
});

test('an action the server does not offer leaves URL and page untouched', async () => {
	const env = makeEnv('/cgi-bin/luci/admin', { children: { admin: { children: {} } } });
	const shell = { refresh: () => env.calls.refresh.push('refresh') };
	const router = { navigate: (url) => env.calls.navigate.push(url) };

	assert.equal(await handleRootRedirect(env, shell, router), false);
	assert.deepEqual(env.calls.replace, []);
	assert.deepEqual(env.calls.navigate, []);
	assert.deepEqual(env.calls.refresh, []);
});

test('an ACL filtered bbr action leaves URL and page untouched', async () => {
	const env = makeEnv('/cgi-bin/luci/admin', menuTree({ satisfied: false }));
	const shell = { refresh: () => env.calls.refresh.push('refresh') };
	const router = { navigate: (url) => env.calls.navigate.push(url) };

	assert.equal(await handleRootRedirect(env, shell, router), false);
	assert.deepEqual(env.calls.replace, []);
	assert.deepEqual(env.calls.navigate, []);
});

test('an unsatisfied ancestor leaves URL and page untouched', async () => {
	const blocked = menuTree();
	blocked.children.admin.satisfied = false;

	const env = makeEnv('/cgi-bin/luci/admin', blocked);
	const shell = { refresh: () => env.calls.refresh.push('refresh') };

	assert.equal(await handleRootRedirect(env, shell, null), false);
	assert.deepEqual(env.calls.replace, []);
	assert.deepEqual(env.calls.navigate, []);
});

test('without a menu tree the admin root stays a full page', async () => {
	const env = makeEnv('/cgi-bin/luci/admin', null);
	const shell = { refresh: () => env.calls.refresh.push('refresh') };
	const router = { navigate: (url) => env.calls.navigate.push(url) };

	assert.equal(await handleRootRedirect(env, shell, router), false);
	assert.deepEqual(env.calls.replace, []);
	assert.deepEqual(env.calls.navigate, []);
});

test('the footer boots lifecycle, shell and router in order and only once', () => {
	const footer = readFileSync(new URL('../ucode/template/themes/bbr/footer.ut', import.meta.url), 'utf8');
	const order = [ 'bbr-lifecycle', 'bbr-shell', 'bbr-router' ].map(name => footer.indexOf(`'${name}'`));

	assert.ok(order.every(index => index !== -1), 'the footer must load every boot module');
	assert.deepEqual(order, [ ...order ].sort((a, b) => a - b), 'the boot order must be lifecycle, shell, router');
	assert.match(footer, /bbrBootStarted/);
	assert.match(footer, /luci-loaded/);
});

test('the footer catches a failing landing redirect', () => {
	const footer = readFileSync(new URL('../ucode/template/themes/bbr/footer.ut', import.meta.url), 'utf8');

	assert.match(footer, /handleRootRedirect/, 'the footer applies the landing redirect');
	assert.match(footer, /\.catch\(function\(error\)/, 'the asynchronous redirect must not reject unnoticed');
	assert.match(footer, /landing redirect failed/);
});

test('the login page never starts the shell, the router or the dashboard', () => {
	const footer = readFileSync(new URL('../ucode/template/themes/bbr/footer.ut', import.meta.url), 'utf8');
	const guarded = footer.slice(footer.indexOf('{% if (!blank_page): %}'), footer.indexOf('{% endif %}'));

	assert.ok(guarded.includes('bbr-shell'));
	assert.ok(!footer.slice(0, footer.indexOf('{% if (!blank_page): %}')).includes('bbr-shell'));
});

test('the shell hands focus to the main region after a navigation', () => {
	assert.match(src, /focusMainRegion/);
	assert.match(src, /options\.focus\s*!==\s*false/, 'the focus handoff stays under the caller\'s control');
});

test('the domain tabs own an accessible overflow menu', () => {
	assert.match(src, /bbr-domains-more/);
	assert.match(src, /bbr-domains-overflow/);
	assert.match(src, /'aria-haspopup':\s*'true'/);
	assert.match(src, /'aria-expanded':\s*'false'/);
	assert.match(src, /'aria-controls':\s*'bbr-domains-overflow'/);
	assert.match(src, /ev\.key === 'Escape'/, 'the overflow menu closes on Escape');
	assert.match(src, /closeDomainsMenu\(true\)/, 'the focus returns to the overflow button');
});

test('the colour scheme can be switched by hand and is remembered', () => {
	assert.match(src, /bbr-darkmode/);
	assert.match(src, /'aria-pressed'/);
	assert.match(src, /localStorage\.setItem/);
	assert.match(src, /data-darkmode/);
});

test('the stylesheet keeps the domain tabs reachable and the focus visible', () => {
	const css = readFileSync(new URL('../htdocs/luci-static/bbr/cascade.css', import.meta.url), 'utf8');

	assert.match(css, /#bbr-domains\s*\{[^}]*overflow-x:\s*auto/, 'the domain tabs must scroll instead of clipping');
	assert.match(css, /:focus-visible\s*\{[^}]*outline:/, 'the focus indicator must stay visible');
	assert.match(css, /#bbr-domains button\[aria-current\]/, 'the selected domain button must be marked');
	assert.match(css, /prefers-reduced-motion/, 'reduced motion must be honoured');
	assert.match(css, /prefers-color-scheme:\s*dark/, 'a dark palette must be provided');
	assert.match(css, /\.bbr-domains-overflow/, 'the overflow menu must be styled');
	assert.match(css, /\.bbr-darkmode/, 'the colour scheme switch must be styled');
});

test('the manual colour scheme wins over the media query', () => {
	const css = readFileSync(new URL('../htdocs/luci-static/bbr/cascade.css', import.meta.url), 'utf8');
	const media = css.indexOf('prefers-color-scheme: dark');
	const forced = css.indexOf(':root[data-darkmode="true"]');

	assert.ok(media !== -1 && forced !== -1, 'both colour scheme rules must exist');
	assert.ok(forced > media, 'the attribute rule must come after the media query');
	assert.match(css, /:root\[data-darkmode="false"\]/);
});

test('the dashboard offers a page heading for the focus handoff', () => {
	const dashboard = readFileSync(new URL('../htdocs/luci-static/resources/view/bbr/dashboard.js', import.meta.url), 'utf8');

	assert.match(dashboard, /E\('h1'/);
});

test('the header applies the stored colour scheme before the first paint', () => {
	const header = readFileSync(new URL('../ucode/template/themes/bbr/header.ut', import.meta.url), 'utf8');

	assert.match(header, /bbr-theme-darkmode/);
	assert.match(header, /data-darkmode/);
	assert.match(header, /localStorage\.getItem/);
});
