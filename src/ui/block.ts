import { App, Component, getLinkpath, Keymap, MarkdownRenderer, Notice, PaneType, Platform, setIcon, TFile } from 'obsidian';
import { FoldState, offsetToLine, RefBlock, visibleText, VisibleText } from '../model/blocks';
import type { FileRefs } from '../model/references';
import { startEdit } from './editor';

/** What a rendered block needs from the panel it lives in. */
export interface BlockHost {
	readonly app: App;
	/** The note whose references are shown. */
	readonly target: TFile | null;
	/** Source and parent component for hover previews. */
	readonly hoverSource: string;
	readonly hoverParent: Component;
	foldState(path: string): FoldState;
	setFold(path: string, line: number, open: boolean): void;
	isExpanded(path: string, origin: number): boolean;
	expand(path: string, origin: number, line: number | null): void;
	/** A component owning one rendered block, unloaded on the next render. */
	renderChild(): Component;
	beginEdit(): void;
	endEdit(changed: boolean): void;
	openAt(file: TFile, line: number, newLeaf: PaneType | boolean): Promise<void>;
	openSearch(query: string): void;
	linkMentions(ref: FileRefs, block: RefBlock): Promise<void>;
}

/** Elements inside a block that handle their own clicks, so a click on them doesn't start editing. */
const INTERACTIVE = 'a, input, button, .bm-crumbs, .bm-actions, .bm-fold, .list-collapse-indicator, .bm-edit';

export async function renderBlock(view: BlockHost, ref: FileRefs, block: RefBlock, parent: HTMLElement): Promise<void> {
	const el = parent.createDiv({ cls: 'bm-block' });
	renderCrumbs(view, ref, block, el);

	const body = el.createDiv({ cls: 'bm-md markdown-rendered' });
	const actions = el.createDiv({ cls: 'bm-actions' });
	const jump = actions.createDiv({ cls: 'clickable-icon', attr: { 'aria-label': 'Open in note' } });
	setIcon(jump, 'arrow-up-right');
	jump.addEventListener('click', (e) => {
		void view.openAt(ref.file, offsetToLine(ref.content, block.hits[0] ?? block.start), Keymap.isModEvent(e));
	});
	if (ref.mentions) {
		const link = actions.createEl('button', { cls: 'bm-link-btn', text: 'Link' });
		link.addEventListener('click', () => void view.linkMentions(ref, block));
	}

	const child = view.renderChild();
	el.addEventListener('click', (e) => {
		const t = e.target as HTMLElement;
		if (e.button !== 0 || t.closest(INTERACTIVE) || el.hasClass('is-editing')) return;
		if (Keymap.isModEvent(e)) {
			void view.openAt(ref.file, offsetToLine(ref.content, block.hits[0] ?? block.start), true);
			return;
		}
		const sel = activeWindow.getSelection();
		if (sel && !sel.isCollapsed && el.contains(sel.anchorNode)) return;
		startEdit(view, ref, block, el, body, child);
	});

	const vis = visibleText(ref.content, ref.cache, block, view.foldState(ref.file.path));
	await MarkdownRenderer.render(view.app, vis.markdown, body, ref.file.path, child);
	decorate(view, ref, block, body, vis);
}

function renderCrumbs(view: BlockHost, ref: FileRefs, block: RefBlock, el: HTMLElement) {
	const expanded = view.isExpanded(ref.file.path, block.origin);
	// A top heading that repeats the note's name adds nothing next to the group title.
	const crumbs = block.crumbs.filter((c, i) => i > 0 || c.text.trim() !== ref.file.basename);
	if (!crumbs.length && !expanded) return;
	const row = el.createDiv({ cls: 'bm-crumbs' });
	crumbs.forEach((c, i) => {
		if (i) row.createSpan({ cls: 'bm-crumb-sep', text: '›' });
		const span = row.createSpan({ cls: 'bm-crumb', attr: { 'aria-label': `Show from here. ${Platform.isMacOS ? 'Cmd' : 'Ctrl'}-click opens the note.` } });
		inlineText(span, c.text);
		span.addEventListener('click', (e) => {
			if (Keymap.isModEvent(e)) void view.openAt(ref.file, c.line, true);
			else view.expand(ref.file.path, block.origin, c.line);
		});
	});
	if (expanded) {
		const reset = row.createSpan({ cls: 'bm-crumb-reset', text: 'Collapse' });
		reset.addEventListener('click', () => view.expand(ref.file.path, block.origin, null));
	}
}

/** Breadcrumb text: Markdown stripped, links and tags kept as styled spans. */
function inlineText(el: HTMLElement, text: string) {
	const t = text.replace(/(\*\*|__|==|~~|\*|`)/g, '').trim();
	const re = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|\[([^\]]*)\]\([^)]*\)|#[^\s#,.;:!?]+/g;
	let last = 0;
	for (let m = re.exec(t); m; m = re.exec(t)) {
		if (m.index > last) el.appendText(t.substring(last, m.index));
		const shown = m[2] ?? m[1]?.split('#')[0] ?? m[3] ?? m[0];
		el.createSpan({ cls: m[0].startsWith('#') ? 'bm-crumb-tag' : 'bm-crumb-link', text: shown });
		last = re.lastIndex;
	}
	if (last < t.length) el.appendText(t.substring(last));
}

function decorate(view: BlockHost, ref: FileRefs, block: RefBlock, body: HTMLElement, vis: VisibleText) {
	const { app } = view;
	const sourcePath = ref.file.path;

	body.querySelectorAll('a').forEach((a) => {
		if (a.hasClass('internal-link')) {
			const href = a.getAttribute('data-href') ?? a.getAttribute('href') ?? '';
			a.removeAttribute('target');
			if (app.metadataCache.getFirstLinkpathDest(getLinkpath(href), sourcePath)?.path === view.target?.path) a.addClass('bm-hit');
			a.addEventListener('click', (e) => {
				e.preventDefault();
				void app.workspace.openLinkText(href, sourcePath, Keymap.isModEvent(e));
			});
			a.addEventListener('mouseover', (e) => {
				app.workspace.trigger('hover-link', { event: e, source: view.hoverSource, hoverParent: view.hoverParent, targetEl: a, linktext: href, sourcePath });
			});
		} else if (a.hasClass('tag')) {
			a.addEventListener('click', (e) => {
				e.preventDefault();
				view.openSearch(`tag:${a.getText()}`);
			});
		}
	});

	// Rendered <li>s come out in the same order as the list item lines we rendered.
	const lis = Array.from(body.querySelectorAll('li'));
	const aligned = lis.length === vis.itemLines.length;
	if (aligned) {
		lis.forEach((li, i) => {
			const line = vis.itemLines[i]!;
			const hidden = vis.collapsed.get(line);
			if (hidden === undefined) return;
			li.addClass('bm-collapsed');
			const fold = createSpan({ cls: 'bm-fold', text: '…', attr: { 'aria-label': `Show ${hidden} more` } });
			fold.addEventListener('click', () => view.setFold(sourcePath, line, true));
			const sub = Array.from(li.children).find((c) => c.tagName === 'UL' || c.tagName === 'OL');
			if (sub) li.insertBefore(fold, sub);
			else li.appendChild(fold);
		});
		// Collapsing an open item through the native indicator is remembered, like the "…" above.
		lis.forEach((li, i) => {
			const indicator = li.querySelector(':scope > .list-collapse-indicator');
			indicator?.addEventListener('click', (e) => {
				e.preventDefault();
				e.stopPropagation();
				view.setFold(sourcePath, vis.itemLines[i]!, false);
			});
		});
	}

	body.querySelectorAll('input.task-list-item-checkbox').forEach((cb) => {
		const li = cb.closest('li');
		const idx = li ? lis.indexOf(li) : -1;
		const line = aligned && idx >= 0 ? vis.itemLines[idx] : undefined;
		if (line === undefined) {
			(cb as HTMLInputElement).disabled = true;
			return;
		}
		cb.addEventListener('click', (e) => {
			e.preventDefault();
			void toggleTask(view, ref.file, line);
		});
	});

	if (ref.mentions) {
		const texts = ref.mentions.filter((m) => m.start >= block.start && m.start < block.end).map((m) => ref.content.substring(m.start, m.end));
		highlightText(body, texts);
	}
}

async function toggleTask(view: BlockHost, file: TFile, line: number) {
	try {
		await view.app.vault.process(file, (data) => {
			const lines = data.split('\n');
			const m = /^(\s*(?:[-*+]|\d+[.)])\s+\[)(.)(\])/.exec(lines[line] ?? '');
			if (!m) throw new Error('the line has changed in the note');
			lines[line] = m[1]! + (m[2] === ' ' ? 'x' : ' ') + m[3]! + lines[line]!.slice(m[0].length);
			return lines.join('\n');
		});
	} catch (e) {
		new Notice(`Couldn't toggle the task: ${(e as Error).message}`);
	}
}

function highlightText(root: HTMLElement, texts: string[]) {
	const lower = [...new Set(texts.map((t) => t.toLowerCase()))].filter(Boolean);
	if (!lower.length) return;
	const walker = activeDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const nodes: Text[] = [];
	// Text inside a link is a linked reference, not a mention.
	while (walker.nextNode()) if (!walker.currentNode.parentElement?.closest('a')) nodes.push(walker.currentNode as Text);
	for (let node of nodes) {
		for (;;) {
			const low = (node.nodeValue ?? '').toLowerCase();
			let best = -1;
			let len = 0;
			for (const t of lower) {
				const i = low.indexOf(t);
				if (i >= 0 && (best < 0 || i < best)) {
					best = i;
					len = t.length;
				}
			}
			if (best < 0) break;
			const hit = node.splitText(best);
			const rest = hit.splitText(len);
			hit.replaceWith(createSpan({ cls: 'bm-hit', text: hit.nodeValue ?? '' }));
			node = rest;
		}
	}
}
