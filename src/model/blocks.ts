import type { CachedMetadata, HeadingCache, ListItemCache, SectionCache } from 'obsidian';

// The block model: given a note and the offsets where it references the target,
// work out which block each reference lives in (a list item with all its children,
// a heading with its whole section, or a plain section), plus its breadcrumbs.
// Pure functions over the metadata cache, no DOM and no Obsidian runtime.

export interface Crumb {
	line: number;
	text: string;
}

export type BlockKind = 'list' | 'heading' | 'section';

export interface RefBlock {
	kind: BlockKind;
	/** Offsets into the note, [start, end). start is at a line start, end has trailing whitespace trimmed. */
	start: number;
	end: number;
	startLine: number;
	endLine: number;
	/** Indentation of the first line, stripped before rendering and editing. */
	indent: string;
	crumbs: Crumb[];
	/** Offsets of the references inside this block. */
	hits: number[];
	/** startLine of the block before any breadcrumb expansion. Used as the key for UI state. */
	origin: number;
}

const BULLET_RE = /^\s*([-*+]|\d+[.)])\s+(\[.\]\s+)?/;
const BLOCK_ID_RE = /\s+\^[\w-]+\s*$/;

const lineStart = (it: ListItemCache) => it.position.start.offset - it.position.start.col;
const lineOf = (it: ListItemCache) => it.position.start.line;

/** Line number of the character at `offset`. */
export function offsetToLine(content: string, offset: number): number {
	let line = 0;
	for (let i = content.indexOf('\n'); i >= 0 && i < offset; i = content.indexOf('\n', i + 1)) line++;
	return line;
}

function trimEnd(content: string, start: number, end: number): number {
	while (end > start && /\s/.test(content.charAt(end - 1))) end--;
	return end;
}

/**
 * First list item on each line. "- 1. text" parses as two items on one line,
 * and the inner one has the line itself as parent, so only the outer one counts.
 */
export function itemsByLine(items: ListItemCache[]): Map<number, ListItemCache> {
	const byLine = new Map<number, ListItemCache>();
	for (const it of items) if (!byLine.has(lineOf(it))) byLine.set(lineOf(it), it);
	return byLine;
}

/** Deepest list item whose own lines contain `offset` (an item's position excludes its children). */
function itemAt(items: ListItemCache[], byLine: Map<number, ListItemCache>, offset: number): ListItemCache | null {
	let found: ListItemCache | null = null;
	for (const it of items) {
		if (lineStart(it) > offset) break;
		if (offset <= it.position.end.offset) found = it;
	}
	return found ? (byLine.get(lineOf(found)) ?? found) : null;
}

/** Ancestors of `item`, outermost first. Stops on loops. */
function chainOf(byLine: Map<number, ListItemCache>, item: ListItemCache): ListItemCache[] {
	const chain: ListItemCache[] = [];
	const seen = new Set([lineOf(item)]);
	for (let p = item.parent; p >= 0 && !seen.has(p) && chain.length < 100; ) {
		const parent = byLine.get(p);
		if (!parent) break;
		seen.add(p);
		chain.push(parent);
		p = parent.parent;
	}
	return chain.reverse();
}

/** End offset of a list item together with all its children. */
function subtreeEnd(items: ListItemCache[], byLine: Map<number, ListItemCache>, root: ListItemCache): number {
	const rootLine = lineOf(root);
	const inTree = new Set([rootLine]);
	let end = root.position.end.offset;
	for (const it of items) {
		if (lineOf(it) <= rootLine) continue;
		// The inner item of "- 1. text" belongs to a line that's already in.
		if (byLine.get(lineOf(it)) !== it) {
			if (inTree.has(lineOf(it))) end = Math.max(end, it.position.end.offset);
			continue;
		}
		if (!inTree.has(it.parent)) break;
		inTree.add(lineOf(it));
		end = Math.max(end, it.position.end.offset);
	}
	return end;
}

/** The headings a position sits under, outermost first. */
function headingStack(headings: HeadingCache[], before: number, belowLevel = 7): HeadingCache[] {
	const stack: HeadingCache[] = [];
	for (const h of headings) {
		if (h.position.start.offset >= before) break;
		while (stack.length && stack[stack.length - 1]!.level >= h.level) stack.pop();
		stack.push(h);
	}
	return stack.filter((h) => h.level < belowLevel);
}

function itemText(content: string, it: ListItemCache): string {
	const first = content.substring(lineStart(it), it.position.end.offset).split('\n')[0] ?? '';
	return first.replace(BULLET_RE, '').replace(BLOCK_ID_RE, '');
}

function headingEnd(content: string, headings: HeadingCache[], h: HeadingCache): number {
	const next = headings.find((x) => x.position.start.offset > h.position.start.offset && x.level <= h.level);
	return next ? next.position.start.offset : content.length;
}

function make(
	content: string,
	kind: BlockKind,
	start: number,
	end: number,
	crumbs: Crumb[],
): RefBlock {
	end = trimEnd(content, start, end);
	const startLine = offsetToLine(content, start);
	const indent = /^[ \t]*/.exec(content.substring(start, end))?.[0] ?? '';
	return { kind, start, end, startLine, endLine: offsetToLine(content, end), indent, crumbs, hits: [], origin: startLine };
}

function listBlock(content: string, cache: CachedMetadata, item: ListItemCache, withHeadings: boolean): RefBlock {
	const items = cache.listItems ?? [];
	const byLine = itemsByLine(items);
	const chain = chainOf(byLine, item);
	const outerStart = lineStart(chain[0] ?? item);
	const crumbs: Crumb[] = withHeadings
		? headingStack(cache.headings ?? [], outerStart).map((h) => ({ line: h.position.start.line, text: h.heading }))
		: [];
	for (const it of chain) crumbs.push({ line: lineOf(it), text: itemText(content, it) });
	return make(content, 'list', lineStart(item), subtreeEnd(items, byLine, item), crumbs);
}

function headingBlock(content: string, cache: CachedMetadata, h: HeadingCache, withHeadings: boolean): RefBlock {
	const headings = cache.headings ?? [];
	const crumbs = withHeadings
		? headingStack(headings, h.position.start.offset, h.level).map((x) => ({ line: x.position.start.line, text: x.heading }))
		: [];
	return make(content, 'heading', h.position.start.offset, headingEnd(content, headings, h), crumbs);
}

function sectionBlock(content: string, cache: CachedMetadata, sec: SectionCache, withHeadings: boolean): RefBlock {
	const start = sec.position.start.offset - sec.position.start.col;
	const crumbs = withHeadings
		? headingStack(cache.headings ?? [], start).map((h) => ({ line: h.position.start.line, text: h.heading }))
		: [];
	return make(content, 'section', start, sec.position.end.offset, crumbs);
}

/** The block a single reference at `offset` belongs to, or null (for example inside frontmatter). */
export function blockAtOffset(content: string, cache: CachedMetadata, offset: number, withHeadings: boolean): RefBlock | null {
	const items = cache.listItems ?? [];
	const item = itemAt(items, itemsByLine(items), offset);
	if (item) return listBlock(content, cache, item, withHeadings);
	const sec = (cache.sections ?? []).find((s) => s.position.start.offset <= offset && offset <= s.position.end.offset);
	if (!sec || sec.type === 'yaml') return null;
	if (sec.type === 'heading') {
		const h = (cache.headings ?? []).find((x) => x.position.start.line === sec.position.start.line);
		if (h) return headingBlock(content, cache, h, withHeadings);
	}
	return sectionBlock(content, cache, sec, withHeadings);
}

/** The block rooted at a breadcrumb line: a list item with its children, or a heading with its section. */
export function blockAtLine(content: string, cache: CachedMetadata, line: number, withHeadings: boolean): RefBlock | null {
	const item = itemsByLine(cache.listItems ?? []).get(line);
	if (item) return listBlock(content, cache, item, withHeadings);
	const h = (cache.headings ?? []).find((x) => x.position.start.line === line);
	return h ? headingBlock(content, cache, h, withHeadings) : null;
}

/**
 * Merge blocks that overlap: a reference inside a block that is already shown
 * (a child of a referencing list item, a paragraph inside a referencing heading's
 * section) is folded into that block instead of being listed twice.
 */
function mergeOverlapping(blocks: RefBlock[]): RefBlock[] {
	const sorted = [...blocks].sort((a, b) => a.start - b.start || b.end - a.end);
	const out: RefBlock[] = [];
	for (const b of sorted) {
		const last = out[out.length - 1];
		if (last && b.start < last.end) {
			for (const h of b.hits) if (!last.hits.includes(h)) last.hits.push(h);
			if (b.end > last.end) {
				last.end = b.end;
				last.endLine = b.endLine;
			}
			continue;
		}
		out.push(b);
	}
	for (const b of out) b.hits.sort((x, y) => x - y);
	return out;
}

/**
 * All blocks referencing the target in one note.
 * `expansions` maps a block's origin line to the breadcrumb line it was expanded to.
 */
export function findBlocks(
	content: string,
	cache: CachedMetadata,
	hits: number[],
	withHeadings: boolean,
	expansions?: Map<number, number>,
): RefBlock[] {
	const blocks: RefBlock[] = [];
	for (const off of [...hits].sort((a, b) => a - b)) {
		const b = blockAtOffset(content, cache, off, withHeadings);
		if (!b) continue;
		b.hits.push(off);
		const to = expansions?.get(b.origin);
		if (to !== undefined) {
			const wide = blockAtLine(content, cache, to, withHeadings);
			if (wide && wide.start <= b.start && wide.end >= b.end) {
				wide.hits = b.hits;
				wide.origin = b.origin;
				blocks.push(wide);
				continue;
			}
		}
		blocks.push(b);
	}
	return mergeOverlapping(blocks);
}

export interface VisibleText {
	/** Markdown to render, de-indented. */
	markdown: string;
	/** For every rendered line, its line in the note. */
	lineMap: number[];
	/** List item lines shown in the render, in document order. */
	itemLines: number[];
	/** Collapsed list items: line → number of hidden direct children. */
	collapsed: Map<number, number>;
}

export interface FoldState {
	/** Items the user opened or closed by hand. line → open. */
	manual: Map<number, boolean>;
	/** Child depth that is open by default (1 = direct children). */
	depth: number;
}

function deindent(line: string, indent: string): string {
	return line.startsWith(indent) ? line.slice(indent.length) : line.replace(/^[ \t]+/, '');
}

/**
 * The lines of a block that should be visible, Logseq style: the root item with its
 * children open down to `fold.depth`, deeper items collapsed. Items on the path to a
 * reference are always open, so the reference itself is visible.
 */
export function visibleText(content: string, cache: CachedMetadata, block: RefBlock, fold: FoldState): VisibleText {
	const all = content.split('\n');
	const items = cache.listItems ?? [];
	const byLine = itemsByLine(items);
	const inRange = (l: number) => l >= block.startLine && l <= block.endLine;
	const lineItems = [...byLine.keys()].filter(inRange).sort((a, b) => a - b);

	if (block.kind !== 'list') {
		const lineMap: number[] = [];
		const lines: string[] = [];
		for (let l = block.startLine; l <= block.endLine; l++) {
			lines.push(deindent(all[l] ?? '', block.indent));
			lineMap.push(l);
		}
		return { markdown: lines.join('\n'), lineMap, itemLines: lineItems, collapsed: new Map() };
	}

	const kids = new Map<number, number[]>();
	for (const l of lineItems) {
		if (l === block.startLine) continue;
		const p = byLine.get(l)!.parent;
		if (!kids.has(p)) kids.set(p, []);
		kids.get(p)!.push(l);
	}

	// Items that must be open so every reference stays visible.
	const forced = new Set<number>();
	for (const hit of block.hits) {
		const hitLine = offsetToLine(content, hit);
		let owner = -1;
		for (const l of lineItems) {
			if (l > hitLine) break;
			owner = l;
		}
		for (let l = byLine.get(owner)?.parent ?? -1, n = 0; l >= 0 && inRange(l) && n < 100; n++) {
			forced.add(l);
			l = byLine.get(l)?.parent ?? -1;
		}
	}

	const lines: string[] = [];
	const lineMap: number[] = [];
	const itemLines: number[] = [];
	const collapsed = new Map<number, number>();
	const walk = (line: number, depth: number) => {
		if (depth > 100) return;
		const children = kids.get(line) ?? [];
		const nextItem = lineItems.find((l) => l > line);
		let last = Math.min((children[0] ?? nextItem ?? block.endLine + 1) - 1, block.endLine);
		while (last > line && !(all[last] ?? '').trim()) last--;
		itemLines.push(line);
		for (let l = line; l <= last; l++) {
			lines.push(deindent(all[l] ?? '', block.indent));
			lineMap.push(l);
		}
		if (!children.length) return;
		const open = fold.manual.get(line) ?? (depth < fold.depth || forced.has(line));
		if (!open) {
			collapsed.set(line, children.length);
			return;
		}
		for (const c of children) walk(c, depth + 1);
	};
	walk(block.startLine, 0);
	return { markdown: lines.join('\n'), lineMap, itemLines, collapsed };
}
