import { describe, it, expect } from 'vitest';
import type { App } from 'obsidian';
import { TFile } from 'obsidian';

import {
  createEmptyMapEntry,
  listMaps,
  loadMapDataWithGeneration,
  saveMapData,
} from '../../../src/persistence/fileOperations';

const DATA_PATH = 'windrose-md-data.json';

interface FakeVault {
  app: App;
  files: Map<string, TFile>;
  contents: Map<string, string>;
  creates: string[];
  remove: (path: string) => void;
}

function makeVault(initial: Record<string, string> = {}): FakeVault {
  const files = new Map<string, TFile>();
  const contents = new Map<string, string>();
  const creates: string[] = [];
  const add = (path: string, data: string): void => {
    const f = new TFile();
    f.path = path;
    files.set(path, f);
    contents.set(path, data);
  };
  for (const [p, c] of Object.entries(initial)) add(p, c);
  const vault = {
    getAbstractFileByPath: (path: string) => files.get(path) ?? null,
    getFiles: () => [...files.values()],
    read: async (file: TFile) => contents.get(file.path) ?? '',
    modify: async (file: TFile, data: string) => { contents.set(file.path, data); },
    create: async (path: string, data: string) => { creates.push(path); add(path, data); },
    createFolder: async () => { /* unused */ },
  };
  return {
    app: { vault } as unknown as App,
    files, contents, creates,
    remove: (path: string) => { files.delete(path); contents.delete(path); },
  };
}

describe('createEmptyMapEntry: a new map is saved on creation', () => {
  it('creates the store on first use, lists the unedited map, and accepts its first save', async () => {
    const v = makeVault();
    expect(await createEmptyMapEntry(v.app, 'fresh', 'Fresh', 'hex')).toBe(true);
    expect(v.creates[0]).toBe(DATA_PATH);
    expect(await listMaps(v.app)).toEqual([{ id: 'fresh', name: 'Fresh', type: 'hex' }]);

    const { data, generation } = await loadMapDataWithGeneration(v.app, 'fresh');
    expect(data.name).toBe('Fresh');
    const result = await saveMapData(v.app, 'fresh', { ...data, name: 'Renamed' }, generation, 'writer-1');
    expect(result.status).toBe('saved');
    expect(JSON.parse(v.contents.get(DATA_PATH) ?? '').maps.fresh.name).toBe('Renamed');
  });
});
