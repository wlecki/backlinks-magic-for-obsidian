import { App, PluginSettingTab, Setting } from 'obsidian';
import type BacklinksMagic from './main';

export interface BacklinksMagicSettings {
	/** Also show the references at the bottom of each note. */
	inlineReferences: boolean;
	/** Include the headings a block sits under in its breadcrumbs. */
	crumbHeadings: boolean;
	/** How many levels of child blocks are open by default. */
	childDepth: number;
	/** Daily notes folder and format. Both empty: use the core Daily notes plugin. */
	journalFolder: string;
	journalFormat: string;
	/** Set once the view has been placed in the right sidebar on first run. */
	viewPlaced: boolean;
}

export const DEFAULT_SETTINGS: BacklinksMagicSettings = {
	inlineReferences: true,
	crumbHeadings: true,
	childDepth: 1,
	journalFolder: '',
	journalFormat: '',
	viewPlaced: false,
};

export class BacklinksMagicSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: BacklinksMagic) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		const save = async () => {
			await this.plugin.saveSettings();
			this.plugin.refreshViews();
		};

		new Setting(containerEl)
			.setName('Show linked references under notes')
			.setDesc('Show them at the bottom of each note, like Logseq, and in the sidebar. If the core backlinks plugin also shows them in the document, turn that off, or you get two lists.')
			.addToggle((t) => t.setValue(this.plugin.settings.inlineReferences).onChange(async (v) => {
				this.plugin.settings.inlineReferences = v;
				await this.plugin.saveSettings();
				this.plugin.updateInline();
			}));

		// The core Backlinks tab shows the same links. We only close it when the user asks.
		const coreTabs = this.app.workspace.getLeavesOfType('backlink');
		if (coreTabs.length) {
			const row = new Setting(containerEl)
				.setName('Core backlinks tab')
				.setDesc('The sidebar view of this plugin replaces it. Closing it keeps the core plugin on, so the backlink count in the status bar still works.')
				.addButton((b) => b.setButtonText('Close tab').onClick(() => {
					for (const leaf of coreTabs) leaf.detach();
					row.settingEl.remove();
				}));
		}

		new Setting(containerEl)
			.setName('Headings in breadcrumbs')
			.setDesc('Show the headings a block sits under, not only its parent blocks.')
			.addToggle((t) => t.setValue(this.plugin.settings.crumbHeadings).onChange(async (v) => {
				this.plugin.settings.crumbHeadings = v;
				await save();
			}));

		new Setting(containerEl)
			.setName('Open child levels')
			.setDesc('How many levels of children are open under a referencing block. Deeper levels are collapsed.')
			.addSlider((s) => s.setLimits(0, 5, 1).setValue(this.plugin.settings.childDepth).onChange(async (v) => {
				this.plugin.settings.childDepth = v;
				await save();
			}));

		new Setting(containerEl).setName('Daily notes').setHeading();

		new Setting(containerEl)
			.setName('Folder')
			.setDesc('Leave folder and format empty to use the settings of the core plugin.')
			.addText((t) => t.setValue(this.plugin.settings.journalFolder).onChange(async (v) => {
				this.plugin.settings.journalFolder = v;
				await save();
			}));

		new Setting(containerEl)
			.setName('Date format')
			.setDesc('Moment.js format, for example YYYY-MM-DD.')
			.addText((t) => t.setValue(this.plugin.settings.journalFormat).onChange(async (v) => {
				this.plugin.settings.journalFormat = v;
				await save();
			}));
	}
}
