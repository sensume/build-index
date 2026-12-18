// The doc index in the data repo, readable through the raw endpoint, so a signed-out visitor can list docs without the
// 60-calls-per-hour API quota. Read-only fallback data: signed-in users keep reading the issues, which stay the source
// of truth. The index is split so that a save rewrites one small file and old files stay cached:
//
//   index.json          manifest: version, shardSize, shards (count), generatedAt, labels
//   index-<n>.json      docs with ids n*shardSize+1 .. (n+1)*shardSize, newest first
//
// Who writes the files (the app after a save, or a GitHub Action) is not decided; `buildIndex` is the one function
// either would use, and `shardFileName`/`shardOf` say which file a doc lives in.
import type { Label } from '../github/issues.ts';
import type { DocMeta } from './model.ts';

export const INDEX_FILE_NAME = 'index.json';
export const INDEX_VERSION = 1;
export const DEFAULT_SHARD_SIZE = 100;

/** A `DocMeta` with the dates as ISO strings. */
export interface IndexEntry extends Omit<DocMeta, 'createDate' | 'updateDate'> {
	createDate: string;
	updateDate: string;
}

export interface IndexManifest {
	version: typeof INDEX_VERSION;
	generatedAt: string;
	shardSize: number;
	/** Number of shard files: `index-0.json` .. `index-<shards-1>.json`. */
	shards: number;
	labels: Label[];
}

export interface IndexShard {
	version: typeof INDEX_VERSION;
	shard: number;
	docs: IndexEntry[];
}

export const shardFileName = (n: number): string => `index-${n}.json`;
/** The shard (0 based) that holds doc `id`. */
export const shardOf = (id: number, shardSize = DEFAULT_SHARD_SIZE): number => Math.floor((id - 1) / shardSize);
/** First id of shard `n`. */
export const shardStart = (n: number, shardSize = DEFAULT_SHARD_SIZE): number => n * shardSize + 1;

export interface BuiltIndex {
	manifest: IndexManifest;
	/** Shard number to its content; empty shards in the middle are present (with no docs), so every file exists. */
	shards: Map<number, IndexShard>;
}

/** Newest first within a shard. Deleted docs are kept (marked), so near caches can drop them. */
export function buildIndex(metas: readonly DocMeta[], labels: readonly Label[], { shardSize = DEFAULT_SHARD_SIZE, now = new Date() } = {}): BuiltIndex {
	const highest = metas.reduce((m, d) => Math.max(m, d.id), 0);
	const count = highest > 0 ? shardOf(highest, shardSize) + 1 : 0;
	const shards = new Map<number, IndexShard>();
	for (let n = 0; n < count; n++) shards.set(n, { version: INDEX_VERSION, shard: n, docs: [] });
	for (const m of [...metas].sort((a, b) => b.id - a.id)) {
		shards.get(shardOf(m.id, shardSize))!.docs.push({ ...m, createDate: m.createDate.toISOString(), updateDate: m.updateDate.toISOString() });
	}
	const manifest: IndexManifest = {
		version: INDEX_VERSION,
		generatedAt: now.toISOString(),
		shardSize,
		shards: count,
		labels: labels.map(({ name, color, description }) => ({ name, color, description })),
	};
	return { manifest, shards };
}

function entryToMeta(e: IndexEntry): DocMeta | undefined {
	const createDate = new Date(e.createDate);
	const updateDate = new Date(e.updateDate);
	if (!Number.isInteger(e.id) || typeof e.title !== 'string' || Number.isNaN(createDate.getTime()) || Number.isNaN(updateDate.getTime())) return undefined;
	return {
		...e,
		summary: e.summary ?? '',
		imageData: e.imageData ?? '',
		format: e.format || 'md',
		isDeleted: !!e.isDeleted,
		createDate,
		updateDate,
	};
}

const parseJson = <T>(text: string): Partial<T> | undefined => {
	try {
		const data = JSON.parse(text) as Partial<T> | null;
		return data && typeof data === 'object' ? data : undefined;
	} catch {
		return undefined;
	}
};

export interface ParsedManifest {
	shardSize: number;
	shards: number;
	labels: Label[];
	generatedAt: Date;
}

/** undefined for anything that is not a usable manifest (bad json, wrong version, nonsense numbers). */
export function parseManifest(text: string): ParsedManifest | undefined {
	const data = parseJson<IndexManifest>(text);
	if (data?.version !== INDEX_VERSION) return undefined;
	const { shardSize, shards } = data;
	if (!Number.isInteger(shardSize) || shardSize! < 1 || !Number.isInteger(shards) || shards! < 0) return undefined;
	const labels = Array.isArray(data.labels) ? data.labels.filter((l) => typeof l?.name === 'string') : [];
	return { shardSize: shardSize!, shards: shards!, labels, generatedAt: new Date(data.generatedAt ?? 0) };
}

/** The docs of one shard file; broken entries are skipped. undefined when the file is not a shard of this version. */
export function parseShard(text: string, expected?: number): DocMeta[] | undefined {
	const data = parseJson<IndexShard>(text);
	if (data?.version !== INDEX_VERSION || !Array.isArray(data.docs)) return undefined;
	if (expected !== undefined && data.shard !== expected) return undefined; // a file in the wrong place
	return data.docs.map(entryToMeta).filter((m): m is DocMeta => m !== undefined);
}
