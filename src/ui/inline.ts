import { MarkdownView } from 'obsidian';
import type BacklinksMagic from '../main';
import { ReferencesPanel } from './panel';

/** Class on a markdown view's container while it shows the panel. */
const HOST_CLASS = 'bm-has-inline';

/**
 * Linked references under each open note, like Logseq.
 *
 * The panel is a plain element placed where Obsidian puts its own in-document backlinks:
 * after the editor content in the editor's sizer, and in the reading view's footer.
 * It is outside CodeMirror's document, so the editor doesn't measure it, rebuild it
 * or handle its events, and editing a block in the panel can't move the editor.
 */
export class InlineReferences {
	private panels = new Map<MarkdownView, ReferencesPanel>();

	constructor(private plugin: BacklinksMagic) {}

	/** Attach panels to the open notes, follow file and mode changes, drop panels of closed views. */
	update() {
		const views = new Set<MarkdownView>();
		if (this.plugin.settings.inlineReferences) {
			for (const leaf of this.plugin.app.workspace.getLeavesOfType('markdown')) {
				if (leaf.view instanceof MarkdownView && leaf.view.file) views.add(leaf.view);
			}
		}
		for (const view of [...this.panels.keys()]) if (!views.has(view)) this.detach(view);
		for (const view of views) this.attach(view);
	}

	refresh() {
		for (const panel of this.panels.values()) panel.requestRefresh();
	}

	detachAll() {
		for (const view of [...this.panels.keys()]) this.detach(view);
	}

	private attach(view: MarkdownView) {
		let panel = this.panels.get(view);
		if (!panel) {
			const el = createDiv({ cls: 'bm-inline' });
			// Keep the editor from treating clicks in the panel as clicks below its last line.
			el.addEventListener('mousedown', (e) => e.stopPropagation());
			panel = new ReferencesPanel(this.plugin.app, this.plugin, el, () => el.closest<HTMLElement>('.cm-scroller, .markdown-preview-view'));
			view.addChild(panel);
			this.panels.set(view, panel);
		}
		this.place(view, panel.containerEl);
		panel.setTarget(view.file);
	}

	private place(view: MarkdownView, el: HTMLElement) {
		if (view.getMode() === 'preview') {
			const sizer = view.previewMode.containerEl.querySelector('.markdown-preview-sizer');
			const host = sizer?.querySelector(':scope > .mod-footer') ?? sizer;
			if (host && el.parentElement !== host) host.appendChild(el);
		} else {
			const content = view.contentEl.querySelector('.cm-sizer > .cm-contentContainer');
			if (content && content.nextElementSibling !== el) content.after(el);
		}
		view.containerEl.addClass(HOST_CLASS);
	}

	private detach(view: MarkdownView) {
		const panel = this.panels.get(view);
		if (!panel) return;
		view.removeChild(panel);
		panel.containerEl.remove();
		view.containerEl.removeClass(HOST_CLASS);
		this.panels.delete(view);
	}
}
