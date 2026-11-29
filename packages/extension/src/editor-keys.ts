// The Return Path panel is an EasyEDA dialog (openIFrame). The mouse still reaches the board, so a
// wire can be started and a part selected, but Escape is taken by the dialog and does not leave the
// command or clear the selection. Closing the panel drops that grab only after one more Escape, so
// the key has to be pressed twice. While the panel is open, Escape is handed to the editor once and
// the panel stays up.

const FORWARDED = 'returnpathForwardedEscape';
const HOOK = '__returnpathDeliverEscape';

export interface KeyWindow {
	document: KeyDocument;
	addEventListener(type: string, fn: (ev: Event) => void, capture?: boolean): void;
	removeEventListener(type: string, fn: (ev: Event) => void, capture?: boolean): void;
	dispatchEvent(ev: Event): boolean;
}

interface KeyDocument {
	body: KeyElement | null;
	documentElement?: KeyElement | null;
	activeElement?: KeyElement | null;
	querySelectorAll(selector: string): ArrayLike<KeyElement>;
	addEventListener?(type: string, fn: (ev: Event) => void, capture?: boolean): void;
	removeEventListener?(type: string, fn: (ev: Event) => void, capture?: boolean): void;
}

interface KeyElement extends EventTarget {
	tagName?: string;
	focus?: () => void;
	contains?: (node: unknown) => boolean;
	getBoundingClientRect?: () => { width: number; height: number };
	getAttribute?: (name: string) => string | null;
	setAttribute?: (name: string, value: string) => void;
	isContentEditable?: boolean;
}

let grab = false;
/** Set only around the focus() that returns the key to the board, so the dialog cannot take it back. */
let returningFocus = false;
const hooked = new WeakSet<object>();

const wins = (): KeyWindow[] => {
	const out: KeyWindow[] = [];
	const add = (w: unknown) => {
		const win = w as KeyWindow | null | undefined;
		if (win && typeof win.addEventListener === 'function' && !out.includes(win))
			out.push(win);
	};
	if (typeof window !== 'undefined') {
		add(window);
		try { add(window.parent); } catch { /* a sandboxed frame has no parent */ }
		try { add(window.top); } catch { /* same */ }
	}
	return out;
};

/** The editor window: this page when the extension runs there, otherwise the top frame. */
const topWindow = (): KeyWindow | undefined => {
	const all = wins();
	return all[all.length - 1];
};

const isField = (el: EventTarget | null): boolean => {
	const n = el as KeyElement | null;
	const tag = n?.tagName;
	return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!n?.isContentEditable;
};

const area = (el: KeyElement): number => {
	const r = el.getBoundingClientRect?.();
	return r ? r.width * r.height : 0;
};

/** The board surface, the largest canvas or svg, else the document body. */
export function editorSurface(doc: KeyDocument): KeyElement | null {
	const found = Array.from(doc.querySelectorAll('canvas, svg') as ArrayLike<KeyElement>);
	found.sort((a, b) => area(b) - area(a));
	return found.find(el => area(el) >= 200 * 200) ?? doc.body;
}

const keyEvent = (type: string, bubbles: boolean): Event => {
	const Ctor = typeof KeyboardEvent === 'function' ? KeyboardEvent : Event;
	const ev = new Ctor(type, { bubbles, cancelable: true } as KeyboardEventInit);
	const set = (name: string, value: unknown) => {
		try { Object.defineProperty(ev, name, { configurable: true, get: () => value }); }
		catch { /* the property is already there */ }
	};
	set('key', 'Escape');
	set('code', 'Escape');
	set('keyCode', 27);
	set('which', 27);
	(ev as Event & Record<string, boolean>)[FORWARDED] = true;
	return ev;
};

const onKey = (ev: Event, host: KeyWindow) => {
	const e = ev as KeyboardEvent & Record<string, boolean>;
	// The redelivered key was already seen by the editor (it listens before us). Stop it here so the
	// dialog, which listens after us, cannot take it and close the panel.
	if (e[FORWARDED]) {
		e.stopImmediatePropagation();
		return;
	}
	if (!grab || e.key !== 'Escape')
		return;
	if (isField(e.target))
		return;
	const surface = editorSurface(host.document);
	if (surface && (e.target === surface || surface.contains?.(e.target)))
		return;
	e.preventDefault();
	e.stopImmediatePropagation();
	deliverEditorEscape(host);
};

const onFocus = (ev: Event) => {
	if (returningFocus)
		ev.stopImmediatePropagation();
};

/** Listens before the panel dialog does. Safe to call more than once. */
export function installEditorKeys(extra?: KeyWindow): void {
	const targets = extra ? [extra, ...wins().filter(w => w !== extra)] : wins();
	for (const w of targets) {
		(w as KeyWindow & Record<string, unknown>)[HOOK] = deliverEditorEscape;
		if (hooked.has(w))
			continue;
		hooked.add(w);
		w.addEventListener('keydown', (ev) => onKey(ev, w), true);
		w.addEventListener('focusin', onFocus, true);
	}
}

/** While the panel dialog is open, Escape that it would swallow is given to the editor instead. */
export function setPanelEscapeGrab(on: boolean): void {
	installEditorKeys();
	const was = grab;
	grab = on;
	if (was && !on) {
		focusEditor();
		// The dialog finishes closing after this callback and can leave focus nowhere. Aim the next key at the board.
		if (typeof setTimeout === 'function')
			setTimeout(() => { if (!grab) focusEditor(); }, 0);
	}
}

/** Puts keyboard focus on the board so the next key is not still aimed at the dialog. */
export function focusEditor(win: KeyWindow | undefined = topWindow()): KeyElement | null {
	const surface = win ? editorSurface(win.document) : null;
	if (!win || !surface?.focus)
		return surface;
	returningFocus = true;
	try {
		if (surface.getAttribute?.('tabindex') == null)
			surface.setAttribute?.('tabindex', '-1');
		surface.focus();
	}
	finally {
		returningFocus = false;
	}
	return surface;
}

/**
 * One Escape, as if it had been pressed on the board. A listener registered before this module
 * (the editor) sees it; the dialog's later listener does not, so the panel stays open.
 */
export function deliverEditorEscape(win: KeyWindow | undefined = topWindow()): void {
	if (!win)
		return;
	const doc = win.document;
	const surface = focusEditor(win) ?? doc.body;
	const send = (target: EventTarget | null | undefined, bubbles: boolean) => {
		if (!target || typeof (target as EventTarget).dispatchEvent !== 'function')
			return;
		target.dispatchEvent(keyEvent('keydown', bubbles));
		target.dispatchEvent(keyEvent('keyup', bubbles));
	};
	// Element listeners on the board. bubbles is false so a dialog listening on the document never sees it.
	send(surface, false);
	// The editor's own window listener, registered before ours, runs first. Ours then stops the event,
	// which is what keeps the dialog from taking it.
	send(win, true);
}
