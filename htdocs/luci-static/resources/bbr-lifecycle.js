'require baseclass';

/*
 * Theme-scoped lifecycle ownership.
 *
 * The bbr SPA only navigates the theme's own pages, so it can own exactly
 * the timers and listeners its own modules create. This module never patches
 * the global timer functions, the event-target prototype or a shared polling
 * queue: those are global surfaces used by app views whose cleanup the theme
 * cannot own.
 */

function globalObject() {
	return typeof globalThis !== 'undefined' ? globalThis : {};
}

let env = {
	window: globalObject(),
	document: globalObject().document
};
const generations = new Map();
let nextGenerationId = 1;
let shellGenerationId = null;
let activeGenerationId = null;

function createGeneration(kind) {
	const id = nextGenerationId++;
	generations.set(id, { kind: kind, ended: false, timers: [], listeners: [] });
	return id;
}

function beginGeneration(kind) {
	if (kind !== 'shell' && kind !== 'view')
		throw new TypeError("generation kind must be 'shell' or 'view'");

	if (kind === 'shell') {
		if (shellGenerationId === null)
			shellGenerationId = createGeneration('shell');
		return shellGenerationId;
	}

	if (activeGenerationId !== null) {
		const active = generations.get(activeGenerationId);
		if (active && active.kind === 'view')
			endGeneration(activeGenerationId);
	}

	activeGenerationId = createGeneration('view');
	return activeGenerationId;
}

function endGeneration(id) {
	const generation = generations.get(id);
	if (!generation || generation.ended || generation.kind === 'shell')
		return;

	generation.ended = true;
	generation.timers.forEach(timer => {
		try { timer.target.clearInterval(timer.id); } catch (e) {}
	});
	generation.listeners.forEach(listener => {
		try { listener.target.removeEventListener(listener.type, listener.fn, listener.opts); } catch (e) {}
	});
	generation.timers.length = 0;
	generation.listeners.length = 0;

	if (activeGenerationId === id)
		activeGenerationId = null;
}

function currentGeneration() {
	return activeGenerationId === null ? shellGenerationId : activeGenerationId;
}

function activeGeneration() {
	if (activeGenerationId === null)
		return null;

	const generation = generations.get(activeGenerationId);
	return generation && !generation.ended ? generation : null;
}

/*
 * Resolve where a registration belongs.
 *
 * An explicit generation id always wins: it must exist and must not have
 * ended, otherwise the registration is refused. Without an explicit id the
 * active view generation is used; if no view generation is active, the
 * permanent shell generation owns the resource.
 */
function resolveGeneration(generationId) {
	if (generationId !== undefined && generationId !== null) {
		const explicit = generations.get(generationId);
		return explicit && !explicit.ended ? explicit : null;
	}

	const active = activeGeneration();
	if (active && active.kind === 'view')
		return active;

	return generations.get(shellGenerationId) || null;
}

function isCurrent(id) {
	if (id === null || id === undefined)
		return false;

	const generation = generations.get(id);
	if (!generation || generation.ended)
		return false;

	/* The shell generation is permanent and therefore always current. */
	if (generation.kind === 'shell')
		return true;

	return activeGenerationId === id;
}

function setIntervalIn(fn, ms, generationId) {
	const generation = resolveGeneration(generationId);
	if (!generation)
		return null;

	const id = env.window.setInterval(fn, ms);
	generation.timers.push({ target: env.window, id: id });
	return id;
}

function listen(target, type, fn, opts, generationId) {
	const generation = resolveGeneration(generationId);
	if (!generation || !target || typeof target.addEventListener !== 'function')
		return;

	target.addEventListener(type, fn, opts);
	generation.listeners.push({ target: target, type: type, fn: fn, opts: opts });
}

function onWindow(type, fn, opts, generationId) {
	listen(env.window, type, fn, opts, generationId);
}

function onDocument(type, fn, opts, generationId) {
	listen(env.document, type, fn, opts, generationId);
}

function configure(nextEnv) {
	nextEnv = nextEnv || {};
	env = {
		window: nextEnv.window !== undefined ? nextEnv.window : globalObject(),
		document: nextEnv.document !== undefined ? nextEnv.document : globalObject().document
	};
}

if (shellGenerationId === null) {
	shellGenerationId = createGeneration('shell');
	activeGenerationId = shellGenerationId;
}

const api = {
	configure: configure,
	beginGeneration: beginGeneration,
	endGeneration: endGeneration,
	currentGeneration: currentGeneration,
	isCurrent: isCurrent,
	setIntervalIn: setIntervalIn,
	onWindow: onWindow,
	onDocument: onDocument
};

if (typeof baseclass !== 'undefined')
	return baseclass.extend(api);

return api;
