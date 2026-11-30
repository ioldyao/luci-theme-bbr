/*
 * A small DOM double for the node test suite.
 *
 * The theme views build their markup through LuCI's global E() helper and
 * through document.createElementNS() for the SVG diagram, so the tests run
 * them against this element double and assert on the rendered structure.
 */

export function createDom() {
	function element(tag, attrs) {
		const node = {
			tag,
			attrs: attrs || {},
			children: [],
			listeners: new Map(),
			style: {},
			parent: null,
			get textContent() {
				return this.children.map(child => (typeof child === 'string' ? child : child.textContent)).join('');
			},
			set textContent(value) {
				this.children = [ String(value) ];
			},
			setAttribute(name, value) { this.attrs[name] = String(value); },
			getAttribute(name) { return this.attrs[name] !== undefined ? this.attrs[name] : null; },
			hasAttribute(name) { return this.attrs[name] !== undefined; },
			appendChild(child) {
				if (child && typeof child === 'object' && child.parent)
					child.parent.removeChild(child);
				if (child && typeof child === 'object')
					child.parent = this;
				this.children.push(child);
				return child;
			},
			removeChild(child) {
				const at = this.children.indexOf(child);
				if (at !== -1)
					this.children.splice(at, 1);
				child.parent = null;
				return child;
			},
			replaceChildren(...nodes) {
				this.children = [];
				for (const child of nodes)
					this.appendChild(child);
			},
			insertBefore(child, reference) {
				const at = this.children.indexOf(reference);
				if (child.parent)
					child.parent.removeChild(child);
				child.parent = this;
				this.children.splice(at === -1 ? this.children.length : at, 0, child);
				return child;
			},
			addEventListener(type, handler) {
				if (!this.listeners.has(type))
					this.listeners.set(type, []);
				this.listeners.get(type).push(handler);
			},
			get className() { return this.attrs.class || ''; },
			get classList() {
				const node = this;
				const read = () => String(node.attrs.class || '').split(/\s+/).filter(Boolean);
				const write = list => { node.attrs.class = list.join(' '); };

				return {
					contains: name => read().includes(name),
					add: (...names) => { const list = read(); names.forEach(name => { if (!list.includes(name)) list.push(name); }); write(list); },
					remove: (...names) => write(read().filter(name => !names.includes(name))),
					toggle: (name, force) => {
						const list = read();
						const has = list.includes(name);
						const on = force === undefined ? !has : !!force;

						if (on && !has)
							list.push(name);
						if (!on && has)
							list.splice(list.indexOf(name), 1);
						write(list);

						return on;
					}
				};
			}
		};

		return node;
	}

	function E(tag, attrs, children) {
		const node = element(tag, attrs);
		const list = Array.isArray(children) ? children : (children != null ? [ children ] : []);

		for (const raw of list) {
			if (raw == null)
				continue;

			node.appendChild(typeof raw === 'object' ? raw : String(raw));
		}

		return node;
	}

	return {
		E,
		document: {
			createElementNS: (ns, name) => element(name),
			createTextNode: text => String(text),
			visibilityState: 'visible'
		},
		L: { url: path => `/cgi-bin/luci/${path}` },
		view: { extend: api => api },
		ui: { changes: { displayChanges() {} } },
		lifecycle: {
			currentGeneration: () => null,
			isCurrent: () => true,
			setIntervalIn: () => 1,
			onDocument: () => {}
		}
	};
}

export function walk(node, visit) {
	if (!node || typeof node !== 'object')
		return;

	visit(node);

	for (const child of node.children || [])
		walk(child, visit);
}

export function byClass(root, name) {
	const found = [];

	walk(root, node => {
		const classes = String(node.attrs?.class || '').split(/\s+/);

		if (classes.includes(name))
			found.push(node);
	});

	return found;
}

export function byTag(root, tag) {
	const found = [];

	walk(root, node => {
		if (node.tag === tag)
			found.push(node);
	});

	return found;
}

export function allText(root) {
	if (typeof root === 'string')
		return root;

	if (!root || typeof root !== 'object')
		return '';

	return (root.children || []).map(allText).join('');
}
