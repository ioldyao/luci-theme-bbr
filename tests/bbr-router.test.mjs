import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../htdocs/luci-static/resources/bbr-router.js', import.meta.url), 'utf8');

/*
 * Every runtime test needs its own module instance: the router keeps the
 * installed listener set in module state, so a shared instance would leak
 * state between the tests.
 */
const loadRouter = () => new Function(src)();
const routerApi = loadRouter();
const origin = 'https://router.test';
const env = { location: new URL('/cgi-bin/luci/admin/bbr', origin), scriptname: '/cgi-bin/luci' };

function click(overrides = {}) {
  return {
    button: 0, defaultPrevented: false, ctrlKey: false, metaKey: false,
    shiftKey: false, altKey: false, ...overrides
  };
}

function anchor(href, overrides = {}) {
  const url = new URL(href, env.location.href);
  const link = {
    href: url.href, target: '', download: false,
    hasAttribute(name) {
      if (name === 'download')
        return this.download !== false && this.download != null;
      return !!this[name];
    }
  };
  return Object.assign(link, overrides);
}

/* --- Route eligibility --------------------------------------------------- */

test('isThemeRoute uses an explicit own-property registry, not prefix matching', () => {
  assert.equal(routerApi.isThemeRoute('bbr/dashboard'), true);
  assert.equal(routerApi.isThemeRoute('bbr/dashboard/more'), false);
  assert.equal(routerApi.isThemeRoute('bbr'), false);
  assert.equal(routerApi.isThemeRoute('admin'), false);
  assert.equal(routerApi.isThemeRoute('admin/bbr'), false);
  assert.equal(routerApi.isThemeRoute('toString'), false);
  assert.equal(routerApi.isThemeRoute('__proto__'), false);
});

test('resolver strips the exact scriptname and preserves query and hash', () => {
  const resolved = routerApi.resolveRoute('/cgi-bin/luci/admin/bbr?x=1#top', env);

  assert.equal(resolved.path, 'admin/bbr');
  assert.equal(resolved.actionPath, 'bbr/dashboard');
  assert.equal(resolved.url.search, '?x=1');
  assert.equal(resolved.url.hash, '#top');
  assert.equal(resolved.url.origin, origin);
});

test('the clients page is a theme route next to the dashboard', () => {
  assert.equal(routerApi.isThemeRoute('bbr/clients'), true);
  assert.equal(routerApi.isThemeRoute('bbr/clients/more'), false);

  const clients = routerApi.resolveRoute('/cgi-bin/luci/admin/bbr/clients', env);
  assert.equal(clients.path, 'admin/bbr/clients');
  assert.equal(clients.actionPath, 'bbr/clients');

  const dashboard = routerApi.resolveRoute('/cgi-bin/luci/admin/bbr/dashboard', env);
  assert.equal(dashboard.actionPath, 'bbr/dashboard');
});

test('resolver accepts the direct scriptname route shape', () => {
  const resolved = routerApi.resolveRoute('/cgi-bin/luci/bbr/dashboard', env);

  assert.equal(resolved.path, 'bbr/dashboard');
  assert.equal(resolved.actionPath, 'bbr/dashboard');
});

test('resolver rejects the admin root, scriptname boundary confusion and foreign origins', () => {
  assert.equal(routerApi.resolveRoute('/cgi-bin/luci/admin', env), null);
  assert.equal(routerApi.resolveRoute('/cgi-bin/luci/admin/', env), null);
  assert.equal(routerApi.resolveRoute('/cgi-bin/luci', env), null);
  assert.equal(routerApi.resolveRoute('/cgi-bin/luci/', env), null);
  assert.equal(routerApi.resolveRoute('/cgi-bin/lucix/admin/bbr', env), null);
  assert.equal(routerApi.resolveRoute('/cgi-bin/luci/administrator/bbr', env), null);
  assert.equal(routerApi.resolveRoute('/other/admin/bbr', env), null);
  assert.equal(routerApi.resolveRoute('https://elsewhere.test/cgi-bin/luci/admin/bbr', env), null);
});

test('resolver rejects unsafe schemes and encoded dot segments', () => {
  for (const value of [
    'javascript:alert(1)',
    'data:text/html,hi',
    '/cgi-bin/luci/%2e%2e/admin/bbr',
    '/cgi-bin/luci/%2E/admin/bbr',
    '/cgi-bin/luci/%2e%2e%2fadmin/bbr',
    '/cgi-bin/luci/%ZZ/bbr/dashboard'
  ])
    assert.equal(routerApi.resolveRoute(value, env), null, value);
});

test('every app route resolves to null and is never intercepted', () => {
  const paths = [
    'admin/status/overview', 'admin/network/network', 'admin/system/flash',
    'admin/uci/changes', 'admin/ubus', 'admin/logout', 'admin/translations'
  ];

  for (const path of paths) {
    const event = click();
    const link = anchor(`/cgi-bin/luci/${path}`);
    const resolved = routerApi.resolveRoute(link.href, env);

    assert.equal(resolved, null, path);
    assert.equal(routerApi.shouldInterceptClick(event, link, resolved), false, path);
    assert.equal(event.defaultPrevented, false, path);
  }
});

/* --- Click interception -------------------------------------------------- */

test('interception requires a plain left click on a same-origin eligible anchor', () => {
  const href = '/cgi-bin/luci/admin/bbr';
  const resolved = routerApi.resolveRoute(href, env);

  assert.equal(routerApi.shouldInterceptClick(click(), anchor(href), resolved), true);

  for (const event of [
    click({ button: 1 }),
    click({ defaultPrevented: true }),
    click({ ctrlKey: true }),
    click({ metaKey: true }),
    click({ shiftKey: true }),
    click({ altKey: true })
  ])
    assert.equal(routerApi.shouldInterceptClick(event, anchor(href), resolved), false);

  assert.equal(routerApi.shouldInterceptClick(click(), anchor(href, { target: '_blank' }), resolved), false);
  assert.equal(routerApi.shouldInterceptClick(click(), anchor(href, { download: true }), resolved), false);
  assert.equal(routerApi.shouldInterceptClick(click(), anchor('https://elsewhere.test/cgi-bin/luci/admin/bbr'), resolved), false);
  assert.equal(routerApi.shouldInterceptClick(click(), anchor(href), null), false);
});

/* --- Runtime hook installation ------------------------------------------ */

test('startRouter is a no-op without an injected document and window', () => {
  const router = loadRouter();
  assert.equal(router.startRouter({}, {}, { location: env.location, scriptname: env.scriptname }), null);
});

/* --- Navigation lifecycle and cached view remount ------------------------ */

/*
 * Injected loader stub mirroring LuCI's caching semantics:
 *  - the first require constructs the view and renders it into #view;
 *  - later requires return the cached instance without touching the DOM.
 */
function createRuntime(options = {}) {
  const router = loadRouter();
  const calls = [];
  const timers = new Map();
  let constructed = 0;
  let cached = null;
  let firstRequire = !options.preloaded;
  let nextTimer = 1;
  let fakeNow = 0;

  const mount = {
    firstChild: { id: 'initial', className: '' },
    childNodes: [],
    syncChildren() { this.childNodes = this.firstChild ? [ this.firstChild ] : []; },
    replaceChildren(...children) {
      this.firstChild = children.length ? children[0] : null;
      this.syncChildren();
      calls.push([ 'clear' ]);
    },
    appendChild(child) {
      this.firstChild = child;
      this.syncChildren();
      return child;
    },
    contains(node) {
      return this.firstChild === node;
    }
  };

  function paint() {
    mount.replaceChildren({ id: 'rendered', nodeType: 1, className: 'bbr-dashboard' });
  }

  function View() {
    constructed++;
    calls.push([ 'construct', mount.firstChild && mount.firstChild.id ]);

    /* The real LuCI View constructor replaces #view content synchronously. */
    if (!options.noPaint)
      paint();
  }

  const pendingRequires = [];

  const L = {
    require(name) {
      calls.push([ 'require', name ]);

      if (options.manualRequire) {
        /* The loader stays pending until the test resolves it. */
        return new Promise((resolve, reject) => {
          pendingRequires.push({ resolve, reject });
        });
      }

      if (!firstRequire)
        return Promise.resolve(cached);

      firstRequire = false;
      cached = new View();

      return Promise.resolve(cached);
    }
  };

  const lifecycle = {
    active: null,
    next: 1,
    ended: new Set(),
    beginGeneration(kind) {
      const id = this.next++;

      calls.push([ 'begin', kind, id ]);
      this.active = id;

      return id;
    },
    endGeneration(id) {
      calls.push([ 'end', id ]);
      this.ended.add(id);

      if (this.active === id) {
        this.active = null;
        /* Ending the generation clears its timers. */
        for (const [ timer, record ] of timers)
          if (record.generation === id)
            timers.delete(timer);
      }
    },
    isCurrent(id) {
      return id != null && !this.ended.has(id) && this.active === id;
    },
    setIntervalIn(fn, ms, gen) {
      const id = nextTimer++;
      const generation = gen !== undefined ? gen : this.active;

      timers.set(id, { fn, ms, generation });
      calls.push([ 'interval', ms, generation ]);

      return id;
    }
  };

  const location = {
    href: new URL('/cgi-bin/luci/admin/status/overview', origin).href,
    origin: origin,
    assign(url) { calls.push([ 'assign', url ]); }
  };

  const history = {
    pushState(_state, _title, url) {
      location.href = new URL(url, location.href).href;
      calls.push([ 'push' ]);
    },
    replaceState(_state, _title, url) {
      location.href = new URL(url, location.href).href;
      calls.push([ 'replace' ]);
    }
  };

  const win = {
    location,
    history,
    clearInterval(id) { timers.delete(id); calls.push([ 'clear-interval', id ]); },
    addEventListener(type, fn) { calls.push([ 'listen', type, fn ]); },
    removeEventListener(type, fn) { calls.push([ 'unlisten', type, fn ]); }
  };
  let errorBanner = !!options.errorBanner;
  const doc = {
    getElementById(id) { return id === 'view' ? mount : null; },
    querySelector(selector) { return errorBanner ? { id: 'error-banner', selector } : null; },
    createElement() { return { id: 'spinner', nodeType: 1, className: 'spinning', textContent: '' }; },
    addEventListener(type, fn) { calls.push([ 'listen', type, fn ]); },
    removeEventListener(type, fn) { calls.push([ 'unlisten', type, fn ]); }
  };

  const shellApi = {
    refresh(path) { calls.push([ 'refresh', path ]); },
    setProgress(active) { calls.push([ 'progress', !!active ]); }
  };

  /* Simulate a view already instantiated by the dispatcher on a direct load. */
  if (options.preloaded) {
    cached = new View();
    mount.firstChild = { id: 'rendered' };
  }

  const runtime = router.startRouter(shellApi, lifecycle, {
    window: win, document: doc, location, history, L, scriptname: '/cgi-bin/luci',
    now: () => fakeNow,
    paintTimeout: options.paintTimeout !== undefined ? options.paintTimeout : 1000,
    paintInterval: options.paintInterval !== undefined ? options.paintInterval : 100
  });

  return {
    router, runtime, calls, mount, lifecycle, L, timers, location, history,
    constructed: () => constructed,
    pendingRequires,
    setErrorBanner(value) { errorBanner = value; },
    advance(ms) { fakeNow += ms; },
    tick() { for (const record of Array.from(timers.values())) record.fn(); },
    listener(type) {
      const entry = calls.find(call => call[0] === 'listen' && call[1] === type);
      return entry ? entry[2] : null;
    }
  };
}

const flush = () => new Promise(resolve => setImmediate(resolve));
const assigns = state => state.calls.filter(call => call[0] === 'assign');
const progressCalls = state => state.calls.filter(call => call[0] === 'progress').map(call => call[1]);

test('first navigation lets L.require construct once; cached navigation remounts exactly once', async () => {
  const state = createRuntime();

  await state.runtime.navigate('/cgi-bin/luci/admin/bbr');
  assert.equal(state.constructed(), 1, 'first require owns the single construction');
  assert.equal(state.mount.firstChild.id, 'rendered');

  await state.runtime.navigate('/cgi-bin/luci/admin/bbr?again=1');
  assert.equal(state.constructed(), 2, 'the cached instance is reconstructed exactly once');

  const constructs = state.calls.filter(call => call[0] === 'construct');
  assert.equal(constructs.length, 2);

  /* On the cached remount the constructor ran against an already cleared
   * mount: the previously rendered node is gone and only the router's
   * loading marker remains. */
  assert.equal(constructs[1][1], 'spinner');
  assert.notEqual(constructs[1][1], 'rendered');
  assert.ok(state.calls.some(call => call[0] === 'clear'));
});

test('a preloaded view is reconstructed on the router first navigation', async () => {
  const state = createRuntime({ preloaded: true });

  assert.equal(state.constructed(), 1);
  await state.runtime.navigate('/cgi-bin/luci/admin/bbr');
  assert.equal(state.constructed(), 2);
  assert.equal(state.mount.firstChild.id, 'rendered');
});

test('navigation ends the previous view generation, begins the next, then clears the mount and instantiates', async () => {
  const state = createRuntime();

  await state.runtime.navigate('/cgi-bin/luci/admin/bbr');
  await state.runtime.navigate('/cgi-bin/luci/admin/bbr');

  const indexOf = (predicate, from = 0) => state.calls.findIndex((call, index) => index >= from && predicate(call));
  const end = indexOf(call => call[0] === 'end');
  const begin = indexOf(call => call[0] === 'begin', end);
  const clear = indexOf(call => call[0] === 'clear', begin);
  const construct = indexOf(call => call[0] === 'construct', clear);
  const refresh = indexOf(call => call[0] === 'refresh', construct);

  assert.ok(end >= 0 && end < begin, 'the previous generation ends before the next one begins');
  assert.ok(begin < clear, 'the new generation is established before the mount is cleared');
  assert.ok(clear < construct, 'the mount is cleared before the view is constructed');
  assert.ok(construct < refresh, 'the shell refreshes after the mount');
});

test('a render error that LuCI surfaced does not trigger a reload loop', async () => {
  const state = createRuntime({ noPaint: true });

  const pending = state.runtime.navigate('/cgi-bin/luci/admin/bbr');
  await flush();

  /* LuCI's own error handler shows the error in #maincontent; the mount
   * itself never paints. */
  state.setErrorBanner(true);
  state.advance(5000);
  state.tick();

  assert.equal(await pending, true, 'the surfaced error counts as a result');
  assert.equal(assigns(state).length, 0, 'the page is not reloaded');
});

test('a mount that never paints times out and falls back exactly once', async () => {
  const state = createRuntime({ noPaint: true, paintTimeout: 1000 });

  const pending = state.runtime.navigate('/cgi-bin/luci/admin/bbr');
  await flush();

  /* Before the timeout the mount is still pending and no fallback happened. */
  state.tick();
  assert.equal(assigns(state).length, 0);

  state.advance(1000);
  state.tick();
  await flush();

  assert.equal(await pending, false, 'a mount that never paints is not a success');
  assert.equal(assigns(state).length, 1, 'the fallback navigates exactly once');
  assert.equal(assigns(state)[0][1], new URL('/cgi-bin/luci/admin/bbr', origin).href);
});

test('a mount that paints reports success and never falls back', async () => {
  const state = createRuntime();

  const pending = state.runtime.navigate('/cgi-bin/luci/admin/bbr');
  await flush();

  state.tick();
  state.advance(5000);
  state.tick();

  assert.equal(await pending, true);
  assert.equal(assigns(state).length, 0);
  assert.ok(state.calls.some(call => call[0] === 'refresh' && call[1] === 'admin/bbr'));
});

test('the navigation progress bar is shown on begin and hidden when settled', async () => {
  const state = createRuntime();

  const pending = state.runtime.navigate('/cgi-bin/luci/admin/bbr');

  /* The bar is revealed synchronously, before the view module loads. */
  assert.deepEqual(progressCalls(state), [ true ]);

  await flush();
  state.tick();
  assert.equal(await pending, true);

  assert.deepEqual(progressCalls(state), [ true, false ],
    'the bar is hidden exactly once when the mount settled');
});

test('the navigation progress bar is hidden when a mount falls back', async () => {
  const state = createRuntime();
  state.L.require = () => Promise.reject(new Error('module missing'));

  const result = await state.runtime.navigate('/cgi-bin/luci/admin/bbr');

  assert.equal(result, false);
  assert.deepEqual(progressCalls(state), [ true, false ]);
});

test('the navigation progress bar is hidden when the mount was superseded', async () => {
  const state = createRuntime({ manualRequire: true });

  const navA = state.runtime.navigate('/cgi-bin/luci/admin/bbr?nav=A');
  await flush();
  const navB = state.runtime.navigate('/cgi-bin/luci/admin/bbr?nav=B');
  await flush();

  /* The stale navigation settles first and hides its own bar. */
  state.pendingRequires[0].resolve({ constructor: function StaleView() {} });
  await flush();

  state.pendingRequires[1].resolve({ constructor: function CurrentView() {
    state.mount.replaceChildren({ id: 'rendered', nodeType: 1, className: 'bbr-dashboard' });
  } });
  await flush();
  state.tick();

  await navA;
  await navB;

  /* A superseded navigation never owns the bar; only the current mount hides it. */
  assert.deepEqual(progressCalls(state), [ true, true, false ]);
});

test('the watchdog timer is released through the window, not left running', async () => {
  const state = createRuntime({ noPaint: true });

  state.runtime.navigate('/cgi-bin/luci/admin/bbr');
  await flush();

  assert.equal(state.timers.size, 1, 'the watchdog is registered with the lifecycle');

  state.advance(1000);
  state.tick();
  await flush();

  assert.equal(state.timers.size, 0, 'the watchdog is cancelled once it settled');
});

test('a throwing constructor falls back exactly once', async () => {
  const state = createRuntime();

  state.L.require = () => Promise.resolve({
    constructor() { throw new Error('constructor exploded'); }
  });

  const pending = state.runtime.navigate('/cgi-bin/luci/admin/bbr');

  assert.equal(await pending, false);
  assert.equal(assigns(state).length, 1);
  assert.equal(assigns(state)[0][1], new URL('/cgi-bin/luci/admin/bbr', origin).href);
});

test('a rejected require falls back exactly once', async () => {
  const state = createRuntime();

  state.L.require = () => Promise.reject(new Error('module missing'));

  const pending = state.runtime.navigate('/cgi-bin/luci/admin/bbr');

  assert.equal(await pending, false);
  assert.equal(assigns(state).length, 1);
});

test('a superseded first navigation does not construct or affect the newer route', async () => {
  const state = createRuntime({ manualRequire: true });

  const navA = state.runtime.navigate('/cgi-bin/luci/admin/bbr?nav=A');
  await flush();
  const generationA = state.lifecycle.active;

  const navB = state.runtime.navigate('/cgi-bin/luci/admin/bbr?nav=B');
  await flush();
  const generationB = state.lifecycle.active;

  assert.notEqual(generationA, generationB);
  assert.equal(state.lifecycle.isCurrent(generationA), false);
  assert.equal(state.pendingRequires.length, 2);

  /* Resolve A after B owns the active generation. */
  state.pendingRequires[0].resolve({ constructor: function StaleView() {
    state.calls.push([ 'stale-construct' ]);
  } });
  await flush();

  assert.equal(await navA, false);
  assert.equal(state.calls.some(call => call[0] === 'stale-construct'), false);
  assert.equal(state.calls.some(call => call[0] === 'refresh' && call[1] === 'admin/bbr'), false);
  assert.equal(assigns(state).length, 0);

  /* B may proceed normally. */
  state.pendingRequires[1].resolve({ constructor: function CurrentView() {
    state.calls.push([ 'current-construct' ]);
    state.mount.replaceChildren({ id: 'rendered', nodeType: 1, className: 'bbr-dashboard' });
  } });
  await flush();
  state.tick();

  assert.equal(await navB, true);
  assert.equal(state.calls.some(call => call[0] === 'current-construct'), true);
  assert.ok(state.calls.some(call => call[0] === 'refresh' && call[1] === 'admin/bbr'));
  assert.equal(assigns(state).length, 0);
});

test('a superseded cached revisit does not construct the stale view', async () => {
  const state = createRuntime({ preloaded: true, manualRequire: true });

  const navA = state.runtime.navigate('/cgi-bin/luci/admin/bbr?nav=A');
  await flush();
  const constructorCount = state.constructed();

  const navB = state.runtime.navigate('/cgi-bin/luci/admin/bbr?nav=B');
  await flush();

  state.pendingRequires[0].resolve({ constructor: function StaleView() {
    state.calls.push([ 'stale-revisit-construct' ]);
  } });
  await flush();

  assert.equal(await navA, false);
  assert.equal(state.calls.some(call => call[0] === 'stale-revisit-construct'), false);
  assert.equal(state.constructed(), constructorCount);
  assert.equal(state.calls.some(call => call[0] === 'refresh'), false);
  assert.equal(assigns(state).length, 0);

  state.pendingRequires[1].resolve({ constructor: function CurrentView() {
    state.calls.push([ 'current-revisit-construct' ]);
    state.mount.replaceChildren({ id: 'rendered', nodeType: 1, className: 'bbr-dashboard' });
  } });
  await flush();
  state.tick();

  assert.equal(await navB, true);
  assert.equal(state.calls.some(call => call[0] === 'current-revisit-construct'), true);
  assert.ok(state.calls.some(call => call[0] === 'refresh' && call[1] === 'admin/bbr'));
});

test('a rejected require from a superseded navigation does not fall back', async () => {
  const state = createRuntime({ manualRequire: true });

  const navA = state.runtime.navigate('/cgi-bin/luci/admin/bbr?nav=A');
  await flush();
  const navB = state.runtime.navigate('/cgi-bin/luci/admin/bbr?nav=B');
  await flush();

  state.pendingRequires[0].reject(new Error('stale load failure'));
  await flush();

  assert.equal(await navA, false);
  assert.equal(assigns(state).length, 0);

  state.pendingRequires[1].resolve({ constructor: function CurrentView() {
    state.mount.replaceChildren({ id: 'rendered', nodeType: 1, className: 'bbr-dashboard' });
  } });
  await flush();
  state.tick();
  assert.equal(await navB, true);
});

test('the paint watchdog is registered against the captured view generation', async () => {
  const state = createRuntime();

  const pending = state.runtime.navigate('/cgi-bin/luci/admin/bbr');
  await flush();
  state.tick();
  assert.equal(await pending, true);

  const begin = state.calls.find(call => call[0] === 'begin');
  const timer = state.calls.find(call => call[0] === 'interval');

  assert.ok(begin);
  assert.ok(timer);
  assert.equal(timer[2], begin[2], 'setIntervalIn receives the captured generation id');
});

test('a theme route popstate remounts the view and refreshes the shell', async () => {
  const state = createRuntime();
  const popstate = state.listener('popstate');

  assert.equal(typeof popstate, 'function');

  state.location.href = new URL('/cgi-bin/luci/admin/bbr', origin).href;
  state.calls.length = 0;

  popstate();
  await flush();

  assert.ok(state.calls.some(call => call[0] === 'require'), 'the view is required again');
  assert.ok(state.calls.some(call => call[0] === 'refresh' && call[1] === 'admin/bbr'),
    'the shell follows the restored route');
  assert.equal(state.calls.some(call => call[0] === 'push'), false,
    'a popstate never pushes a new history entry');
  assert.equal(assigns(state).length, 0);
});

test('a non-theme popstate does nothing at all', async () => {
  const state = createRuntime();
  const popstate = state.listener('popstate');

  state.location.href = new URL('/cgi-bin/luci/admin/status/overview', origin).href;
  state.calls.length = 0;

  popstate();
  await flush();

  assert.equal(state.calls.length, 0, 'no require, no lifecycle work, no navigation');
  assert.equal(assigns(state).length, 0);
});

test('a replace navigation replaces the history entry instead of pushing one', async () => {
  const state = createRuntime();

  const pending = state.runtime.navigate('/cgi-bin/luci/admin/bbr', { replace: true });
  await flush();

  assert.equal(await pending, true);
  assert.equal(state.calls.filter(call => call[0] === 'replace').length, 1);
  assert.equal(state.calls.filter(call => call[0] === 'push').length, 0);
  assert.ok(state.calls.some(call => call[0] === 'refresh' && call[1] === 'admin/bbr'));
});

test('a failed view load falls back to a full page navigation', async () => {
  const state = createRuntime();
  state.L.require = () => Promise.reject(new Error('boom'));

  const result = await state.runtime.navigate('/cgi-bin/luci/admin/bbr');

  assert.equal(result, false);
  const assign = state.calls.find(call => call[0] === 'assign');
  assert.ok(assign);
  assert.equal(assign[1], new URL('/cgi-bin/luci/admin/bbr', origin).href);
});

test('non-theme navigation assigns the full page URL without lifecycle work', async () => {
  const state = createRuntime();

  const result = await state.runtime.navigate('https://router.test/cgi-bin/luci/admin/status/overview');

  assert.equal(result, false);
  assert.ok(state.calls.some(call => call[0] === 'assign'));
  assert.equal(state.calls.some(call => call[0] === 'begin'), false);
});

test('a second startRouter call reuses the installed listener set', () => {
  const first = createRuntime();
  const second = first.router.startRouter({}, {}, {});

  assert.equal(second, first.runtime);
  assert.equal(first.calls.filter(call => call[0] === 'listen' && call[1] === 'popstate').length, 1);
});

/* --- Source safety ------------------------------------------------------- */

test('router source never calls ui.instantiateView or touches global polling', () => {
  assert.doesNotMatch(src, /instantiateView/);
  assert.doesNotMatch(src, /L\.poll/);
  assert.doesNotMatch(src, /EventTarget\.prototype/);
  assert.doesNotMatch(src, /window\.addEventListener\s*=/);
});
