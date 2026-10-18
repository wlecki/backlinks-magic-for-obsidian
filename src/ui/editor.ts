import { Component, Notice, Platform, Scope } from 'obsidian';
import type { RefBlock } from '../model/blocks';
import type { FileRefs } from '../model/references';
import type { BlockHost } from './block';

const MOD = Platform.isMacOS ? 'Cmd' : 'Ctrl';

/**
 * Edit a block's Markdown in place and write it back to its note.
 * The block is edited as a whole (with all its children), with its indentation removed.
 * `owner` is the block's component: unloading it ends the edit.
 */
export function startEdit(view: BlockHost, ref: FileRefs, block: RefBlock, el: HTMLElement, body: HTMLElement, owner: Component) {
	const original = ref.content.substring(block.start, block.end);
	const indent = block.indent;
	const shown = original.split('\n').map((l) => (l.startsWith(indent) ? l.slice(indent.length) : l)).join('\n');

	view.beginEdit();
	el.addClass('is-editing');
	body.hide();
	const wrap = el.createDiv({ cls: 'bm-edit' });
	const ta = wrap.createEl('textarea', { cls: 'bm-edit-input' });
	ta.value = shown;
	ta.spellcheck = false;
	const bar = wrap.createDiv({ cls: 'bm-edit-bar' });
	bar.createSpan({ cls: 'bm-edit-hint', text: `${MOD}+Enter to save, Esc to cancel` });
	const cancelBtn = bar.createEl('button', { text: 'Cancel' });
	const saveBtn = bar.createEl('button', { cls: 'mod-cta', text: 'Save' });

	const grow = () => {
		ta.setCssProps({ height: 'auto' });
		ta.setCssProps({ height: `${ta.scrollHeight + 2}px` });
	};

	// While editing, hotkeys go to this scope only, like in a modal. Otherwise the app's hotkeys
	// would act on the active note: under a note, Ctrl+B would bold the note, not the block.
	const scope = new Scope();
	const { keymap } = view.app;
	keymap.pushScope(scope);
	let done = false;
	let saving = false;
	const doc = el.ownerDocument;
	let released = false;
	const release = () => {
		if (released) return;
		released = true;
		keymap.popScope(scope);
		doc.removeEventListener('mousedown', onOutside, true);
	};
	owner.register(release);
	const finish = (changed: boolean) => {
		if (done) return;
		done = true;
		release();
		view.endEdit(changed);
	};
	const save = async () => {
		if (saving) return;
		const next = ta.value.replace(/\s+$/, '').split('\n').map((l) => (l.length ? indent + l : l)).join('\n');
		if (next === original) {
			finish(false);
			return;
		}
		saving = true;
		saveBtn.disabled = cancelBtn.disabled = true;
		try {
			await view.app.vault.process(ref.file, (data) => {
				let at = -1;
				if (data.substring(block.start, block.end) === original) at = block.start;
				else {
					// The note moved under us: accept the block only if it's still there exactly once.
					const first = data.indexOf(original);
					if (first >= 0 && data.indexOf(original, first + 1) < 0) at = first;
				}
				if (at < 0) throw new Error('the block was changed elsewhere');
				return data.substring(0, at) + next + data.substring(at + original.length);
			});
			finish(true);
		} catch (e) {
			new Notice(`Not saved: ${(e as Error).message}`);
			saving = false;
			saveBtn.disabled = cancelBtn.disabled = false;
		}
	};
	// Clicking anywhere else saves, unless nothing changed.
	const onOutside = (e: MouseEvent) => {
		if (!el.isConnected) {
			doc.removeEventListener('mousedown', onOutside, true);
			return;
		}
		if (!saving && !el.contains(e.target as Node)) void save();
	};
	window.setTimeout(() => {
		if (!done) doc.addEventListener('mousedown', onOutside, true);
	}, 0);

	scope.register(['Mod'], 'Enter', () => {
		void save();
		return false;
	});
	scope.register(['Mod'], 's', () => {
		void save();
		return false;
	});
	scope.register([], 'Escape', () => {
		finish(false);
		return false;
	});

	saveBtn.addEventListener('click', () => void save());
	cancelBtn.addEventListener('click', () => finish(false));
	ta.addEventListener('input', grow);
	ta.addEventListener('keydown', (e) => {
		const mod = e.metaKey || e.ctrlKey;
		if (mod && (e.key === 'Enter' || e.key.toLowerCase() === 's')) {
			e.preventDefault();
			void save();
		} else if (e.key === 'Escape') {
			e.preventDefault();
			finish(false);
		} else if (e.key === 'Tab') {
			// Indent or outdent the selected lines.
			e.preventDefault();
			const v = ta.value;
			const a = ta.selectionStart;
			const b = ta.selectionEnd;
			const ls = v.lastIndexOf('\n', a - 1) + 1;
			const sel = v.substring(ls, b);
			const out = e.shiftKey ? sel.replace(/^\t/gm, '') : sel.replace(/^/gm, '\t');
			ta.value = v.substring(0, ls) + out + v.substring(b);
			ta.selectionStart = Math.max(ls, a + (e.shiftKey ? (sel.startsWith('\t') ? -1 : 0) : 1));
			ta.selectionEnd = b + out.length - sel.length;
			grow();
		}
		e.stopPropagation();
	});
	grow();
	ta.focus();
}
