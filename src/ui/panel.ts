import { App, Component, debounce, getLinkpath, Keymap, Notice, PaneType, setIcon, TAbstractFile, TFile } from 'obsidian';
import type BacklinksMagic from '../main';
import { findBlocks, FoldState, RefBlock } from '../model/blocks';
import { FileRefs, linkedReferences, namesOf, unlinkedReferences } from '../model/references';
import { BlockHost, renderBlock } from './block';

/** View type of the sidebar view, also the hover link source of both panels. */
export const VIEW_TYPE = 'backlinks-magic-references';

/** Files rendered before a "Show more" button. */
const PAGE_SIZE = 30;

/** Per-target UI state. Reset when the panel follows another note. */
interface UiState {
	collapsedFiles: Set<string>;
	/** path → (block origin line → breadcrumb line it's expanded to) */
	expansions: Map<string, Map<number, number>>;
	/** path → (list item line → open) */
	folds: Map<string, Map<number, boolean>>;
	include: Set<string>;
	exclude: Set<string>;
	filtersOpen: boolean;
	unlinkedOpen: boolean;
	limit: number;
}

const freshState = (): UiState => ({
	collapsedFiles: new Set(),
	expansions: new Map(),
	folds: new Map(),
	include: new Set(),
	exclude: new Set(),
	filtersOpen: false,
	unlinkedOpen: false,
	limit: PAGE_SIZE,
});

/**
 * The linked and unlinked references of one note, rendered into `containerEl`.
 * Hosted by the sidebar view and by the panel under each note.
 */
export class ReferencesPanel extends Component implements BlockHost {
	readonly hoverSource = VIEW_TYPE;
	readonly hoverParent = this;
	target: TFile | null = null;
	private state = freshState();
	private linked: FileRefs[] = [];
	private unlinked: FileRefs[] | null = null;
	/** The unlinked scan reads every note, so it's only redone when a note changed. */
	private unlinkedDirty = true;
	/** The target's names at the last render. Edits to the target matter only when these change. */
	private names = '';
	/** Components of the blocks on screen, and of the render being built. */
	private shown: Component[] = [];
	private building: Component[] = [];
	private generation = 0;
	private editing = false;
	private pending = false;
	private refreshSoon = debounce(() => void this.render(), 300, true);

	/** `scrollEl` is the element that scrolls the panel, so a re-render keeps its position. */
	constructor(readonly app: App, private plugin: BacklinksMagic, readonly containerEl: HTMLElement, private scrollEl: () => HTMLElement | null) {
		super();
	}

	onload() {
		this.registerEvent(this.app.metadataCache.on('changed', (f) => this.onFileChanged(f)));
		this.registerEvent(this.app.metadataCache.on('resolve', (f) => this.onFileChanged(f)));
		this.registerEvent(this.app.vault.on('delete', (f) => this.onFileChanged(f)));
		this.registerEvent(this.app.vault.on('rename', (f) => this.onFileChanged(f)));
	}

	onunload() {
		this.generation++;
		this.shown = [];
		this.containerEl.empty();
	}

	setTarget(file: TFile | null) {
		if (file === this.target) return;
		this.target = file;
		this.state = freshState();
		this.unlinked = null;
		this.unlinkedDirty = true;
		void this.render();
	}

	private onFileChanged(f: TAbstractFile) {
		const t = this.target;
		if (!t) return;
		// Typing in the target itself changes nothing here, unless its name or aliases changed.
		const relevant = (f.path === t.path && this.nameKey(t) !== this.names)
			|| (f.path !== t.path && !!this.app.metadataCache.resolvedLinks[f.path]?.[t.path])
			|| this.linked.some((r) => r.file.path === f.path)
			|| !!this.unlinked?.some((r) => r.file.path === f.path);
		if (relevant) this.requestRefresh();
	}

	private nameKey(t: TFile) {
		return namesOf(this.app, t).join('\n');
	}

	requestRefresh() {
		this.unlinkedDirty = true;
		if (this.editing) this.pending = true;
		else this.refreshSoon();
	}

	// ---------- BlockHost ----------

	foldState(path: string): FoldState {
		let manual = this.state.folds.get(path);
		if (!manual) this.state.folds.set(path, (manual = new Map<number, boolean>()));
		return { manual, depth: this.plugin.settings.childDepth };
	}

	setFold(path: string, line: number, open: boolean) {
		this.foldState(path).manual.set(line, open);
		void this.render();
	}

	isExpanded(path: string, origin: number) {
		return !!this.state.expansions.get(path)?.has(origin);
	}

	/** Expand a block to one of its breadcrumbs, or back to itself with `line` null. */
	expand(path: string, origin: number, line: number | null) {
		let map = this.state.expansions.get(path);
		if (!map) this.state.expansions.set(path, (map = new Map<number, number>()));
		if (line === null) map.delete(origin);
		else map.set(origin, line);
		void this.render();
	}

	/** A component owning one rendered block, unloaded on the next render. */
	renderChild(): Component {
		const c = this.addChild(new Component());
		this.building.push(c);
		return c;
	}

	beginEdit() {
		this.editing = true;
	}

	endEdit(changed: boolean) {
		this.editing = false;
		// After a save the metadata cache reports the change and triggers the refresh.
		if (changed) this.pending = true;
		if (this.pending) {
			this.pending = false;
			this.refreshSoon();
		} else void this.render();
	}

	async openAt(file: TFile, line: number, newLeaf: PaneType | boolean) {
		await this.app.workspace.getLeaf(newLeaf).openFile(file, { eState: { line } });
	}

	openSearch(query: string) {
		// Global search has no public API.
		const internal = (this.app as unknown as { internalPlugins?: { getPluginById(id: string): { instance?: { openGlobalSearch?(q: string): void } } | null } }).internalPlugins;
		internal?.getPluginById('global-search')?.instance?.openGlobalSearch?.(query);
	}

	/** Turn the plain-text mentions in an unlinked block into links. */
	async linkMentions(ref: FileRefs, block: RefBlock) {
		const target = this.target;
		if (!target || !ref.mentions) return;
		const mentions = ref.mentions.filter((m) => m.start >= block.start && m.start < block.end);
		let ok = false;
		await this.app.vault.process(ref.file, (data) => {
			if (data !== ref.content) return data;
			ok = true;
			let out = data;
			for (const m of [...mentions].reverse()) {
				const text = data.substring(m.start, m.end);
				const link = this.app.fileManager.generateMarkdownLink(target, ref.file.path, undefined, text === target.basename ? undefined : text);
				out = out.substring(0, m.start) + link + out.substring(m.end);
			}
			return out;
		});
		if (!ok) new Notice('The note changed in the meantime. Refreshing, try again.');
		this.requestRefresh();
	}

	// ---------- Rendering ----------

	async render() {
		const gen = ++this.generation;
		const target = this.target;
		const settings = this.plugin.settings;
		const linked = target ? await linkedReferences(this.app, target, settings, this.state.expansions) : [];
		let unlinked: FileRefs[] | null = null;
		if (target && this.state.unlinkedOpen) {
			if (this.unlinkedDirty || !this.unlinked) unlinked = await unlinkedReferences(this.app, target, settings, this.state.expansions);
			else {
				unlinked = this.unlinked.map((r) => ({
					...r,
					blocks: findBlocks(r.content, r.cache, (r.mentions ?? []).map((m) => m.start), settings.crumbHeadings, this.state.expansions.get(r.file.path)),
				}));
			}
		}
		if (gen !== this.generation) return;
		this.linked = linked;
		this.unlinked = unlinked;
		this.names = target ? this.nameKey(target) : '';
		if (unlinked) this.unlinkedDirty = false;

		// Blocks register their components synchronously while the DOM is built, before the awaits below.
		const mine: Component[] = (this.building = []);
		const root = createDiv({ cls: 'bm-root' });
		const jobs: Promise<void>[] = [];
		if (!target) root.createDiv({ cls: 'bm-empty', text: 'Open a note to see its linked references.' });
		else {
			this.renderLinked(root, linked, jobs);
			this.renderUnlinked(root, unlinked, jobs);
		}
		await Promise.all(jobs);
		if (gen !== this.generation) {
			for (const c of mine) this.removeChild(c);
			return;
		}
		const scroller = this.scrollEl();
		const scroll = scroller?.scrollTop ?? 0;
		this.containerEl.empty();
		this.containerEl.appendChild(root);
		if (scroller) scroller.scrollTop = scroll;
		for (const c of this.shown) this.removeChild(c);
		this.shown = mine;
	}

	/** Filter keys of a block: the note it's in, and the pages and tags it mentions (except the target). */
	private blockKeys(ref: FileRefs, block: RefBlock | null): Set<string> {
		const keys = new Set([ref.file.path]);
		if (!block) return keys;
		const inBlock = (o: number) => o >= block.start && o < block.end;
		for (const l of [...(ref.cache.links ?? []), ...(ref.cache.embeds ?? [])]) {
			if (!inBlock(l.position.start.offset)) continue;
			const dest = this.app.metadataCache.getFirstLinkpathDest(getLinkpath(l.link), ref.file.path);
			if (dest && dest.path !== this.target?.path) keys.add(dest.path);
		}
		for (const t of ref.cache.tags ?? []) if (inBlock(t.position.start.offset)) keys.add(t.tag.toLowerCase());
		return keys;
	}

	private renderLinked(root: HTMLElement, refs: FileRefs[], jobs: Promise<void>[]) {
		const st = this.state;
		const keyed = refs.map((ref) => ({
			ref,
			blocks: ref.blocks.map((b) => ({ block: b, keys: this.blockKeys(ref, b) })),
			fileKeys: this.blockKeys(ref, null),
		}));
		const passes = (keys: Set<string>) => [...st.include].every((k) => keys.has(k)) && ![...st.exclude].some((k) => keys.has(k));
		const visible = keyed
			.map((k) => ({
				ref: k.ref,
				blocks: k.blocks.filter((b) => passes(b.keys)).map((b) => b.block),
				props: passes(k.fileKeys) ? k.ref.props : [],
			}))
			.filter((v) => v.blocks.length || v.props.length);

		const total = refs.reduce((n, r) => n + r.blocks.length + (r.props.length ? 1 : 0), 0);
		const shown = visible.reduce((n, r) => n + r.blocks.length + (r.props.length ? 1 : 0), 0);
		const filtering = st.include.size + st.exclude.size > 0;

		const head = root.createDiv({ cls: 'bm-header' });
		head.createDiv({ cls: 'bm-title', text: filtering ? `Linked references · ${shown} of ${total}` : `Linked references · ${total}` });
		const filterBtn = head.createDiv({ cls: 'clickable-icon bm-filter-btn', attr: { 'aria-label': 'Filter by page or tag' } });
		setIcon(filterBtn, 'filter');
		filterBtn.toggleClass('is-active', filtering);
		filterBtn.addEventListener('click', () => {
			st.filtersOpen = !st.filtersOpen;
			void this.render();
		});

		if (st.filtersOpen) {
			const counts = new Map<string, number>();
			for (const k of keyed) {
				const all = k.blocks.length ? k.blocks.map((b) => b.keys) : [k.fileKeys];
				for (const keys of all) for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
			}
			this.renderChips(root, counts);
		}

		if (!refs.length) {
			root.createDiv({ cls: 'bm-empty', text: 'No linked references.' });
			return;
		}
		const groups = root.createDiv({ cls: 'bm-groups' });
		for (const v of visible.slice(0, st.limit)) this.renderGroup(groups, v.ref, v.blocks, v.props, jobs);
		if (visible.length > st.limit) {
			const more = groups.createEl('button', { cls: 'bm-more', text: `Show ${Math.min(PAGE_SIZE, visible.length - st.limit)} more notes` });
			more.addEventListener('click', () => {
				st.limit += PAGE_SIZE;
				void this.render();
			});
		}
	}

	private renderChips(root: HTMLElement, counts: Map<string, number>) {
		const st = this.state;
		const box = root.createDiv({ cls: 'bm-chips' });
		box.createDiv({ cls: 'bm-chips-hint', text: 'Click to include, shift-click to exclude.' });
		const label = (key: string) => (key.startsWith('#') ? key : (this.app.vault.getFileByPath(key)?.basename ?? key));
		const keys = [...counts.keys()].sort((a, b) => (counts.get(b)! - counts.get(a)!) || label(a).localeCompare(label(b)));
		for (const key of keys) {
			const chip = box.createDiv({ cls: 'bm-chip' });
			chip.toggleClass('is-included', st.include.has(key));
			chip.toggleClass('is-excluded', st.exclude.has(key));
			chip.createSpan({ cls: 'bm-chip-name', text: label(key) });
			chip.createSpan({ cls: 'bm-chip-count', text: String(counts.get(key)) });
			chip.addEventListener('click', (e) => {
				const [on, off] = e.shiftKey ? [st.exclude, st.include] : [st.include, st.exclude];
				off.delete(key);
				if (on.has(key)) on.delete(key);
				else on.add(key);
				void this.render();
			});
		}
		if (st.include.size || st.exclude.size) {
			const clear = box.createDiv({ cls: 'bm-chip bm-chip-clear', text: 'Clear' });
			clear.addEventListener('click', () => {
				st.include.clear();
				st.exclude.clear();
				void this.render();
			});
		}
	}

	private renderGroup(parent: HTMLElement, ref: FileRefs, blocks: RefBlock[], props: string[], jobs: Promise<void>[]) {
		const path = ref.file.path;
		const collapsed = this.state.collapsedFiles.has(path);
		const group = parent.createDiv({ cls: 'bm-group' });
		group.toggleClass('is-collapsed', collapsed);
		const head = group.createDiv({ cls: 'bm-group-head' });
		const chevron = head.createDiv({ cls: 'bm-chevron clickable-icon' });
		setIcon(chevron, collapsed ? 'chevron-right' : 'chevron-down');
		chevron.addEventListener('click', () => {
			if (collapsed) this.state.collapsedFiles.delete(path);
			else this.state.collapsedFiles.add(path);
			void this.render();
		});
		const title = head.createDiv({ cls: 'bm-group-title', text: ref.file.basename });
		title.addEventListener('click', (e) => void this.app.workspace.getLeaf(Keymap.isModEvent(e)).openFile(ref.file));
		title.addEventListener('mouseover', (e) => {
			this.app.workspace.trigger('hover-link', { event: e, source: this.hoverSource, hoverParent: this, targetEl: title, linktext: path, sourcePath: '' });
		});
		if (blocks.length > 1) head.createDiv({ cls: 'bm-group-count', text: String(blocks.length) });
		if (collapsed) return;

		const body = group.createDiv({ cls: 'bm-group-body' });
		if (props.length) body.createDiv({ cls: 'bm-props', text: `Linked from ${props.length > 1 ? 'properties' : 'property'}: ${props.join(', ')}` });
		for (const b of blocks) jobs.push(renderBlock(this, ref, b, body));
	}

	private renderUnlinked(root: HTMLElement, refs: FileRefs[] | null, jobs: Promise<void>[]) {
		const st = this.state;
		const section = root.createDiv({ cls: 'bm-unlinked' });
		const head = section.createDiv({ cls: 'bm-header bm-unlinked-head' });
		const chevron = head.createDiv({ cls: 'bm-chevron' });
		setIcon(chevron, st.unlinkedOpen ? 'chevron-down' : 'chevron-right');
		const count = refs ? ` · ${refs.reduce((n, r) => n + r.blocks.length, 0)}` : '';
		head.createDiv({ cls: 'bm-title', text: `Unlinked references${count}` });
		head.addEventListener('click', () => {
			st.unlinkedOpen = !st.unlinkedOpen;
			void this.render();
		});
		if (!refs) return;
		if (!refs.length) {
			section.createDiv({ cls: 'bm-empty', text: 'No unlinked references.' });
			return;
		}
		const groups = section.createDiv({ cls: 'bm-groups' });
		for (const ref of refs) this.renderGroup(groups, ref, ref.blocks, [], jobs);
	}
}
