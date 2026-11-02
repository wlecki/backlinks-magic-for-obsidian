import { App, CachedMetadata, getLinkpath, moment, TFile } from 'obsidian';
import type { BacklinksMagicSettings } from '../settings';
import { findBlocks, RefBlock } from './blocks';

export interface Mention {
	start: number;
	end: number;
}

export interface FileRefs {
	file: TFile;
	content: string;
	cache: CachedMetadata;
	blocks: RefBlock[];
	/** Frontmatter properties that link to the target. */
	props: string[];
	/** Journal date as YYYYMMDD, or null for a regular page. */
	journal: number | null;
	/** Unlinked references only: the plain-text mentions. */
	mentions?: Mention[];
}

/** Linked references: every note that links to `target`, with the referencing blocks. */
export async function linkedReferences(
	app: App,
	target: TFile,
	settings: BacklinksMagicSettings,
	expansions: Map<string, Map<number, number>>,
): Promise<FileRefs[]> {
	const out: FileRefs[] = [];
	const resolved = app.metadataCache.resolvedLinks;
	for (const src in resolved) {
		if (src === target.path || !resolved[src]?.[target.path]) continue;
		const file = app.vault.getFileByPath(src);
		const cache = file && app.metadataCache.getFileCache(file);
		if (!file || !cache || file.extension !== 'md') continue;
		const isTarget = (link: string) => app.metadataCache.getFirstLinkpathDest(getLinkpath(link), src)?.path === target.path;
		const hits = [...(cache.links ?? []), ...(cache.embeds ?? [])]
			.filter((l) => isTarget(l.link))
			.map((l) => l.position.start.offset);
		const props = [...new Set((cache.frontmatterLinks ?? []).filter((l) => isTarget(l.link)).map((l) => l.key.split('.')[0] ?? l.key))];
		if (!hits.length && !props.length) continue;
		const content = await app.vault.cachedRead(file);
		const blocks = findBlocks(content, cache, hits, settings.crumbHeadings, expansions.get(src));
		out.push({ file, content, cache, blocks, props, journal: journalDate(app, file, settings) });
	}
	return sortRefs(out);
}

/** The names a note goes by: its file name and its aliases. */
export function namesOf(app: App, file: TFile): string[] {
	const fm = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
	const raw: unknown = fm.aliases ?? fm.alias ?? [];
	const list = (Array.isArray(raw) ? raw : String(raw).split(',')).map((x) => String(x).trim()).filter(Boolean);
	const out: string[] = [];
	for (const n of [file.basename, ...list]) if (!out.some((x) => x.toLowerCase() === n.toLowerCase())) out.push(n);
	return out;
}

const WORD_RE = /[\p{L}\p{N}_]/u;

/** Plain-text mentions of any of `names`, outside links, code and frontmatter. */
export function findMentions(content: string, cache: CachedMetadata, names: string[]): Mention[] {
	const skip: Mention[] = [];
	if (cache.frontmatterPosition) skip.push({ start: 0, end: cache.frontmatterPosition.end.offset });
	for (const l of [...(cache.links ?? []), ...(cache.embeds ?? []), ...(cache.tags ?? [])]) skip.push({ start: l.position.start.offset, end: l.position.end.offset });
	for (const s of cache.sections ?? []) {
		if (s.type === 'code' || s.type === 'math') skip.push({ start: s.position.start.offset, end: s.position.end.offset });
	}
	const skipped = (a: number, b: number) => skip.some((s) => a < s.end && b > s.start);

	const lower = content.toLowerCase();
	const found: Mention[] = [];
	// Longest names first, so "Project Alpha" wins over "Project".
	for (const name of [...names].sort((a, b) => b.length - a.length)) {
		const needle = name.toLowerCase();
		if (!needle) continue;
		for (let i = lower.indexOf(needle); i >= 0; i = lower.indexOf(needle, i + 1)) {
			const end = i + needle.length;
			if (WORD_RE.test(content.charAt(i - 1)) || WORD_RE.test(content.charAt(end))) continue;
			if (content.substring(i, end).toLowerCase() !== needle) continue;
			if (skipped(i, end) || found.some((m) => i < m.end && end > m.start)) continue;
			found.push({ start: i, end });
		}
	}
	return found.sort((a, b) => a.start - b.start);
}

/** Unlinked references: notes that mention the target's name or an alias without linking it. */
export async function unlinkedReferences(
	app: App,
	target: TFile,
	settings: BacklinksMagicSettings,
	expansions: Map<string, Map<number, number>>,
): Promise<FileRefs[]> {
	const names = namesOf(app, target);
	const out: FileRefs[] = [];
	for (const file of app.vault.getMarkdownFiles()) {
		if (file.path === target.path) continue;
		const cache = app.metadataCache.getFileCache(file);
		if (!cache) continue;
		const content = await app.vault.cachedRead(file);
		const mentions = findMentions(content, cache, names);
		if (!mentions.length) continue;
		const blocks = findBlocks(content, cache, mentions.map((m) => m.start), settings.crumbHeadings, expansions.get(file.path));
		if (!blocks.length) continue;
		out.push({ file, content, cache, blocks, props: [], journal: journalDate(app, file, settings), mentions });
	}
	return sortRefs(out);
}

/** Pages first, most recently modified first; then daily notes, newest first. */
function sortRefs(refs: FileRefs[]): FileRefs[] {
	return refs.sort((a, b) => {
		if ((a.journal === null) !== (b.journal === null)) return a.journal === null ? -1 : 1;
		if (a.journal !== null && b.journal !== null) return b.journal - a.journal;
		return b.file.stat.mtime - a.file.stat.mtime;
	});
}

interface DailyNotesOptions {
	folder?: string;
	format?: string;
}

/** Daily notes folder and format: from the settings, or from the core Daily notes plugin. */
function journalConfig(app: App, settings: BacklinksMagicSettings): { folder: string; format: string } {
	let folder = settings.journalFolder.trim();
	let format = settings.journalFormat.trim();
	if (!folder && !format) {
		// Not part of the public API, so read it defensively.
		const internal = (app as unknown as { internalPlugins?: { getPluginById(id: string): { instance?: { options?: DailyNotesOptions } } | null } }).internalPlugins;
		const options = internal?.getPluginById('daily-notes')?.instance?.options;
		folder = options?.folder ?? '';
		format = options?.format ?? '';
	}
	return { folder: folder.replace(/^\/+|\/+$/g, ''), format: format || 'YYYY-MM-DD' };
}

// Obsidian types `moment` as a namespace import of the moment package. With esModuleInterop on,
// that type has no call signature, so we describe the part we use ourselves.
interface ParsedDate {
	isValid(): boolean;
	year(): number;
	month(): number;
	date(): number;
}
const parseDate = moment as unknown as (input: string, format: string, strict: boolean) => ParsedDate;

export function journalDate(app: App, file: TFile, settings: BacklinksMagicSettings): number | null {
	const { folder, format } = journalConfig(app, settings);
	const path = file.path.replace(/\.md$/, '');
	if (folder && !path.startsWith(folder + '/')) return null;
	// A format with slashes (YYYY/MM/YYYY-MM-DD) is matched against the path inside the folder.
	const name = format.includes('/') ? (folder ? path.slice(folder.length + 1) : path) : file.basename;
	const d = parseDate(name, format, true);
	return d.isValid() ? d.year() * 10000 + (d.month() + 1) * 100 + d.date() : null;
}
