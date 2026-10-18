import { ItemView, WorkspaceLeaf } from 'obsidian';
import type BacklinksMagic from '../main';
import { ReferencesPanel, VIEW_TYPE } from './panel';

export { VIEW_TYPE };

/** The sidebar view: the references of the active note, like the core backlinks pane. */
export class ReferencesView extends ItemView {
	private panel: ReferencesPanel;

	constructor(leaf: WorkspaceLeaf, plugin: BacklinksMagic) {
		super(leaf);
		this.panel = new ReferencesPanel(this.app, plugin, this.contentEl, () => this.contentEl);
	}

	getViewType() {
		return VIEW_TYPE;
	}

	getDisplayText() {
		return 'Linked references';
	}

	getIcon() {
		return 'links-coming-in';
	}

	async onOpen() {
		this.contentEl.addClass('bm-view');
		this.addChild(this.panel);
		this.registerEvent(this.app.workspace.on('file-open', () => this.follow()));
		this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.follow()));
		this.follow();
		if (!this.panel.target) await this.panel.render();
	}

	private follow() {
		const f = this.app.workspace.getActiveFile();
		if (f && f.extension === 'md') this.panel.setTarget(f);
	}

	requestRefresh() {
		this.panel.requestRefresh();
	}
}
