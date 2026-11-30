import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const modulePath = new URL('../htdocs/luci-static/resources/bbr-lifecycle.js', import.meta.url);
const src = readFileSync(modulePath, 'utf8');
const dashboardSrc = readFileSync(new URL('../htdocs/luci-static/resources/view/bbr/dashboard.js', import.meta.url), 'utf8');
const panelsSrc = readFileSync(new URL('../htdocs/luci-static/resources/bbr-panels.js', import.meta.url), 'utf8');
const themeSrc = readFileSync(new URL('../htdocs/luci-static/resources/bbr-theme.js', import.meta.url), 'utf8');
const themeApi = new Function(themeSrc)();

function createHarness() {
  let nextTimer = 1;
  const cleared = [];
  const removals = [];
  const win = {
    setInterval(fn, ms) { return nextTimer++; },
    clearInterval(id) { cleared.push(id); },
    addEventListener() {},
    removeEventListener(...args) { removals.push(args); }
  };
  const doc = {
    addEventListener() {},
    removeEventListener(...args) { removals.push(args); }
  };
  const api = new Function(src)();
  api.configure({ window: win, document: doc });
  return { api, win, doc, cleared, removals };
}

/* --- Minimal DOM stubs for evaluating the dashboard outside a browser --- */

function createDom() {
  function node(tag) {
    return {
      tag,
      childNodes: [],
      appendChild(child) {
        /* DOM appendChild moves the node out of its previous parent. */
        if (child.parent) {
          const at = child.parent.childNodes.indexOf(child);
          if (at !== -1)
            child.parent.childNodes.splice(at, 1);
        }
        child.parent = this;
        this.childNodes.push(child);
        return child;
      },
      removeChild(child) {
        const at = this.childNodes.indexOf(child);
        if (at !== -1)
          this.childNodes.splice(at, 1);
        child.parent = null;
        return child;
      },
      get firstChild() { return this.childNodes[0] || null; },
      isConnected: true,
      attrs: {},
      style: {},
      addEventListener() {},
      setAttribute(name, value) { this.attrs[name] = value; },
      getAttribute(name) { return this.attrs[name] != null ? this.attrs[name] : null; },
      replaceChildren(...nodes) {
        this.childNodes = [];
        for (const child of nodes)
          this.appendChild(child);
      },
      insertBefore(child, reference) {
        const at = this.childNodes.indexOf(reference);
        this.childNodes.splice(at === -1 ? this.childNodes.length : at, 0, child);
        return child;
      }
    };
  }

  const counter = { created: 0 };

  function E(tag, attrs, children) {
    counter.created++;
    const element = node(tag);
    const list = Array.isArray(children) ? children : (children != null ? [ children ] : []);
    for (const raw of list) {
      const child = (raw && typeof raw === 'object') ? raw : { text: String(raw) };
      child.parent = element;
      element.childNodes.push(child);
    }
    return element;
  }

  const document = { createTextNode: text => ({ text }), createElementNS: (ns, name) => node(name), visibilityState: 'visible' };
  const L = { url: path => `/${path}` };
  const view = { extend: api => api };

  return { node, E, document, L, view, counter };
}

function loadDashboard(lifecycle, documentOverride) {
  const dom = createDom();
  const panels = new Function(panelsSrc)();
  const dashboard = new Function('lifecycle', 'view', 'E', 'document', 'L', 'panels', 'theme', dashboardSrc)(
    lifecycle, dom.view, dom.E, documentOverride || dom.document, dom.L, panels, themeApi
  );
  return { dashboard, dom };
}

function unavailableData() {
  return {
    slow: {
      board: { state: 'unavailable' }, info: { state: 'unavailable' },
      network: { state: 'unavailable' }
    },
    statResult: { state: 'unavailable' },
    at: Date.now()
  };
}

/* --- Lifecycle module --------------------------------------------------- */

test('shell resources registered with the shell id survive view teardown', () => {
  const { api, cleared, removals } = createHarness();
  const shell = api.beginGeneration('shell');

  /* A view is active while the shell resources are registered. */
  const view = api.beginGeneration('view');

  const shellTimer = api.setIntervalIn(() => {}, 10, shell);
  const shellFn = () => {};
  const shellOpts = { passive: true };
  api.onWindow('resize', shellFn, shellOpts, shell);

  const viewTimer = api.setIntervalIn(() => {}, 10);
  const viewFn = () => {};
  api.onDocument('visibilitychange', viewFn, {}, view);

  api.endGeneration(view);

  /* Only the view's own resources are cleared, with exact identity. */
  assert.deepEqual(cleared, [viewTimer]);
  assert.equal(cleared.includes(shellTimer), false);
  assert.deepEqual(removals.map(entry => entry[1]), [viewFn]);
  assert.equal(api.currentGeneration(), shell);

  /* Ending the shell generation is a deliberate no-op. */
  api.endGeneration(shell);
  assert.equal(cleared.includes(shellTimer), false);
});

test('implicit registrations are owned by the shell when no view is active', () => {
  const { api, cleared } = createHarness();
  const shell = api.beginGeneration('shell');

  const view = api.beginGeneration('view');
  api.endGeneration(view);

  /* With no view generation active the shell takes the registration. */
  const shellTimer = api.setIntervalIn(() => {}, 10);
  assert.notEqual(shellTimer, null);
  assert.equal(api.currentGeneration(), shell);

  const next = api.beginGeneration('view');
  const viewTimer = api.setIntervalIn(() => {}, 10);
  api.endGeneration(next);

  assert.deepEqual(cleared, [viewTimer]);
  assert.equal(cleared.includes(shellTimer), false);

  /* The shell still owns the implicit registration after the view ended. */
  api.endGeneration(shell);
  assert.equal(cleared.includes(shellTimer), false);
});

test('ending a view clears its timer, removes listener identities, and is idempotent', () => {
  const { api, win, doc, cleared, removals } = createHarness();
  const generation = api.beginGeneration('view');
  const timer = api.setIntervalIn(() => {}, 25);
  const fn = () => {};
  const opts = { capture: true };
  api.onWindow('resize', fn, opts);
  api.onDocument('visibilitychange', fn, opts);

  api.endGeneration(generation);
  api.endGeneration(generation);
  assert.deepEqual(cleared, [timer]);
  assert.equal(removals.length, 2);
  assert.deepEqual(removals[0], ['resize', fn, opts]);
  assert.deepEqual(removals[1], ['visibilitychange', fn, opts]);
  assert.equal(removals[0][1], fn);
  assert.equal(removals[0][2], opts);
  assert.ok(win && doc);
});

test('starting a second view ends the first and explicit stale ids are refused', () => {
  const { api, cleared, win } = createHarness();
  const first = api.beginGeneration('view');
  const timer = api.setIntervalIn(() => {}, 25);
  const second = api.beginGeneration('view');
  let added = 0;
  win.addEventListener = () => { added++; };

  assert.notEqual(first, second);
  assert.deepEqual(cleared, [timer]);
  assert.equal(api.isCurrent(first), false);

  api.endGeneration(second);
  assert.equal(api.isCurrent(second), false);

  /* Explicit ids of ended or unknown generations are refused. */
  assert.equal(api.setIntervalIn(() => {}, 25, second), null);
  api.onWindow('resize', () => {}, {}, second);
  api.onDocument('visibilitychange', () => {}, {}, 9999);
  assert.equal(added, 0);

  /* Without an explicit id the shell generation takes the registration. */
  assert.notEqual(api.setIntervalIn(() => {}, 25), null);
});

test('cleanup tolerates already-fired timers and unknown generation ids', () => {
  const api = new Function(src)();
  const win = {
    setInterval() { return 1; },
    clearInterval() { throw new Error('timer already fired'); },
    addEventListener() {},
    removeEventListener() { throw new Error('listener already gone'); }
  };
  const doc = {
    addEventListener() {},
    removeEventListener() { throw new Error('listener already gone'); }
  };
  api.configure({ window: win, document: doc });

  const generation = api.beginGeneration('view');
  api.setIntervalIn(() => {}, 1);
  api.onWindow('resize', () => {}, {});
  api.onDocument('visibilitychange', () => {}, {});

  assert.doesNotThrow(() => api.endGeneration(generation));
  assert.doesNotThrow(() => api.endGeneration(generation));
  assert.doesNotThrow(() => api.endGeneration(9999));
});

/* --- Source safety ------------------------------------------------------ */

test('module source avoids shared polling and global monkey-patching', () => {
  assert.doesNotMatch(src, /L\.poll/);
  assert.doesNotMatch(src, /EventTarget\.prototype/);
  assert.doesNotMatch(src, /window\.setInterval\s*=/);
  assert.doesNotMatch(src, /window\.setTimeout\s*=/);
});

test('the dashboard uses the lifecycle timer and generation guard', () => {
  assert.match(dashboardSrc, /'require bbr-lifecycle as lifecycle';/);
  assert.match(dashboardSrc, /lifecycle\.setIntervalIn\(/);
  assert.match(dashboardSrc, /lifecycle\.isCurrent\(/);
  assert.match(dashboardSrc, /lifecycle\.onDocument\(/);
  /* The dashboard must not own a raw timer or the shared poll queue. */
  assert.doesNotMatch(dashboardSrc, /[^.\w]setInterval\(/);
  assert.doesNotMatch(dashboardSrc, /[^.\w]setTimeout\(/);
  assert.doesNotMatch(dashboardSrc, /L\.poll/);
});

/* --- Dashboard integration ---------------------------------------------- */

test('the dashboard discards a refresh that resolves after its generation ended', async () => {
  const lifecycle = new Function(src)();
  let current = 7;
  lifecycle.isCurrent = id => id === current;
  lifecycle.currentGeneration = () => current;

  /* A private window keeps the dashboard's timer out of the test process. */
  const timers = [];
  lifecycle.configure({
    window: { setInterval(fn, ms) { timers.push({ fn, ms }); return timers.length; }, clearInterval() {} },
    document: { addEventListener() {}, removeEventListener() {} }
  });

  const { dashboard, dom } = loadDashboard(lifecycle);
  const instance = Object.create(dashboard);

  instance.render(unavailableData());

  /* The instance belongs to generation 7 now. */
  instance.__generation = 7;

  const before = dom.counter.created;

  current = 99;
  const staleData = await instance.refresh();
  assert.ok(staleData);
  assert.equal(dom.counter.created, before, 'a stale refresh does not redraw');

  current = 8;
  instance.__generation = 8;
  const liveData = await instance.refresh();
  assert.ok(liveData);
  assert.ok(dom.counter.created > before, 'a live refresh redraws');
});

test('the dashboard keeps its timer while hidden and resumes when visible', () => {
  const lifecycle = new Function(src)();

  const timers = [];
  const cleared = [];
  const listeners = [];
  const win = {
    setInterval(fn, ms) { timers.push({ fn, ms }); return timers.length; },
    clearInterval(id) { cleared.push(id); },
    addEventListener(type, fn, opts) { listeners.push({ target: 'window', type, fn, opts }); },
    removeEventListener() {}
  };
  const svgNode = name => ({
    tag: name, childNodes: [], attrs: {}, style: {},
    appendChild(child) { this.childNodes.push(child); return child; },
    setAttribute(name, value) { this.attrs[name] = value; },
    getAttribute(name) { return this.attrs[name] != null ? this.attrs[name] : null; }
  });
  const doc = {
    visibilityState: 'hidden',
    createTextNode: text => ({ text }),
    createElementNS: (ns, name) => svgNode(name),
    addEventListener(type, fn, opts) { listeners.push({ target: 'document', type, fn, opts }); },
    removeEventListener() {}
  };
  lifecycle.configure({ window: win, document: doc });

  const { dashboard, dom } = loadDashboard(lifecycle, doc);

  const generation = lifecycle.beginGeneration('view');
  const instance = Object.create(dashboard);

  instance.render(unavailableData());

  let polls = 0;
  instance.pollStat = () => { polls++; return Promise.resolve(); };
  instance.pollSlow = () => Promise.resolve();

  /* render() registers exactly one lifecycle-owned timer and listener. */
  assert.equal(instance.__polling, true);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 2000);
  const visibility = listeners.filter(listener => listener.type === 'visibilitychange');
  assert.equal(visibility.length, 1);
  assert.equal(cleared.length, 0);

  /* Hidden: the timer fires but skips work and is not unregistered. */
  doc.visibilityState = 'hidden';
  timers[0].fn();
  assert.equal(polls, 0);
  assert.equal(cleared.length, 0);

  /* Visible: the same timer resumes polling. */
  doc.visibilityState = 'visible';
  timers[0].fn();
  assert.equal(polls, 1);

  /* The visibility listener also polls immediately when shown. */
  visibility[0].fn();
  assert.equal(polls, 2);

  /* Generation teardown clears the theme-owned timer. */
  lifecycle.endGeneration(generation);
  assert.deepEqual(cleared, [1]);
});
