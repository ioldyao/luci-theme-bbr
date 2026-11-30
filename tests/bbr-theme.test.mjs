import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/*
 * The bbr pages are ordinary LuCI views, so the dispatcher mounts them under
 * whichever theme is active. These tests cover the guard that hands the
 * browser over to the active theme instead of rendering an unstyled page.
 */

const src = readFileSync(new URL('../htdocs/luci-static/resources/bbr-theme.js', import.meta.url), 'utf8');
const theme = new Function(src)();
const tree = JSON.parse(readFileSync(new URL('./fixtures/menu-tree.json', import.meta.url), 'utf8'));

/* A context that records where the browser was sent. */
function context(menu = tree) {
	const calls = { fetched: [], replaced: [] };

	return {
		calls,
		url: (...parts) => '/cgi-bin/luci/' + parts.join('/'),
		fetch(url) {
			calls.fetched.push(url);

			return Promise.resolve({
				ok: true,
				json: () => Promise.resolve(menu)
			});
		},
		replace(url) {
			calls.replaced.push(url);
		}
	};
}

test('the theme name is the last segment of the media directory', () => {
	assert.equal(theme.themeOf('/luci-static/vantage'), 'vantage');
	assert.equal(theme.themeOf('/luci-static/bbr'), 'bbr');
	assert.equal(theme.themeOf('bbr'), 'bbr');
	assert.equal(theme.themeOf(''), null);
	assert.equal(theme.themeOf(undefined), null);
});

test('the page belongs to the bbr theme only under the bbr media directory', () => {
	assert.equal(theme.ownsPage({ media: '/luci-static/bbr' }), true);
	assert.equal(theme.ownsPage({ media: '/luci-static/vantage' }), false);
	assert.equal(theme.ownsPage({}), true);
	assert.equal(theme.ownsPage(null), true);
});

test('the landing page is the first admin level view that is not ours', () => {
	assert.deepEqual(theme.landing(tree), [ 'admin', 'dashboard' ]);
});

test('the landing page skips entries without a view and unsatisfied ones', () => {
	const menu = {
		children: {
			admin: {
				children: {
					bbr: { order: 0, action: { type: 'firstchild' } },
					hidden: { order: 1, satisfied: false, action: { type: 'view', path: 'x/y' } },
					section: { order: 2, action: { type: 'firstchild' } },
					view: { order: 3, action: { type: 'view', path: 'x/z' } }
				}
			}
		}
	};

	assert.deepEqual(theme.landing(menu), [ 'admin', 'view' ]);
});

test('the landing page falls back to the LuCI overview', () => {
	assert.deepEqual(theme.landing(null), [ 'admin', 'status', 'overview' ]);
	assert.deepEqual(theme.landing({ children: { admin: { children: {} } } }), [ 'admin', 'status', 'overview' ]);
});

test('a page the bbr theme owns is not handed over', () => {
	const ctx = context();

	assert.equal(theme.stepAside({ media: '/luci-static/bbr' }, ctx), null);
	assert.deepEqual(ctx.calls.replaced, []);
});

test('a page under another theme is handed over to that theme', async () => {
	const ctx = context();

	const aside = theme.stepAside({ media: '/luci-static/vantage' }, ctx);

	assert.notEqual(aside, null);
	assert.deepEqual(ctx.calls.fetched, [ '/cgi-bin/luci/admin/menu' ]);

	/* The hand-off must not settle: the dispatcher would render the page a
	 * second time into a document that is on its way out. */
	let settled = false;

	aside.then(() => { settled = true; }, () => { settled = true; });

	await new Promise(resolve => setTimeout(resolve, 10));

	assert.equal(settled, false);
	assert.deepEqual(ctx.calls.replaced, [ '/cgi-bin/luci/admin/dashboard' ]);
});

test('a hand-off survives a menu that cannot be read', async () => {
	const ctx = context();

	ctx.fetch = () => Promise.reject(new Error('offline'));

	const aside = theme.stepAside({ media: '/luci-static/vantage' }, ctx);

	await new Promise(resolve => setTimeout(resolve, 10));

	assert.deepEqual(ctx.calls.replaced, [ '/cgi-bin/luci/admin/status/overview' ]);
	assert.notEqual(aside, null);
});

test('the browser wrapper leaves a page the bbr theme owns alone', () => {
	assert.equal(theme.stepAsideFrom({ env: { media: '/luci-static/bbr' }, url: () => '/' }), null);
	assert.equal(theme.stepAsideFrom(null), null);
});
