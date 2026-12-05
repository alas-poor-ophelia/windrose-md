import type { PckArchive, PckFileEntry, PckSource } from './pckParser';
import { extractFileData } from './pckParser';

interface DungeondraftPackMeta {
	name: string;
	id: string;
	version: string;
	author: string;
	allow3rdParty: boolean;
	colorOverrides?: {
		enabled: boolean;
		minRedness: number;
		minSaturation: number;
		redTolerance: number;
	};
}

interface DungeondraftTags {
	tags: Record<string, string[]>;
	sets?: Record<string, string[]>;
	/** Set when the tags file exists but could not be read; tags is then empty. */
	error?: string;
}

/**
 * Parse JSON as Godot (and so Dungeondraft) reads it: Godot's parser accepts
 * a trailing comma before `]` or `}` and pack tools ship files with one
 * (2MT World Map Hex Tiles' tags file ends `],\r\n\r\n},`), which
 * JSON.parse rejects. Commas inside strings are left alone. Throws on
 * anything else JSON.parse rejects.
 */
function parseGodotJson(text: string): unknown {
	const src = text.replace(/^\uFEFF/, '');
	let out = '';
	let inString = false;
	for (let i = 0; i < src.length; i++) {
		const ch = src[i];
		if (inString) {
			out += ch;
			if (ch === '\\') {
				out += src[i + 1] ?? '';
				i++;
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}
		if (ch === '"') {
			inString = true;
		} else if (ch === ',') {
			let j = i + 1;
			while (j < src.length && /\s/.test(src[j])) j++;
			if (src[j] === ']' || src[j] === '}') continue;
		}
		out += ch;
	}
	return JSON.parse(out);
}

type MetadataResult =
	| { ok: true; meta: DungeondraftPackMeta }
	| { ok: false; error: string };

function findPackJson(archive: PckArchive): PckFileEntry | undefined {
	return archive.files.find(f => f.path.endsWith('/pack.json'));
}

function findTagsFile(archive: PckArchive): PckFileEntry | undefined {
	return archive.files.find(f => f.path.endsWith('.dungeondraft_tags'));
}

async function parsePackMetadata(source: PckSource, archive: PckArchive): Promise<MetadataResult> {
	const entry = findPackJson(archive);
	if (entry == null) {
		return { ok: false, error: 'This file has no pack.json, so Windrose cannot read it as a Dungeondraft pack.' };
	}

	const decoder = new TextDecoder('utf-8');
	const data = await extractFileData(source, entry);
	const text = decoder.decode(data);

	let json: Record<string, unknown>;
	try {
		json = parseGodotJson(text) as Record<string, unknown>;
	} catch {
		return { ok: false, error: 'The pack.json inside this pack is not valid JSON, so the pack cannot be read.' };
	}

	// The flag is an opt-in checkbox in Dungeondraft's packer; packs built
	// before the flag existed (or with tools that omit it) carry no key at
	// all. Absence means "unstated", not "refused" — only an author's
	// explicit false is honored as a refusal.
	const allow3rdParty = json.allow_3rd_party_mapping_software_to_read !== false;

	if (!allow3rdParty) {
		return {
			ok: false,
			error: 'The author of this pack has not allowed other mapping software to read it, so Windrose cannot import it. (The pack sets allow_3rd_party_mapping_software_to_read to false.)',
		};
	}

	const meta: DungeondraftPackMeta = {
		name: (json.name as string) ?? 'Unknown',
		id: (json.id as string) ?? '',
		version: (json.version as string) ?? '0.0.0',
		author: (json.author as string) ?? 'Unknown',
		allow3rdParty,
	};

	const overrides = json.custom_color_overrides as Record<string, unknown> | undefined;
	if (overrides != null) {
		meta.colorOverrides = {
			enabled: (overrides.enabled as boolean) ?? false,
			minRedness: (overrides.min_redness as number) ?? 0,
			minSaturation: (overrides.min_saturation as number) ?? 0,
			redTolerance: (overrides.red_tolerance as number) ?? 0,
		};
	}

	return { ok: true, meta };
}

async function parseDungeondraftTags(source: PckSource, archive: PckArchive): Promise<DungeondraftTags | null> {
	const entry = findTagsFile(archive);
	if (entry == null) return null;

	const decoder = new TextDecoder('utf-8');
	const data = await extractFileData(source, entry);
	const text = decoder.decode(data);

	try {
		const json = parseGodotJson(text) as Record<string, unknown>;
		return {
			tags: (json.tags as Record<string, string[]>) ?? {},
			sets: json.sets as Record<string, string[]> | undefined,
		};
	} catch (e) {
		// Reported, not swallowed: the pack's categories and tags are lost.
		const reason = e instanceof Error ? e.message : String(e);
		console.warn('[Windrose] Unreadable tags file', entry.path, reason);
		return { tags: {}, error: `the pack's tags file could not be read (${reason})` };
	}
}

/** Per-wall defaults from a .dungeondraft_wall sidecar in data/walls/. */
interface WallSidecarInfo {
	color?: string;
}

/**
 * Parse all .dungeondraft_wall sidecars in the archive, keyed by filename stem
 * (e.g. "Wall_Glass_01_a" for data/walls/Wall_Glass_01_a.dungeondraft_wall).
 * The stem matches the wall texture's filename stem in textures/walls/.
 * Sidecars are optional — many packs ship walls without them.
 */
async function parseWallSidecars(source: PckSource, archive: PckArchive): Promise<Map<string, WallSidecarInfo>> {
	const result = new Map<string, WallSidecarInfo>();
	const decoder = new TextDecoder('utf-8');
	const unreadable: string[] = [];

	for (const entry of archive.files) {
		if (!entry.path.endsWith('.dungeondraft_wall')) continue;
		const filename = entry.path.split('/').pop() ?? '';
		const stem = filename.replace(/\.dungeondraft_wall$/, '');
		if (stem === '') continue;

		try {
			const text = decoder.decode(await extractFileData(source, entry));
			const json = parseGodotJson(text) as Record<string, unknown>;
			const info: WallSidecarInfo = {};
			if (typeof json.color === 'string') {
				info.color = json.color.replace(/^#/, '');
			}
			result.set(stem, info);
		} catch {
			// Malformed sidecar — wall still imports with defaults.
			unreadable.push(stem);
		}
	}
	if (unreadable.length > 0) {
		console.warn(`[Windrose] ${unreadable.length} wall sidecar(s) unreadable, imported with default colors: ${unreadable.join(', ')}`);
	}

	return result;
}

export { parsePackMetadata, parseDungeondraftTags, parseGodotJson, findPackJson, findTagsFile, parseWallSidecars };
export type { DungeondraftPackMeta };
