/**
 * ddImportCore.ts
 *
 * Headless Dungeondraft pack import pipeline, extracted from
 * DungeondraftImportModal so it can be unit-tested and driven without UI.
 * The modal is a thin shell over runDdImport().
 */

import type { App } from 'obsidian';
import { Notice, Platform, TFile } from 'obsidian';
import type { PluginSettings } from '#types/settings/settings.types';
import type { InstalledPack } from '#types/content-packs/contentPack.types';
import type { TileEntry, TileLayerRole } from '#types/tiles/tile.types';
import type { PckArchive, PckFileEntry, PckSource } from './pckParser';
import { extractFileData, md5Hex } from './pckParser';
import type { DungeondraftPackMeta } from './pckMetadata';
import { parseDungeondraftTags, parsePackMetadata, parseWallSidecars } from './pckMetadata';
import { CONTENT_PACKS_FOLDER } from './contentPackConstants';
import {
	ensureTileMetadataLoaded,
	commitTileMetadataDelta,
	bulkSetImportTags,
	bulkSetDdSourceType,
	bulkSetDepthAffinity,
	bulkSetWallStripInfo,
	bulkMarkWallEndCaps,
} from '../persistence/tileMetadata';
import { runImportDetectionPass } from '../assets/importDetectionPass';
import type { ImportDetectionStats } from '../assets/importDetectionPass';
import { aggregateFolderTiers } from '../assets/importPlanner';
import { ensureFolder } from '../persistence/vaultFolders';
import { mintTileId } from '../assets/tileIds';
import { BundleWriter } from '../assets/bundles/bundleWriter';
import { sha256Hex, sniffImageMime } from '../assets/bundles/bundleFormat';
import {
	beginBundleWrite, endBundleWrite, ensureMounted, entriesFor, getBundleMarker, isBundleWriteInProgress, mountBundleFolder,
} from '../assets/bundles/bundleRegistry';
import {
	indexLooseByContent, listLooseImages, retireLooseImages, trashOptionOf,
} from '../assets/bundles/bundleRetire';
import { acceptShippedThumb, decodeTile } from '../assets/bundles/bundleThumbs';
import { COMPACT_FLOOR_BYTES, COMPACT_QUALITY, compactEncode } from '../assets/bundles/bundleCompact';
import type { CompactResult } from '../assets/bundles/bundleCompact';

interface PluginLike {
	app: App;
	settings: PluginSettings;
	saveSettings(): Promise<void>;
}

interface AssetCounts {
	objects: number;
	patterns: number;
	terrain: number;
	walls: number;
	paths: number;
	/** Doors/windows/thresholds — plain single PNGs, never a strip source (§3). */
	portals: number;
	other: number;
	total: number;
}

/** DD source directories whose textures are line-strip assets, not cell tiles. */
const STRIP_SOURCE_TYPES = new Set(['walls', 'paths']);

/**
 * `portals` is deliberately NOT in STRIP_SOURCE_TYPES: doors/windows are
 * plain centered images (256px-wide = 1 cell convention), not tiling strips —
 * they seat into a wall GAP as a unit, they aren't drawn/repeated along it.
 */
const TEXTURE_DIRS = ['objects', 'patterns', 'terrain', 'walls', 'paths', 'portals'] as const;

function countAssets(archive: PckArchive): AssetCounts {
	const counts: AssetCounts = {
		objects: 0, patterns: 0, terrain: 0, walls: 0, paths: 0, portals: 0, other: 0, total: 0,
	};
	for (const f of archive.files) {
		if (!f.path.endsWith('.webp') && !f.path.endsWith('.png')) continue;
		if (f.path.includes('/thumbnails/')) continue;
		if (f.path.includes('/textures/objects/')) counts.objects++;
		else if (f.path.includes('/textures/patterns/')) counts.patterns++;
		else if (f.path.includes('/textures/terrain/')) counts.terrain++;
		else if (f.path.includes('/textures/walls/')) counts.walls++;
		else if (f.path.includes('/textures/paths/')) counts.paths++;
		else if (f.path.includes('/textures/portals/')) counts.portals++;
		else counts.other++;
	}
	counts.total =
		counts.objects + counts.patterns + counts.terrain + counts.walls + counts.paths + counts.portals + counts.other;
	return counts;
}

/**
 * Map a raw .pck entry path to a vault-relative texture path.
 *
 * Godot/Dungeondraft entries look like `res://packs/<id>/textures/objects/...`.
 * The category + tag + ddSourceType logic all expect a path that begins at the
 * `textures/` segment, so slice from there per-file. Deriving a single prefix
 * from files[0] is unsafe: files[0] is the pack manifest (not a texture), so the
 * prefix comes back empty and every path stays un-stripped — mis-nesting the
 * whole pack and breaking ddSourceType detection (see H-515).
 */
function toRelativeTexturePath(rawPath: string): string {
	const idx = rawPath.indexOf('textures/');
	if (idx >= 0) return rawPath.slice(idx);
	return rawPath.replace(/^res:\/\/(?:packs\/[^/]+\/)?/, '');
}

/** Source type from a relative texture path, e.g. "textures/walls/X.webp" -> "walls". */
function sourceTypeOf(relativePath: string): string | null {
	const m = relativePath.match(/^textures\/(\w+)\//);
	return m != null ? m[1] : null;
}

/** Filename stem: "Wall_Glass_01_a.webp" -> "Wall_Glass_01_a". */
function stemOf(filename: string): string {
	return filename.replace(/\.(webp|png)$/i, '');
}

/**
 * Vault folder (= drawer category) a texture lands in on extraction: strips
 * stay in their source-type folder so `_end` caps sit beside their strips;
 * tagged cell tiles go under their first pack tag; untagged ones under their
 * source-relative subpath. The wizard's tier rows key on this same rule so
 * step-② decisions land on the folders the user will actually see.
 *
 * [Bracketed] runs in tags are pack/artist prefixes ("[EA] Chairs"), not
 * category names — they are trimmed from the folder, and a tag that is ONLY
 * a bracket token ("[EA]") is ignored in favour of the path-derived folder.
 */
function destFolderOf(
	relativePath: string,
	sourceType: string | null,
	firstTag: string | undefined,
): string {
	if (sourceType != null && STRIP_SOURCE_TYPES.has(sourceType)) return sourceType;
	if (firstTag != null) {
		const debracketed = firstTag.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
		if (debracketed !== '') return unhideFolder(debracketed.replace(/[\\:*?"<>|]/g, '_'));
	}
	const parts = relativePath.split('/');
	return unhideFolder(parts.length > 2 ? parts.slice(1, -1).join('/') : parts[0] ?? 'misc');
}

/**
 * Obsidian's vault index skips any path segment that starts with a dot, so a
 * texture extracted under `.Cave/` exists on disk but is invisible to the tile
 * scanner. Some packs tag every object with a dot-prefixed category (Crosshead:
 * ".Cave", ".Garden", ".Tree"), which routed ~90% of their content into hidden
 * folders. Strip leading dots from every segment; a dots-only segment becomes "misc".
 */
function unhideFolder(folder: string): string {
	return folder
		.split('/')
		.map(seg => {
			const visible = seg.replace(/^\.+/, '');
			return visible === '' ? 'misc' : visible;
		})
		.join('/');
}

/** A Dungeondraft colour mask's stem suffix: "Town (red) - Colorable". */
const COLOR_MASK_SUFFIX = /\s*-\s*colorable$/i;

/**
 * Paths of colour masks that pair with a base image in the same folder
 * ("X - Colorable.png" beside "X.webp", any extension). Dungeondraft
 * draws such a mask over its base, recoloured with the user's colour;
 * on its own it is a flat red silhouette, so it is not a tile. A mask
 * with no base stays a tile: it is the only image of that object.
 */
function pairedColorMaskPaths(paths: readonly string[]): Set<string> {
	const stems = new Set(paths.map(p => p.replace(/\.(webp|png)$/i, '')));
	const masks = new Set<string>();
	for (const p of paths) {
		const stem = p.replace(/\.(webp|png)$/i, '');
		if (!COLOR_MASK_SUFFIX.test(stem)) continue;
		if (stems.has(stem.replace(COLOR_MASK_SUFFIX, ''))) masks.add(p);
	}
	return masks;
}

/** Image entries under the known source dirs, colour masks included. */
function listImageEntries(archive: PckArchive): PckArchive['files'] {
	return archive.files.filter(f => {
		if (!f.path.endsWith('.webp') && !f.path.endsWith('.png')) return false;
		if (f.path.includes('/thumbnails/')) return false;
		return TEXTURE_DIRS.some(dir => f.path.includes('/textures/' + dir + '/'));
	});
}

/**
 * Texture entries eligible for import (webp/png under the known source
 * dirs), minus colour masks that pair with a base image.
 */
function listTextureEntries(archive: PckArchive): PckArchive['files'] {
	const images = listImageEntries(archive);
	const masks = pairedColorMaskPaths(images.map(f => f.path));
	return masks.size === 0 ? images : images.filter(f => !masks.has(f.path));
}

/** Pack tag lookup tables keyed by relative texture path. */
async function buildPackTagIndex(
	source: PckSource,
	archive: PckArchive,
): Promise<{ pathToFirstTag: Map<string, string>; pathToAllTags: Map<string, string[]>; tagsError?: string }> {
	const pathToFirstTag = new Map<string, string>();
	const pathToAllTags = new Map<string, string[]>();
	const tags = await parseDungeondraftTags(source, archive);
	const isBracketOnly = (t: string): boolean => /^\s*\[[^\]]*\]\s*$/.test(t);
	if (tags != null) {
		for (const [rawTag, paths] of Object.entries(tags.tags)) {
			// A dot-prefixed pack tag (".Cave") is a category-naming convention,
			// not part of the name — keep it browsable as "Cave".
			const tag = rawTag.replace(/^\.+/, '');
			if (tag === '') continue;
			for (const p of paths) {
				// First tag wins, except a bracket-only pack prefix ("[EA]")
				// yields to the first real tag that comes along.
				const first = pathToFirstTag.get(p);
				if (first == null || (isBracketOnly(first) && !isBracketOnly(tag))) {
					pathToFirstTag.set(p, tag);
				}
				const existing = pathToAllTags.get(p);
				if (existing != null) {
					existing.push(tag);
				} else {
					pathToAllTags.set(p, [tag]);
				}
			}
		}
	}
	return { pathToFirstTag, pathToAllTags, tagsError: tags?.error };
}

interface PckWizardAnalysis {
	/**
	 * Pseudo tile entries for the pack's CELL textures (strips excluded):
	 * vaultPath = relative texture path, category = destination folder,
	 * tags = pack tags. Feed these to aggregateFolderTiers/mineFilenameTags.
	 */
	cellTiles: TileEntry[];
	/** Wall/path strip textures — line assets, not shown in the tier step. */
	stripCount: number;
	/**
	 * Pseudo tile entries for the wall/path strips (`_end` caps excluded):
	 * the tag step mines and applies tags to these too.
	 */
	stripTiles: TileEntry[];
	/** Pack-shipped tags with cell-texture counts, descending. */
	packTags: Array<{ tag: string; count: number }>;
	/** Colour masks left out because they pair with a base image. */
	colorMaskCount: number;
	/** Set when the pack's tags file exists but could not be read. */
	tagsError?: string;
}

/**
 * In-memory analysis of a pack for the Add-tiles wizard steps ②③ —
 * no extraction, no vault writes.
 */
async function analyzePckForWizard(source: PckSource, archive: PckArchive): Promise<PckWizardAnalysis> {
	const { pathToFirstTag, pathToAllTags, tagsError } = await buildPackTagIndex(source, archive);
	const cellTiles: TileEntry[] = [];
	const stripTiles: TileEntry[] = [];
	let stripCount = 0;
	const tagCounts = new Map<string, number>();
	const textures = listTextureEntries(archive);

	for (const entry of textures) {
		const rel = toRelativeTexturePath(entry.path);
		const sourceType = sourceTypeOf(rel);
		const filename = rel.split('/').pop() ?? 'unknown';
		if (sourceType != null && STRIP_SOURCE_TYPES.has(sourceType)) {
			stripCount++;
			if (!isEndCapFilename(filename)) {
				stripTiles.push({
					id: stemOf(filename),
					filename,
					vaultPath: rel,
					category: sourceType,
					tags: pathToAllTags.get(rel),
				});
			}
			continue;
		}
		const tags = pathToAllTags.get(rel);
		cellTiles.push({
			id: stemOf(filename),
			filename,
			vaultPath: rel,
			category: destFolderOf(rel, sourceType, pathToFirstTag.get(rel)),
			tags,
		});
		for (const t of tags ?? []) {
			tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
		}
	}

	const packTags = Array.from(tagCounts.entries())
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
		.map(([tag, count]) => ({ tag, count }));
	const colorMaskCount = listImageEntries(archive).length - textures.length;
	return { cellTiles, stripCount, stripTiles, packTags, colorMaskCount, tagsError };
}

/** Wizard-confirmed decisions applied on top of the automatic import pipeline. */
interface DdWizardDecisions {
	/**
	 * Confirmed tier per cell texture (keys = relative texture paths, the
	 * paths of each tier row). A row is a folder, or a share of a mixed
	 * folder, so tiers are decided per texture.
	 */
	tierByRel?: ReadonlyMap<string, TileLayerRole>;
	/** Extra (mined/manual) tags -> relative texture paths. */
	extraTags?: ReadonlyArray<{ tag: string; rels: readonly string[] }>;
}

/** True for `_end` cap textures paired with a wall strip. */
function isEndCapFilename(filename: string): boolean {
	return /_end\.(webp|png)$/i.test(filename);
}

/**
 * Pair wall strips with their `_end` cap textures by filename stem within the
 * same source folder. Returns Map<strip relativePath, cap relativePath>.
 * "textures/walls/X_end.webp" caps "textures/walls/X.webp" (extension may differ).
 */
function pairWallEndCaps(relativePaths: string[]): Map<string, string> {
	const stripsByKey = new Map<string, string>();
	const caps: Array<{ key: string; path: string }> = [];

	for (const rel of relativePaths) {
		const dir = rel.substring(0, rel.lastIndexOf('/'));
		const filename = rel.split('/').pop() ?? '';
		const stem = stemOf(filename);
		if (isEndCapFilename(filename)) {
			caps.push({ key: dir + '/' + stem.replace(/_end$/i, ''), path: rel });
		} else {
			stripsByKey.set(dir + '/' + stem, rel);
		}
	}

	const result = new Map<string, string>();
	for (const { key, path } of caps) {
		const strip = stripsByKey.get(key);
		if (strip != null) result.set(strip, path);
	}
	return result;
}

interface DdImportResult {
	imported: number;
	failed: number;
	total: number;
	packName: string;
	/** True when the caller's isCancelled() stopped extraction early. */
	cancelled: boolean;
	/** Textures left out of the bundle (zero-byte, undecodable, duplicate path), also counted in failed. */
	skipped: Array<{ key: string; reason: string }>;
	/**
	 * Set when nothing was committed (the bundle index failed to write, or
	 * every texture was skipped): settings were left untouched.
	 */
	error?: string;
	/** Loose images from an earlier import moved to the trash once the bundle served their keys. */
	looseReplaced?: number;
	/** Loose images kept because the bundle does not serve identical bytes for them (folder-relative). */
	looseKept?: string[];
	/** Why each looseKept entry stayed (same order as looseKept). */
	looseKeptReasons?: Array<{ path: string; reason: string }>;
	/**
	 * Loose images left in place because Obsidian's trash setting deletes
	 * permanently (0 when retirement ran or nothing was loose).
	 */
	looseKeptPermanentDelete?: number;
	/** Storage the bundle was written with (bundle imports only; mobile is always exact). */
	storage?: DdStorage;
	/** Compact runs only: re-encoded entries, entries kept exact, and source bytes minus stored bytes over the re-encoded ones. */
	compact?: { compacted: number; keptExact: number; bytesSaved: number };
}

type DdProgressFn = (done: number, total: number, stage: string) => void;

interface DdImportOptions {
	/** Store textures as a tile bundle (default true); false writes loose files. */
	bundle?: boolean;
	/**
	 * Bundle storage (default 'exact'). 'compact' re-encodes large images as
	 * WebP (bundleCompact); it is desktop only, so mobile always writes exact.
	 */
	storage?: DdStorage;
}

type DdStorage = 'exact' | 'compact';

/** The storage a run actually uses: compact only when asked for on the desktop app. */
function effectiveStorage(opts: DdImportOptions): DdStorage {
	return opts.storage === 'compact' && Platform.isDesktopApp === true ? 'compact' : 'exact';
}

/** One texture's routing: everything derived from its pack path before extraction. */
interface TexturePlan {
	entry: PckFileEntry;
	relativePath: string;
	filename: string;
	sourceType: string | null;
	isStrip: boolean;
	/** Destination folder under the pack folder (= drawer category). */
	folder: string;
	/** Bundle key relative to the pack folder: `${folder}/${filename}`, or the key of a byte-identical loose file from an earlier import (preferLooseKeys). */
	key: string;
	/** Vault path of the tile (a real file when loose, virtual when bundled). */
	destPath: string;
}

/**
 * Default routing of every texture into the pack folder at basePath:
 * strips under their source type, cell tiles under their first pack tag
 * (destFolderOf). An import may still move a plan onto an earlier loose
 * file's key (preferLooseKeys).
 */
function planTextures(
	textures: PckFileEntry[],
	pathToFirstTag: ReadonlyMap<string, string>,
	basePath: string,
): TexturePlan[] {
	return textures.map(entry => {
		const relativePath = toRelativeTexturePath(entry.path);
		const filename = entry.path.split('/').pop() ?? 'unknown';
		const sourceType = sourceTypeOf(relativePath);
		const isStrip = sourceType != null && STRIP_SOURCE_TYPES.has(sourceType);
		const folder = destFolderOf(relativePath, sourceType, pathToFirstTag.get(relativePath));
		const key = folder + '/' + filename;
		return { entry, relativePath, filename, sourceType, isStrip, folder, key, destPath: basePath + '/' + key };
	});
}

const BUNDLE_TARGET_SHARD_BYTES = 4 * 1024 * 1024;

/** Folder part of a bundle key ("" at the root). */
function keyDirOf(key: string): string {
	const i = key.lastIndexOf('/');
	return i >= 0 ? key.slice(0, i) : '';
}

/** Filename part of a bundle key. */
function keyBaseOf(key: string): string {
	return key.slice(key.lastIndexOf('/') + 1);
}

/**
 * The existing loose layout wins: a texture whose bytes are identical to a
 * loose image from an earlier import (possibly routed by an older rule) is
 * bundled under that file's key, so its tile id stays the one the loose
 * scan minted (placed maps keep resolving) and retirement can replace the
 * file. Each loose key is claimed once, by an exact default-key match
 * first, then a same-basename texture, then any. Textures with no
 * byte-identical loose file keep the default routing. `folder` is left as
 * routed: it is the wizard's decision group for the texture.
 */
async function preferLooseKeys(
	app: App,
	source: PckSource,
	plans: TexturePlan[],
	basePath: string,
	loosePaths: string[],
): Promise<TexturePlan[]> {
	if (loosePaths.length === 0) return plans;
	const { sizes, byHash } = await indexLooseByContent(app, basePath, loosePaths);
	if (byHash.size === 0) return plans;
	const hashes = new Map<number, string>();
	for (let i = 0; i < plans.length; i++) {
		if (!sizes.has(plans[i].entry.size)) continue;
		try {
			const data = await extractFileData(source, plans[i].entry);
			if (data.byteLength > 0 && sizes.has(data.byteLength)) hashes.set(i, await sha256Hex(data));
		} catch {
			// Unreadable here means unreadable in the extraction loop too: it reports it.
		}
	}
	const claimed = new Set<string>();
	const chosen = new Map<number, string>();
	const passes: Array<(plan: TexturePlan, key: string) => boolean> = [
		(plan, key) => key === plan.key,
		(plan, key) => keyBaseOf(key) === plan.filename,
		() => true,
	];
	for (const accepts of passes) {
		for (const [i, hash] of hashes) {
			if (chosen.has(i)) continue;
			const key = byHash.get(hash)?.find(k => !claimed.has(k) && accepts(plans[i], k));
			if (key == null) continue;
			claimed.add(key);
			chosen.set(i, key);
		}
	}
	return plans.map((p, i) => {
		const key = chosen.get(i);
		return key == null || key === p.key ? p : { ...p, key, destPath: basePath + '/' + key };
	});
}

/** Dungeondraft-shipped thumbnails keyed by their file stem (md5 of the texture's res:// path). */
function indexShippedThumbs(archive: PckArchive): Map<string, PckFileEntry> {
	const out = new Map<string, PckFileEntry>();
	for (const f of archive.files) {
		const m = /\/thumbnails\/([0-9a-f]{32})\.(?:png|webp)$/i.exec(f.path);
		if (m != null) out.set(m[1].toLowerCase(), f);
	}
	return out;
}

/**
 * Write the planned textures into a tile bundle at basePath (4 MiB shards),
 * in category-then-filename order. Storage 'compact' writes a mode
 * 'compact' segment: the mode describes the policy, so entries compactEncode
 * kept exact (below the floor, ICC, lossy WebP, poor gain, failed verify)
 * hold their original bytes and no `src`, while re-encoded entries hold the
 * WebP and `src` = sha256/size/mime of the original. Dims and thumbnails
 * always come from the original. Ids are minted over the
 * keys exactly as the loose scan would mint them over the same layout.
 * Zero-byte, unrecognised, undecodable and duplicate-path textures are
 * skipped and reported; a shipped thumbnail is used when it is a small
 * PNG/WebP, else one is rendered. The bundle is mounted before returning so
 * the detection pass reads the new entries through readTileBytes.
 */
async function extractToBundle(
	app: App,
	source: PckSource,
	archive: PckArchive,
	plansIn: TexturePlan[],
	basePath: string,
	meta: DungeondraftPackMeta,
	onProgress: DdProgressFn | undefined,
	isCancelled: (() => boolean) | undefined,
	storage: DdStorage = 'exact',
): Promise<{
	landed: TexturePlan[];
	compact: { compacted: number; keptExact: number; bytesSaved: number };
	skipped: Array<{ key: string; reason: string }>;
	failed: number;
	cancelled: boolean;
	/** Why nothing was committed; null when an index segment with at least one tile was written. */
	commitError: string | null;
}> {
	// Key folder, then key filename: for default-routed plans this is the
	// folder-then-filename order; a key kept from an earlier loose layout
	// sorts among its own folder's files, as the loose scan would.
	const plans = [...plansIn].sort((a, b) =>
		keyDirOf(a.key).localeCompare(keyDirOf(b.key)) || keyBaseOf(a.key).localeCompare(keyBaseOf(b.key)));
	const shippedThumbs = indexShippedThumbs(archive);
	const writer = new BundleWriter(app, basePath, {
		packId: meta.id, name: meta.name, mode: storage, targetShardBytes: BUNDLE_TARGET_SHARD_BYTES,
	});
	const compact = { compacted: 0, keptExact: 0, bytesSaved: 0 };
	/** Original sha256 -> encode result, so byte-identical textures encode once. */
	const encodedBySha = new Map<string, CompactResult>();
	const added: TexturePlan[] = [];
	const skipped: Array<{ key: string; reason: string }> = [];
	const seenKeys = new Set<string>();
	const seenIds = new Set<string>();
	let failed = 0;
	let cancelled = false;

	for (let i = 0; i < plans.length; i++) {
		if (isCancelled?.() === true) {
			cancelled = true;
			break;
		}
		// Yield before the body so long runs of skipped/duplicate textures still yield.
		if (i > 0 && i % 20 === 0) {
			await new Promise(r => window.setTimeout(r, 0));
		}
		const plan = plans[i];
		try {
			if (seenKeys.has(plan.key)) {
				skipped.push({ key: plan.key, reason: 'another texture already uses this path' });
				continue;
			}
			seenKeys.add(plan.key);
			const data = await extractFileData(source, plan.entry);
			if (data.byteLength === 0) {
				skipped.push({ key: plan.key, reason: 'zero-byte texture' });
				continue;
			}
			const mime = sniffImageMime(data);
			if (mime == null) {
				skipped.push({ key: plan.key, reason: 'not a recognised image' });
				continue;
			}
			const shippedThumb = await readShippedThumb(source, shippedThumbs.get(md5Hex(plan.entry.path)), plan.key);
			const decoded = await decodeTile(data, mime, { renderThumb: shippedThumb == null });
			if (decoded == null) {
				skipped.push({ key: plan.key, reason: 'image failed to decode' });
				continue;
			}
			const id = mintTileId(plan.key, seenIds);
			const thumb = shippedThumb ?? decoded.thumb ?? undefined;
			if (storage === 'compact') {
				const sha256 = await sha256Hex(data);
				let enc = encodedBySha.get(sha256);
				// A byte-identical repeat is stored once either way: it saves nothing more.
				const repeat = enc != null;
				if (enc == null) {
					enc = await compactEncode(data, mime, { quality: COMPACT_QUALITY, floorBytes: COMPACT_FLOOR_BYTES });
					encodedBySha.set(sha256, enc);
				}
				if (enc.kind === 'compact') {
					await writer.add(plan.key, enc.bytes, enc.mime, id, decoded.dims, thumb, { sha256, bytes: data.byteLength, mime });
					compact.compacted++;
					if (!repeat) compact.bytesSaved += data.byteLength - enc.bytes.byteLength;
				} else {
					await writer.add(plan.key, data, mime, id, decoded.dims, thumb);
					compact.keptExact++;
				}
			} else {
				await writer.add(plan.key, data, mime, id, decoded.dims, thumb);
			}
			added.push(plan);
		} catch (e) {
			failed++;
			console.error('[Windrose] Failed to bundle', plan.destPath, e);
		} finally {
			onProgress?.(i + 1, plans.length, 'extract');
		}
	}

	let landed: TexturePlan[] = [];
	let commitError: string | null = null;
	try {
		const result = await writer.finish();
		const writerSkipped = new Set(result.skipped.map(x => x.key));
		skipped.push(...result.skipped);
		landed = added.filter(p => !writerSkipped.has(p.key));
		if (result.indexFile === '' || result.entryCount === 0) {
			commitError = 'none of the pack\'s images could be stored in the tile bundle';
			landed = [];
		}
	} catch (e) {
		// No index segment was committed: nothing from this run is visible.
		failed += added.length;
		commitError = `the tile bundle could not be written (${e instanceof Error ? e.message : String(e)})`;
		console.error('[Windrose] Failed to commit the tile bundle for', basePath, e);
	}
	if (skipped.length > 0) {
		const lines = skipped.map(x => `  ${x.key}: ${x.reason}`).join('\n');
		console.warn(`[Windrose] ${skipped.length} texture(s) skipped importing ${meta.name}:\n${lines}`);
	}
	try {
		await mountBundleFolder(app, basePath);
	} catch (e) {
		console.error('[Windrose] Failed to mount the tile bundle at', basePath, e);
	}
	return { landed, skipped, failed, cancelled, commitError, compact };
}

/**
 * A shipped Dungeondraft thumbnail when it reads and passes acceptShippedThumb;
 * null (render one instead) on any failure, so a corrupt or out-of-range
 * thumbnail entry never drops the tile itself.
 */
async function readShippedThumb(
	source: PckSource,
	entry: PckFileEntry | undefined,
	key: string,
): Promise<Uint8Array | null> {
	if (entry == null) return null;
	try {
		return acceptShippedThumb(await extractFileData(source, entry));
	} catch (e) {
		console.warn('[Windrose] Shipped thumbnail unreadable for', key, '- rendering one instead', e);
		return null;
	}
}

/**
 * One import per pack folder at a time: two overlapping runs would write
 * index segments, retire loose files and register settings against each
 * other's half-finished state.
 */
const importsInFlight = new Map<string, Promise<DdImportResult>>();

/** What classifyLandedTextures wrote. */
interface DdClassifyStats {
	/** Tiles given their pack tags (importTags). */
	tagged: number;
	/** Tiles given their Dungeondraft source type (ddSourceType). */
	sourceTypes: number;
	/** Wall/path strips given their sidecar default colour. */
	wallColors: number;
	/** Strips linked to their `_end` cap. */
	endCapLinks: number;
	/** `_end` cap textures marked as caps. */
	endCaps: number;
	/** Tiles given a tier from tierByRel. */
	tiers: number;
	detection: ImportDetectionStats;
}

/**
 * The import's classification steps over textures that are in the vault
 * (loose files or bundle entries; plan.destPath is the tile's vault path):
 * pack tags, source types, wall sidecar colours and end-cap links, the
 * detection pass, then tierByRel (outranking the pass's tier predictions).
 * Merges only the changed fields into the shared store and saves; throws
 * when the save is refused. Reads only the pack's tags and wall sidecars.
 */
async function classifyLandedTextures(
	app: App,
	source: PckSource,
	archive: PckArchive,
	textures: readonly PckFileEntry[],
	landed: readonly TexturePlan[],
	pathToAllTags: ReadonlyMap<string, string[]>,
	opts: {
		/** Persist 'region' render-mode predictions: only at a genuine import moment (importDetectionPass RCA guard). */
		applyRenderMode: boolean;
		tierByRel?: ReadonlyMap<string, TileLayerRole>;
		onStage?: (stage: 'metadata' | 'scan') => void;
	},
): Promise<DdClassifyStats> {
	const stats: DdClassifyStats = {
		tagged: 0, sourceTypes: 0, wallColors: 0, endCapLinks: 0, endCaps: 0, tiers: 0,
		detection: { scanned: 0, depth: 0, region: 0, spans: 0 },
	};
	const importTagEntries: Array<{ vaultPath: string; tags: string[] }> = [];
	const ddSourceEntries: Array<{ vaultPath: string; sourceType: string }> = [];
	// relativePath -> vault path, for resolving end-cap pairs and tiers
	const relToDest = new Map<string, string>();
	for (const p of landed) {
		relToDest.set(p.relativePath, p.destPath);
		const allTags = pathToAllTags.get(p.relativePath);
		if (allTags != null && allTags.length > 0) {
			importTagEntries.push({ vaultPath: p.destPath, tags: allTags });
		}
		if (p.sourceType != null) {
			ddSourceEntries.push({ vaultPath: p.destPath, sourceType: p.sourceType });
		}
	}
	if (importTagEntries.length === 0 && ddSourceEntries.length === 0) return stats;

	const wallSidecars = await parseWallSidecars(source, archive);
	const endCapByStrip = pairWallEndCaps(
		textures
			.map(t => toRelativeTexturePath(t.path))
			.filter(rel => {
				const src = sourceTypeOf(rel);
				return src != null && STRIP_SOURCE_TYPES.has(src);
			}),
	);

	opts.onStage?.('metadata');
	// Snapshot of the shared store: the passes below run against it and
	// only the fields they change are merged back after the scan's await.
	const base = await ensureTileMetadataLoaded(app);
	let metadata = base;
	if (importTagEntries.length > 0) {
		metadata = bulkSetImportTags(metadata, importTagEntries);
		stats.tagged = importTagEntries.length;
	}
	if (ddSourceEntries.length > 0) {
		metadata = bulkSetDdSourceType(metadata, ddSourceEntries);
		stats.sourceTypes = ddSourceEntries.length;
	}

	// Wall strip pairing: end caps + sidecar default colors.
	const wallStripEntries: Array<{ vaultPath: string; endCapPath?: string; defaultColor?: string }> = [];
	const endCapVaultPaths: string[] = [];
	for (const p of landed) {
		if (!p.isStrip) continue;
		if (isEndCapFilename(p.filename)) {
			endCapVaultPaths.push(p.destPath);
			continue;
		}
		const capRel = endCapByStrip.get(p.relativePath);
		const endCapPath = capRel != null ? relToDest.get(capRel) : undefined;
		const defaultColor = wallSidecars.get(stemOf(p.filename))?.color;
		if (endCapPath != null) stats.endCapLinks++;
		if (defaultColor != null) stats.wallColors++;
		if (endCapPath != null || defaultColor != null) {
			wallStripEntries.push({ vaultPath: p.destPath, endCapPath, defaultColor });
		}
	}
	if (wallStripEntries.length > 0) {
		metadata = bulkSetWallStripInfo(metadata, wallStripEntries);
	}
	if (endCapVaultPaths.length > 0) {
		metadata = bulkMarkWallEndCaps(metadata, endCapVaultPaths);
		stats.endCaps = endCapVaultPaths.length;
	}

	// Detection scan + predictions — the guaranteed trigger, shared with the
	// settings folder-add path (importDetectionPass). Strips are scanned too
	// (srcH = native strip height feeds the wall renderer) but never get
	// depth/render-mode/span predictions.
	const stripPaths = new Set(
		ddSourceEntries.filter(e => STRIP_SOURCE_TYPES.has(e.sourceType)).map(e => e.vaultPath),
	);
	const writtenTiles = ddSourceEntries.map(({ vaultPath }) => ({
		id: '',
		filename: vaultPath.split('/').pop() ?? '',
		vaultPath,
		tags: [],
	}));
	if (writtenTiles.length > 0) {
		opts.onStage?.('scan');
		const passResult = await runImportDetectionPass(app, writtenTiles, metadata, {
			applyRenderMode: opts.applyRenderMode,
			skipPredictions: stripPaths,
		});
		metadata = passResult.metadata;
		stats.detection = passResult.stats;
	}

	// Wizard step-② tiers outrank the automatic predictions above.
	if (opts.tierByRel != null && opts.tierByRel.size > 0) {
		const tierEntries: Array<{ vaultPath: string; depth: TileLayerRole }> = [];
		for (const [rel, tier] of opts.tierByRel) {
			const vaultPath = relToDest.get(rel);
			if (vaultPath != null) tierEntries.push({ vaultPath, depth: tier });
		}
		if (tierEntries.length > 0) {
			metadata = bulkSetDepthAffinity(metadata, tierEntries);
			stats.tiers = tierEntries.length;
		}
	}

	// Merges into the shared store (which notifies the renderer, so open
	// maps resolve the new per-tile render modes without a reload) and saves.
	const saved = await commitTileMetadataDelta(app, base, metadata);
	if (!saved) throw new Error('The tile details file (windrose-tile-metadata.json) could not be saved.');
	return stats;
}

/** Vault folder a Dungeondraft pack imports into. */
function packBasePath(meta: DungeondraftPackMeta): string {
	return CONTENT_PACKS_FOLDER + '/dungeondraft-packs/' + meta.id;
}

/**
 * Run the full Dungeondraft pack import: extract textures into the vault,
 * write tile metadata (tags, source types, depth/render-mode/span predictions,
 * wall strip pairing), register the tileset folder, and record the installed pack.
 * Callers go through runDdImport, which serializes runs per pack folder.
 */
async function runDdImportUnlocked(
	app: App,
	plugin: PluginLike,
	source: PckSource,
	archive: PckArchive,
	meta: DungeondraftPackMeta,
	onProgress?: DdProgressFn,
	wizard?: DdWizardDecisions,
	/**
	 * Polled before each file extraction; returning true stops the loop
	 * cleanly. Files already extracted keep their metadata passes below, so
	 * a cancelled import leaves a coherent partial install (re-importing the
	 * pack later overwrites in place and completes it).
	 */
	isCancelled?: () => boolean,
	/** bundle (default true): store textures as a tile bundle; false keeps the loose-file path. */
	opts: DdImportOptions = {},
): Promise<DdImportResult> {
	const basePath = packBasePath(meta);
	await ensureFolder(app, basePath);

	const textures = listTextureEntries(archive);

	const { pathToFirstTag, pathToAllTags, tagsError } = await buildPackTagIndex(source, archive);
	if (tagsError != null) {
		console.warn(`[Windrose] Importing ${meta.name} without its pack tags: ${tagsError}`);
	}
	// Wizard-applied (mined/manual) tags ride along with the pack tags so the
	// extraction loop below writes them into importTags in one pass.
	for (const { tag, rels } of wizard?.extraTags ?? []) {
		for (const rel of rels) {
			const existing = pathToAllTags.get(rel);
			if (existing == null) pathToAllTags.set(rel, [tag]);
			else if (!existing.includes(tag)) existing.push(tag);
		}
	}

	const landed: TexturePlan[] = [];
	let failedCount = 0;
	let cancelled = false;

	const plans = planTextures(textures, pathToFirstTag, basePath);

	/** Record a texture that actually landed (loose file or bundle entry). */
	const recordLanded = (p: TexturePlan): void => {
		landed.push(p);
	};

	let skipped: Array<{ key: string; reason: string }> = [];
	let looseReplaced = 0;
	let looseKept: string[] = [];
	let looseKeptReasons: Array<{ path: string; reason: string }> = [];
	let looseKeptPermanentDelete = 0;
	const storage = effectiveStorage(opts);
	let compactStats: DdImportResult['compact'];
	if (opts.bundle !== false) {
		// The vault watcher stays out of this folder until the bundle is
		// committed and mounted and any replaced loose files are gone.
		beginBundleWrite(basePath);
		let out: Awaited<ReturnType<typeof extractToBundle>>;
		try {
			const loose = await listLooseImages(app, basePath);
			const routed = await preferLooseKeys(app, source, plans, basePath, loose);
			out = await extractToBundle(app, source, archive, routed, basePath, meta, onProgress, isCancelled, storage);
			// A cancelled run holds a partial bundle: it may still register
			// (below), but it never retires the earlier loose files.
			if (out.commitError == null && !out.cancelled && loose.length > 0) {
				if (trashOptionOf(app) === 'none') {
					// "Permanently delete" in Obsidian's settings: trashFile would
					// destroy the originals, so they stay and the user is told.
					looseKeptPermanentDelete = loose.length;
				} else {
					// Belt and braces: retirement never throws by design, but a throw
					// here must not skip registration of an already committed bundle.
					let retired: Awaited<ReturnType<typeof retireLooseImages>> = { replaced: 0, kept: [] };
					try {
						retired = await retireLooseImages(app, basePath, loose, new Set(out.landed.map(p => p.key)));
					} catch (e) {
						console.warn('[Windrose] Retiring loose files failed for', basePath, e);
					}
					looseReplaced = retired.replaced;
					looseKeptReasons = retired.kept;
					looseKept = retired.kept.map(k => k.path);
					// Clears the registry's loose-shadow answers for the trashed paths.
					// The bundle is already committed and mounted: a failure here
					// must not skip registration below.
					if (looseReplaced > 0) {
						try {
							await mountBundleFolder(app, basePath);
						} catch (e) {
							console.warn('[Windrose] Remount after retiring loose files failed for', basePath, e);
						}
					}
				}
			}
		} finally {
			endBundleWrite(basePath);
		}
		cancelled = out.cancelled;
		failedCount += out.failed;
		if (storage === 'compact') compactStats = out.compact;
		skipped = out.skipped;
		if (out.commitError != null) {
			// Nothing from this run is visible: leave tilesetFolders and
			// installedContentPacks untouched rather than register a folder
			// the registry would report as a bundle that never synced.
			console.error(`[Windrose] Import of ${meta.name} committed nothing: ${out.commitError}`);
			return {
				imported: 0,
				failed: failedCount + skipped.length,
				skipped,
				total: textures.length,
				packName: meta.name,
				cancelled,
				error: out.commitError,
			};
		}
		for (const p of out.landed) recordLanded(p);
	} else {
		for (let i = 0; i < plans.length; i++) {
			if (isCancelled?.() === true) {
				cancelled = true;
				break;
			}
			const plan = plans[i];
			const destPath = plan.destPath;
			try {
				const parentDir = destPath.substring(0, destPath.lastIndexOf('/'));
				await ensureFolder(app, parentDir);

				const data = await extractFileData(source, plan.entry);
				const arrayBuf = new ArrayBuffer(data.byteLength);
				new Uint8Array(arrayBuf).set(data);
				const existing = app.vault.getAbstractFileByPath(destPath);
				if (existing instanceof TFile) {
					await app.vault.modifyBinary(existing, arrayBuf);
				} else {
					await app.vault.createBinary(destPath, arrayBuf);
				}
			} catch (e) {
				// A single bad path (MAX_PATH, locked file, sync conflict) must not
				// abort the whole import and skip the metadata-write phase below.
				failedCount++;
				console.error('[Windrose] Failed to extract', destPath, e);
				onProgress?.(i + 1, plans.length, 'extract');
				continue;
			}

			// Record metadata only for files that actually landed in the vault.
			recordLanded(plan);
			onProgress?.(i + 1, plans.length, 'extract');

			if (i % 20 === 0) {
				await new Promise(r => window.setTimeout(r, 0));
			}
		}
	}

	// Classification phase. Wrapped so a failure here can never skip the
	// finalize below (folder registration + settings save + refresh event):
	// the files are already in the vault, and an unregistered half-import is
	// invisible until an app reload — worse than an unclassified-but-visible one.
	try {
		await classifyLandedTextures(app, source, archive, textures, landed, pathToAllTags, {
			applyRenderMode: true,
			tierByRel: wizard?.tierByRel,
			onStage: stage => onProgress?.(textures.length, textures.length, stage),
		});
	} catch (e) {
		console.error('[Windrose] Pack classification phase failed:', e);
		new Notice(
			'Windrose: the pack\'s images were imported, but its tile details (tags, strata, and wall settings) could not be saved. ' +
			'Re-import the pack to save them. Re-importing overwrites the same files, so nothing is duplicated.',
			12_000
		);
	}

	const tilesetFolders = plugin.settings.tilesetFolders ?? [];
	if (!tilesetFolders.includes(basePath)) {
		tilesetFolders.push(basePath);
		plugin.settings.tilesetFolders = tilesetFolders;
	}

	const installed: InstalledPack = {
		id: meta.id,
		name: meta.name,
		type: 'object-pack',
		version: meta.version,
		installedAt: Date.now(),
		vaultPath: basePath,
	};

	plugin.settings.installedContentPacks ??= [];
	const existingIdx = plugin.settings.installedContentPacks
		.findIndex((p: InstalledPack) => p.id === meta.id);
	if (existingIdx >= 0) {
		plugin.settings.installedContentPacks[existingIdx] = installed;
	} else {
		plugin.settings.installedContentPacks.push(installed);
	}

	await plugin.saveSettings();

	window.dispatchEvent(new Event('windrose-settings-changed'));

	return {
		imported: new Set(landed.map(p => p.relativePath)).size,
		failed: failedCount + skipped.length,
		skipped,
		total: textures.length,
		packName: meta.name,
		cancelled,
		...(opts.bundle !== false ? { looseReplaced, looseKept, looseKeptReasons, looseKeptPermanentDelete, storage } : {}),
		...(compactStats != null ? { compact: compactStats } : {}),
	};
}

/**
 * Run the full Dungeondraft pack import (runDdImportUnlocked), one run per
 * pack folder at a time: a second run for the same pack while one is in
 * flight is refused with an error result and touches nothing.
 */
async function runDdImport(
	app: App,
	plugin: PluginLike,
	source: PckSource,
	archive: PckArchive,
	meta: DungeondraftPackMeta,
	onProgress?: DdProgressFn,
	wizard?: DdWizardDecisions,
	isCancelled?: () => boolean,
	opts: DdImportOptions = {},
): Promise<DdImportResult> {
	const basePath = packBasePath(meta);
	if (importsInFlight.has(basePath)) {
		return {
			imported: 0,
			failed: 0,
			skipped: [],
			total: listTextureEntries(archive).length,
			packName: meta.name,
			cancelled: false,
			error: 'another import of this pack is still running (wait for it to finish, then try again)',
		};
	}
	const run = runDdImportUnlocked(app, plugin, source, archive, meta, onProgress, wizard, isCancelled, opts);
	importsInFlight.set(basePath, run);
	try {
		return await run;
	} finally {
		importsInFlight.delete(basePath);
	}
}

/** Outcome of restoreDdClassification. */
interface DdRestoreResult {
	/** Why nothing was written (wrong pack, bundle not loaded, save refused). */
	error?: string;
	/** True when the confirm callback declined: nothing was written. */
	declined?: boolean;
	/** Name of the pack file that was read. */
	packName: string;
	/** Pack textures found in the bundle. */
	matched: number;
	/** Pack textures (relative paths) with no tile in the bundle. */
	unmatched: string[];
	/** Set when classification was written. */
	stats?: DdClassifyStats;
}

/** One restore per folder at a time. */
const restoresInFlight = new Set<string>();

/**
 * True when the pack file is the pack the bundle was imported from: same
 * pack.json id as the marker's packId, or, when either id is empty, the
 * same name.
 */
function isSameDdPack(marker: { packId: string; name: string }, meta: DungeondraftPackMeta): boolean {
	if (marker.packId !== '' && meta.id !== '') return marker.packId === meta.id;
	return marker.name === meta.name;
}

/**
 * Restore the classification of a bundled Dungeondraft pack from its pack
 * file after the tile metadata was lost: pack tags, source types, wall
 * sidecar colours and end-cap links, the detection pass, and tiers. Runs
 * the import's classification steps (classifyLandedTextures) over the
 * bundle's existing tiles; nothing is extracted and the bundle is not
 * written. The pack is read only for its directory, pack.json, tags file
 * and wall sidecars.
 *
 * Textures map to bundle keys by the import's default routing; a texture
 * whose default key is absent falls back to the one unclaimed bundle key
 * with the same filename (an earlier loose layout the import kept).
 * Tiers are the import's per-tile suggestions (the wizard's step-②
 * defaults): the tiers chosen in the wizard were never stored. Render-mode
 * predictions stay off: tiles here may already be placed (importDetectionPass
 * RCA guard). `confirm` runs after the pack is checked and mapped, before any
 * write; returning false leaves everything untouched.
 */
async function restoreDdClassification(
	app: App,
	folderIn: string,
	source: PckSource,
	archive: PckArchive,
	opts: {
		confirm?: (info: { packName: string; matched: number; total: number }) => Promise<boolean>;
		onStage?: (stage: 'metadata' | 'scan') => void;
	} = {},
): Promise<DdRestoreResult> {
	const folder = folderIn.replace(/\/+$/, '');
	const metaResult = await parsePackMetadata(source, archive);
	if (!metaResult.ok) return { error: metaResult.error, packName: '', matched: 0, unmatched: [] };
	const meta = metaResult.meta;
	const refuse = (error: string): DdRestoreResult => ({ error, packName: meta.name, matched: 0, unmatched: [] });

	const state = await ensureMounted(app, folder);
	const marker = getBundleMarker(folder);
	if ((state !== 'mounted' && state !== 'partial') || marker == null) {
		return refuse(`The tile bundle in ${folder} is not loaded.`);
	}
	if (!isSameDdPack(marker, meta)) {
		return refuse(`That file is the pack "${meta.name}" (${meta.id}), but this folder holds "${marker.name}" (${marker.packId}). Choose the pack file this tile set was imported from.`);
	}
	if (restoresInFlight.has(folder) || importsInFlight.has(folder) || isBundleWriteInProgress(folder)) {
		return refuse('An import or another restore of this pack is still running. Wait for it to finish, then try again.');
	}
	restoresInFlight.add(folder);
	try {
		const textures = listTextureEntries(archive);
		const { pathToFirstTag, pathToAllTags, tagsError } = await buildPackTagIndex(source, archive);
		// The import went on without the tags too, so its routing had none either.
		if (tagsError != null) console.warn(`[Windrose] Restoring ${meta.name} without its pack tags: ${tagsError}`);

		const keyToPath = new Map(entriesFor(folder).entries.map(e => [e.key, e.vaultPath]));
		const plans = planTextures(textures, pathToFirstTag, folder);
		const claimed = new Set<string>();
		const chosen = new Map<number, string>();
		plans.forEach((p, i) => {
			if (keyToPath.has(p.key) && !claimed.has(p.key)) { claimed.add(p.key); chosen.set(i, p.key); }
		});
		plans.forEach((p, i) => {
			if (chosen.has(i)) return;
			const same = [...keyToPath.keys()].filter(k => !claimed.has(k) && keyBaseOf(k) === p.filename);
			if (same.length === 1) { claimed.add(same[0]); chosen.set(i, same[0]); }
		});
		const landed: TexturePlan[] = [];
		const unmatched: string[] = [];
		plans.forEach((p, i) => {
			const key = chosen.get(i);
			if (key == null) unmatched.push(p.relativePath);
			else landed.push({ ...p, key, destPath: keyToPath.get(key) ?? p.destPath });
		});
		if (landed.length === 0) return { ...refuse('None of the images in the pack match a tile in this bundle.'), unmatched };

		const confirmed = await (opts.confirm?.({ packName: meta.name, matched: landed.length, total: plans.length })
			?? Promise.resolve(true));
		if (!confirmed) return { declined: true, packName: meta.name, matched: landed.length, unmatched };

		// The wizard's tier step defaults, per texture.
		const tierByRel = new Map<string, TileLayerRole>();
		for (const row of aggregateFolderTiers((await analyzePckForWizard(source, archive)).cellTiles)) {
			for (const rel of row.paths) tierByRel.set(rel, row.tier);
		}
		let stats: DdClassifyStats;
		try {
			stats = await classifyLandedTextures(app, source, archive, textures, landed, pathToAllTags, {
				applyRenderMode: false,
				tierByRel,
				onStage: opts.onStage,
			});
		} catch (e) {
			console.error('[Windrose] Restoring the classification of', folder, 'failed:', e);
			return { ...refuse(e instanceof Error ? e.message : String(e)), matched: landed.length, unmatched };
		}
		if (unmatched.length > 0) {
			console.warn(`[Windrose] ${unmatched.length} texture(s) of ${meta.name} have no tile in ${folder}:\n  ${unmatched.join('\n  ')}`);
		}
		window.dispatchEvent(new Event('windrose-settings-changed'));
		return { packName: meta.name, matched: landed.length, unmatched, stats };
	} finally {
		restoresInFlight.delete(folder);
	}
}

export {
	runDdImport,
	restoreDdClassification,
	countAssets,
	toRelativeTexturePath,
	pairWallEndCaps,
	sourceTypeOf,
	stemOf,
	isEndCapFilename,
	destFolderOf,
	analyzePckForWizard,
	listTextureEntries,
};
export type {
	PluginLike, PckWizardAnalysis, DdWizardDecisions, DdImportOptions, DdImportResult, DdStorage, DdRestoreResult, DdClassifyStats,
};
