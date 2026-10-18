import { Plugin } from 'obsidian';
import { BacklinksMagicSettings, BacklinksMagicSettingTab, DEFAULT_SETTINGS } from './settings';
import { InlineReferences } from './ui/inline';
import { ReferencesView, VIEW_TYPE } from './ui/view';

export default class BacklinksMagic extends Plugin {
	settings!: BacklinksMagicSettings;
	private inline = new InlineReferences(this);

	async onload() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, (await this.loadData()) as Partial<BacklinksMagicSettings>);
		this.registerView(VIEW_TYPE, (leaf) => new ReferencesView(leaf, this));
		this.registerHoverLinkSource(VIEW_TYPE, { display: 'Linked references', defaultMod: true });
		this.addRibbonIcon('links-coming-in', 'Open linked references', () => this.activateView());
		this.addCommand({
			id: 'open-linked-references',
			name: 'Open linked references',
			callback: () => this.activateView(),
		});
		this.addSettingTab(new BacklinksMagicSettingTab(this.app, this));

		// Mode switches come as layout changes.
		const update = () => this.inline.update();
		this.registerEvent(this.app.workspace.on('layout-change', update));
		this.registerEvent(this.app.workspace.on('file-open', update));
		this.register(() => this.inline.detachAll());

		// Put the view in the right sidebar once, on first run. After that the workspace remembers it.
		this.app.workspace.onLayoutReady(async () => {
			update();
			if (this.settings.viewPlaced) return;
			if (!this.app.workspace.getLeavesOfType(VIEW_TYPE).length) {
				await this.app.workspace.getRightLeaf(false)?.setViewState({ type: VIEW_TYPE, active: false });
			}
			this.settings.viewPlaced = true;
			await this.saveSettings();
		});
	}

	async activateView() {
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
		if (!leaf) {
			leaf = workspace.getRightLeaf(false) ?? undefined;
			await leaf?.setViewState({ type: VIEW_TYPE, active: true });
		}
		if (leaf) await workspace.revealLeaf(leaf);
	}

	refreshViews() {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
			if (leaf.view instanceof ReferencesView) leaf.view.requestRefresh();
		}
		this.inline.refresh();
	}

	updateInline() {
		this.inline.update();
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}
