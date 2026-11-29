// Escape while the Return Path panel is open must reach the board once, and must not be taken by
// the dialog that was opened after the extension.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deliverEditorEscape, editorSurface, installEditorKeys, setPanelEscapeGrab } from '../src/editor-keys.ts';

class El extends EventTarget {
	tagName: string;
	kids: El[] = [];
	focused = false;
	rect = { width: 10, height: 10 };
	attrs: Record<string, string> = {};
	constructor(tagName: string) {
		super();
		this.tagName = tagName;
	}
	focus() { this.focused = true; }
	contains(n: unknown): boolean { return n === this || this.kids.some(k => k === n || k.contains(n)); }
	getBoundingClientRect() { return this.rect; }
	getAttribute(name: string) { return this.attrs[name] ?? null; }
	setAttribute(name: string, value: string) { this.attrs[name] = value; }
}

function host() {
	const canvas = new El('CANVAS');
	canvas.rect = { width: 800, height: 600 };
	const icon = new El('SVG');
	icon.rect = { width: 16, height: 16 };
	const dialog = new El('DIV');
	const body = new El('BODY');
	body.kids = [canvas, icon, dialog];
	const doc = {
		body,
		documentElement: body,
		activeElement: dialog as El | null,
		querySelectorAll: () => [canvas, icon],
	};
	const win = new EventTarget() as EventTarget & {
		document: typeof doc;
		addEventListener: EventTarget['addEventListener'];
		removeEventListener: EventTarget['removeEventListener'];
		dispatchEvent: EventTarget['dispatchEvent'];
	};
	Object.defineProperty(win, 'document', { value: doc });
	return { win, canvas, dialog };
}

function presses(el: EventTarget) {
	const got: { type: string; key: string; bubbles: boolean; keyCode: number }[] = [];
	el.addEventListener('keydown', (ev) => {
		const e = ev as KeyboardEvent;
		got.push({ type: e.type, key: e.key, bubbles: e.bubbles, keyCode: e.keyCode });
	});
	return got;
}

/** Escape delivered on `win`. `target` is set only when it must be an element other than `win`. */
function escapeOn(win: EventTarget, target?: EventTarget): void {
	const ev = new Event('keydown', { bubbles: true, cancelable: true });
	Object.defineProperty(ev, 'key', { configurable: true, value: 'Escape' });
	if (target)
		Object.defineProperty(ev, 'target', { configurable: true, value: target });
	win.dispatchEvent(ev);
}

test('the board surface is the large canvas, not a toolbar icon', () => {
	const { win, canvas } = host();
	assert.equal(editorSurface(win.document), canvas);
});

test('while the panel is open, Escape on the dialog is given to the board once and the dialog does not see it', () => {
	const { win, canvas } = host();
	const editor = presses(win);
	installEditorKeys(win as never);
	const dialogSaw: string[] = [];
	win.addEventListener('keydown', (ev) => {
		if ((ev as KeyboardEvent).key === 'Escape')
			dialogSaw.push('closed');
	}, true);
	setPanelEscapeGrab(true);
	const board = presses(canvas);
	const trapped: string[] = [];
	canvas.focus = () => {
		canvas.focused = true;
		win.dispatchEvent(new Event('focusin', { bubbles: true }));
	};
	win.addEventListener('focusin', () => trapped.push('trap'), true);

	escapeOn(win);

	assert.deepEqual(dialogSaw, [], 'the dialog opened after the extension does not take the key');
	const quiet = board.filter(p => p.key === 'Escape' && !p.bubbles);
	assert.equal(quiet.length, 1, 'the board receives one Escape');
	assert.equal(quiet[0].keyCode, 27);
	assert.ok(editor.some(p => p.key === 'Escape'), 'a listener registered before the panel still sees Escape');
	assert.equal(canvas.focused, true);
	assert.deepEqual(trapped, [], 'a focus trap registered after the panel does not pull focus back');
});

test('Escape already aimed at the board is left alone, and a text field keeps it', () => {
	const { win, canvas } = host();
	installEditorKeys(win as never);
	setPanelEscapeGrab(true);
	const board = presses(canvas);
	canvas.contains = () => true;
	escapeOn(win);
	assert.equal(board.filter(p => !p.bubbles).length, 0, 'not delivered a second time');

	const input = new El('INPUT');
	escapeOn(win, input);
	assert.equal(board.filter(p => !p.bubbles).length, 0);
});

test('deliverEditorEscape focuses the board and does not require the grab', () => {
	const { win, canvas } = host();
	installEditorKeys(win as never);
	setPanelEscapeGrab(false);
	deliverEditorEscape(win as never);
	assert.equal(canvas.focused, true);
	assert.equal(canvas.getAttribute('tabindex'), '-1');
});
