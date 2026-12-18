// Builds the doc index files (index.json + index-<n>.json) from the issues of the data repo, for signed-out readers.
// Meant for a GitHub Action in the data repo, but runs anywhere with Node 22.18+ (it runs the .ts files as they are):
//
//   GITHUB_TOKEN=... node scripts/build-index.ts <owner/repo> <out dir> [shard size] [--force]
//
// Without a token it still works for a small public repo (60 calls per hour: 1 per 100 issues, plus 1 for the labels).
// Shards whose content did not change are not rewritten, so the Action's commit only has the shards that moved;
// `generatedAt` alone never causes a commit when nothing else changed.
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { issueToDocMeta } from '../src/cache/doc-meta.ts';
import { buildIndex, DEFAULT_SHARD_SIZE, INDEX_FILE_NAME, shardFileName } from '../src/cache/index-file.ts';
import type { Issue, Label } from '../src/github/issues.ts';

const force = process.argv.includes('--force');
const [repo, outDir, sizeArg] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (!repo || !/^[^/]+\/[^/]+$/.test(repo) || !outDir) {
	console.error('usage: node scripts/build-index.ts <owner/repo> <out dir> [shard size]');
	process.exit(2);
}
const shardSize = sizeArg ? Number(sizeArg) : DEFAULT_SHARD_SIZE;
if (!Number.isInteger(shardSize) || shardSize < 1) {
	console.error(`bad shard size: ${sizeArg}`);
	process.exit(2);
}

const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
async function getAll<T>(path: string): Promise<T[]> {
	const all: T[] = [];
	for (let page = 1; ; page++) {
		const sep = path.includes('?') ? '&' : '?';
		const res = await fetch(`https://api.github.com/repos/${repo}${path}${sep}per_page=100&page=${page}`, {
			headers: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
		});
		if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path}: ${(await res.text()).slice(0, 200)}`);
		const items = (await res.json()) as T[];
		all.push(...items);
		if (items.length < 100) return all;
	}
}

// Closed issues are the deleted docs; the index keeps them (marked) so near caches can drop them.
// The issues endpoint also returns pull requests; they are not docs.
const issues = (await getAll<Issue & { pull_request?: unknown }>('/issues?state=all')).filter((i) => !i.pull_request);
const labels = await getAll<Label>('/labels');
const metas = issues.map((i) => issueToDocMeta(i).meta);
const { manifest, shards } = buildIndex(metas, labels, { shardSize });

// Shrink guard: a wrong repo or a broken answer must not wipe a good index. Refuse to drop to nothing, or to lose
// more than half of the docs the current files hold, unless --force.
function oldDocCount(): number {
	let count = 0;
	for (const name of existsSync(outDir) ? readdirSync(outDir) : []) {
		if (!/^index-\d+\.json$/.test(name)) continue;
		try {
			count += (JSON.parse(readFileSync(join(outDir, name), 'utf8')) as { docs?: unknown[] }).docs?.length ?? 0;
		} catch {
			/* an unreadable shard counts as nothing */
		}
	}
	return count;
}
const before = oldDocCount();
if (!force && before > 0 && metas.length * 2 < before) {
	console.error(`refusing to shrink the index from ${before} to ${metas.length} docs (wrong repo?); pass --force if that is right`);
	process.exit(1);
}

mkdirSync(outDir, { recursive: true });
const json = (v: unknown) => JSON.stringify(v, null, '\t') + '\n';
const same = (file: string, text: string) => existsSync(file) && readFileSync(file, 'utf8') === text;
let written = 0;
const write = (name: string, text: string) => {
	const file = join(outDir, name);
	if (same(file, text)) return;
	writeFileSync(file, text);
	written++;
	console.log(`wrote ${name}`);
};

for (const [n, shard] of shards) write(shardFileName(n), json(shard));

// generatedAt changes on every run; keep the old one when the rest is the same
const manifestFile = join(outDir, INDEX_FILE_NAME);
if (existsSync(manifestFile)) {
	try {
		const old = JSON.parse(readFileSync(manifestFile, 'utf8')) as typeof manifest;
		if (json({ ...old, generatedAt: '' }) === json({ ...manifest, generatedAt: '' })) manifest.generatedAt = old.generatedAt;
	} catch {
		/* rewritten below */
	}
}
write(INDEX_FILE_NAME, json(manifest));

// shards beyond the count (docs removed from the end) must not linger
for (const name of readdirSync(outDir)) {
	const m = /^index-(\d+)\.json$/.exec(name);
	if (m && Number(m[1]) >= manifest.shards) {
		rmSync(join(outDir, name));
		written++;
		console.log(`removed ${name}`);
	}
}
console.log(`${metas.length} docs, ${manifest.shards} shards, ${labels.length} labels; ${written} files changed`);
