// @vitest-environment happy-dom
/**
 * PartyPinLayer: Beacon-note overrides reach the instances as EFFECTIVE pins
 * while the STORED pin stays the one write paths start from; a deleted note
 * stops restyling its Beacon; unrelated metadata changes keep identities.
 */

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { TFile } from 'obsidian';
import type { PartyPin } from '#types/core/map.types';

const mocks = vi.hoisted(() => ({
  useApp: vi.fn(),
  useMapState: vi.fn(),
  instanceProps: [] as Array<Record<string, unknown>>
}));

vi.mock('../../../../src/context/AppContext', () => ({ useApp: mocks.useApp }));
vi.mock('../../../../src/context/MapContext', () => ({
  useMapState: mocks.useMapState,
  useMapOperations: () => ({ clearTransient: () => {} })
}));
vi.mock('../../../../src/hooks/canvas/useLayerHandlers', () => ({ useLayerHandlers: () => {} }));
vi.mock('../../../../src/hooks/interactions/usePartyPinInteraction', () => ({
  usePartyPinInteraction: () => ({
    handlePartyPinPointerDown: () => false,
    handlePartyPinSelectPointerDown: () => false,
    handlePartyPinMove: () => false,
    stopPartyPinDrag: () => {},
    isPartyPinDragging: () => false
  })
}));
vi.mock('../../../../src/core/settingsAccessor', () => ({ getSettings: () => ({ travelPacks: [] }) }));
vi.mock('../../../../src/components/mapcanvas/PartyPinInstance', () => ({
  PartyPinInstance: (props: Record<string, unknown>) => {
    mocks.instanceProps.push(props);
    return null;
  }
}));

import { PartyPinLayer } from '../../../../src/components/mapcanvas/PartyPinLayer';

const NOTE_PATH = 'Notes/The Party - Nearby.md';

function makePin(overrides: Partial<PartyPin> = {}): PartyPin {
  return {
    id: 'party-test-1',
    position: { x: 4, y: 7 },
    label: 'The Party',
    color: '#c4a57b',
    range: 30,
    rangeStyle: 'circle',
    partyNote: { enabled: false, path: NOTE_PATH },
    ...overrides
  };
}

type Listener = (file: { path: string }) => void;

/** A vault + metadata cache whose events the test fires by hand */
function makeApp() {
  const file = new TFile();
  file.path = NOTE_PATH;
  const files = new Map<string, TFile>([[NOTE_PATH, file]]);
  const frontmatter: { current: Record<string, unknown> | undefined } = {
    current: { 'windrose-party-pin': 'party-test-1', 'beacon-color': '#112233' }
  };
  const listeners = new Map<string, Set<Listener>>();
  const app = {
    vault: { getAbstractFileByPath: (path: string) => files.get(path) ?? null },
    metadataCache: {
      getFileCache: () => (frontmatter.current ? { frontmatter: frontmatter.current } : null),
      on: (name: string, fn: Listener) => {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name)!.add(fn);
        return { name, fn };
      },
      offref: (ref: { name: string; fn: Listener }) => { listeners.get(ref.name)?.delete(ref.fn); }
    }
  };
  const fire = (name: string, path: string): void => {
    act(() => { listeners.get(name)?.forEach(fn => fn({ path })); });
  };
  return { app, files, frontmatter, listeners, fire };
}

let root: HTMLElement | null = null;

function mount(partyPins: PartyPin[]): void {
  mocks.useMapState.mockImplementation(() => ({
    mapData: { partyPins, mapType: 'grid', name: 'Test' },
    geometry: {},
    mapId: 'map-1',
    notePath: 'Map.md',
    distanceOverrides: null,
    screenToWorld: () => ({ x: 0, y: 0 })
  }));
  root = document.createElement('div');
  document.body.appendChild(root);
  act(() => { render(h(PartyPinLayer, { currentTool: 'select', onPartyPinsChange: () => {} }), root as HTMLElement); });
}

const lastProps = (): Record<string, unknown> => mocks.instanceProps[mocks.instanceProps.length - 1];

beforeEach(() => {
  mocks.instanceProps.length = 0;
  mocks.useApp.mockReset();
  mocks.useMapState.mockReset();
});
afterEach(() => {
  if (root) { render(null, root); root.remove(); root = null; }
});

describe('PartyPinLayer note overrides', () => {
  it('hands the instance the STORED pin untouched and the note-styled EFFECTIVE pin beside it', () => {
    const vault = makeApp();
    mocks.useApp.mockReturnValue(vault.app);
    const stored = makePin();
    mount([stored]);

    const props = lastProps();
    expect(props.pin).toBe(stored);
    expect(stored.color).toBe('#c4a57b');
    expect((props.effectivePin as PartyPin).color).toBe('#112233');
    expect((props.effectivePins as PartyPin[])[0]).toBe(props.effectivePin);
  });

  it('a deleted note stops restyling the Beacon', () => {
    const vault = makeApp();
    mocks.useApp.mockReturnValue(vault.app);
    mount([makePin()]);
    expect((lastProps().effectivePin as PartyPin).color).toBe('#112233');

    vault.files.delete(NOTE_PATH);
    vault.fire('deleted', NOTE_PATH);

    expect((lastProps().effectivePin as PartyPin).color).toBe('#c4a57b');
    expect((lastProps().overrides as { matched: boolean }).matched).toBe(false);
  });

  it('removes both metadata listeners on unmount', () => {
    const vault = makeApp();
    mocks.useApp.mockReturnValue(vault.app);
    mount([makePin()]);
    expect(vault.listeners.get('changed')?.size).toBe(1);
    expect(vault.listeners.get('deleted')?.size).toBe(1);

    act(() => { render(null, root as HTMLElement); });
    expect(vault.listeners.get('changed')?.size).toBe(0);
    expect(vault.listeners.get('deleted')?.size).toBe(0);
  });

  it('a change to the note re-styles the Beacon; an unrelated file or an unchanged note keeps every identity', () => {
    const vault = makeApp();
    mocks.useApp.mockReturnValue(vault.app);
    mount([makePin()]);
    const before = lastProps();
    const rendersBefore = mocks.instanceProps.length;

    vault.fire('changed', 'Elsewhere.md');
    expect(mocks.instanceProps.length).toBe(rendersBefore);

    vault.fire('changed', NOTE_PATH);
    const after = lastProps();
    expect(after.effectivePin).toBe(before.effectivePin);
    expect(after.effectivePins).toBe(before.effectivePins);

    vault.frontmatter.current = { 'windrose-party-pin': 'party-test-1', 'beacon-color': '#445566' };
    vault.fire('changed', NOTE_PATH);
    expect((lastProps().effectivePin as PartyPin).color).toBe('#445566');
    expect(lastProps().effectivePins).not.toBe(before.effectivePins);
  });
});
