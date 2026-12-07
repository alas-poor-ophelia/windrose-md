/**
 * partyNoteOverrides Unit Tests
 *
 * A Beacon follows its note's frontmatter at render time. The stored pin
 * must never absorb an override.
 */

import { describe, it, expect } from 'vitest';
import type { PartyPin } from '#types/core/map.types';

import {
  PARTY_NOTE_PROPERTIES,
  resolvePartyPinOverrides,
  formatYamlValue
} from '../../../src/objects/partyNoteOverrides';
import { updatePartyPin, movePartyPin, upsertPartyPin } from '../../../src/objects/partyPinOperations';

function makePin(overrides: Partial<PartyPin> = {}): PartyPin {
  return {
    id: 'party-test-1',
    position: { x: 4, y: 7 },
    label: 'The Party',
    color: '#c4a57b',
    range: 30,
    rangeStyle: 'circle',
    partyNote: { enabled: true, path: 'Notes/The Party - Nearby.md' },
    ...overrides
  };
}

/** Frontmatter that names this pin, plus the given keys */
function fm(extra: Record<string, unknown>, id = 'party-test-1'): Record<string, unknown> {
  return { 'windrose-party-pin': id, ...extra };
}

describe('resolvePartyPinOverrides: valid values', () => {
  it('applies every supported key and marks it as from the note', () => {
    const pin = makePin();
    const { effective, fields } = resolvePartyPinOverrides(pin, fm({
      'beacon-color': '#112233',
      'beacon-icon': 'ra-sword',
      'beacon-range': 12.5,
      'beacon-range-style': 'cells',
      'beacon-related': 'backlinks',
      'beacon-discoverable': false
    }));
    expect(effective).toMatchObject({
      color: '#112233',
      icon: 'ra-sword',
      range: 12.5,
      rangeStyle: 'cells',
      relatedMode: 'backlinks',
      discoverable: false
    });
    for (const def of PARTY_NOTE_PROPERTIES) expect(fields[def.key].source).toBe('note');
  });

  it('normalises hex: #rgb expands, case folds, # is optional', () => {
    const color = (value: unknown) => resolvePartyPinOverrides(makePin(), fm({ 'beacon-color': value })).effective.color;
    expect(color('#F0a')).toBe('#ff00aa');
    expect(color('ABCDEF')).toBe('#abcdef');
    expect(color('fa0')).toBe('#ffaa00');
    expect(color('  #00FF00 ')).toBe('#00ff00');
    // YAML reads an unquoted 123456 as a number
    expect(color(123456)).toBe('#123456');
  });

  it('accepts a numeric string range', () => {
    expect(resolvePartyPinOverrides(makePin(), fm({ 'beacon-range': '45' })).effective.range).toBe(45);
    expect(resolvePartyPinOverrides(makePin(), fm({ 'beacon-range': ' 2.5 ' })).effective.range).toBe(2.5);
  });

  it('accepts string booleans and the words the card shows for related notes', () => {
    const disc = (v: unknown) => resolvePartyPinOverrides(makePin(), fm({ 'beacon-discoverable': v })).effective.discoverable;
    expect(disc('false')).toBe(false);
    expect(disc('TRUE')).toBe(true);
    const rel = (v: unknown) => resolvePartyPinOverrides(makePin(), fm({ 'beacon-related': v })).effective.relatedMode;
    expect(rel('By shared tags')).toBe('tags');
    expect(rel('by backlinks')).toBe('backlinks');
    expect(rel(false)).toBe('off');
  });

  it('accepts a literal glyph as an icon', () => {
    expect(resolvePartyPinOverrides(makePin(), fm({ 'beacon-icon': '⚔' })).effective.icon).toBe('⚔');
  });

  it('a note value equal to the map value is still from the note (locked)', () => {
    const { fields } = resolvePartyPinOverrides(makePin(), fm({ 'beacon-range': 30 }));
    expect(fields['beacon-range']).toEqual({ source: 'note', value: 30 });
  });
});

describe('resolvePartyPinOverrides: invalid values are ignored', () => {
  const cases: Array<[string, unknown]> = [
    ['beacon-range', 0],
    ['beacon-range', -3],
    ['beacon-range', 'abc'],
    ['beacon-range', '0'],
    ['beacon-range', ''],
    ['beacon-range', '0x10'],
    ['beacon-range', null],
    ['beacon-color', '#12'],
    ['beacon-color', '#ggg'],
    ['beacon-color', '#12345'],
    ['beacon-color', 'red'],
    ['beacon-color', null],
    ['beacon-color', 12],
    ['beacon-range-style', 'square'],
    ['beacon-range-style', 3],
    ['beacon-related', 'everything'],
    ['beacon-discoverable', 'maybe'],
    ['beacon-discoverable', 1],
    ['beacon-icon', ''],
    ['beacon-icon', 'ra-not-a-real-icon'],
    ['beacon-icon', 12345]
  ];

  it.each(cases)('%s: %j keeps the stored value and says why', (key, raw) => {
    const pin = makePin({ icon: 'ra-sword', relatedMode: 'tags', discoverable: true });
    const { effective, fields } = resolvePartyPinOverrides(pin, fm({ [key]: raw }));
    expect(effective).toEqual(pin);
    expect(fields[key].source).toBe('invalid');
    expect(fields[key].reason).toBeTruthy();
  });

  it('an invalid key does not stop the valid ones next to it', () => {
    const { effective, fields } = resolvePartyPinOverrides(makePin(), fm({ 'beacon-range': -3, 'beacon-color': '#abc' }));
    expect(effective.range).toBe(30);
    expect(effective.color).toBe('#aabbcc');
    expect(fields['beacon-range'].source).toBe('invalid');
    expect(fields['beacon-color'].source).toBe('note');
  });

  it('tells the user to quote a color that YAML read as a number and cannot be one', () => {
    // 000080 is read as the number 80: the leading zeros are gone
    const { fields } = resolvePartyPinOverrides(makePin(), fm({ 'beacon-color': 80 }));
    expect(fields['beacon-color'].source).toBe('invalid');
    expect(fields['beacon-color'].reason).toContain('quotes');
    expect(fields['beacon-color'].reason).toContain('80');
  });

  it('keeps the plain reason for a color that is text', () => {
    const { fields } = resolvePartyPinOverrides(makePin(), fm({ 'beacon-color': 'red' }));
    expect(fields['beacon-color'].reason).toBe('Not a hex color. Use #rgb or #rrggbb.');
  });
  it('explains the YAML comment trap for an empty color', () => {
    const { fields } = resolvePartyPinOverrides(makePin(), fm({ 'beacon-color': null }));
    expect(fields['beacon-color'].reason).toContain('quotes');
  });
});

describe('resolvePartyPinOverrides: when the note does not apply', () => {
  const styled = { 'beacon-color': '#ff0000', 'beacon-range': 99 };

  it('a marker naming another pin applies nothing and reports every key from the map', () => {
    const pin = makePin();
    const result = resolvePartyPinOverrides(pin, fm(styled, 'party-other'));
    expect(result.effective).toEqual(pin);
    expect(result.matched).toBe(false);
    for (const def of PARTY_NOTE_PROPERTIES) expect(result.fields[def.key].source).toBe('map');
  });

  it('a note without a marker applies nothing', () => {
    expect(resolvePartyPinOverrides(makePin(), styled).effective).toEqual(makePin());
  });

  it('a numeric marker is not the pin id', () => {
    expect(resolvePartyPinOverrides(makePin({ id: '123' }), { 'windrose-party-pin': 123, ...styled }).matched).toBe(false);
  });

  it('null and undefined frontmatter apply nothing', () => {
    for (const none of [null, undefined]) {
      const result = resolvePartyPinOverrides(makePin(), none);
      expect(result.effective).toEqual(makePin());
      expect(result.matched).toBe(false);
    }
  });

  it('absent keys report the stored value as from the map', () => {
    const { fields } = resolvePartyPinOverrides(makePin({ relatedMode: 'tags' }), fm({}));
    expect(fields['beacon-related']).toEqual({ source: 'map', value: 'tags' });
    expect(fields['beacon-discoverable']).toEqual({ source: 'map', value: true });
    expect(fields['beacon-range']).toEqual({ source: 'map', value: 30 });
  });
});

describe('overrides never leak into map data', () => {
  const stored = [makePin(), makePin({ id: 'party-test-2', color: '#7ba8c4' })];
  const note = fm({ 'beacon-color': '#ff0000', 'beacon-range': 99, 'beacon-range-style': 'cells' });

  it('resolving does not change the stored pin and returns a distinct object', () => {
    const pin = makePin();
    const snapshot = JSON.parse(JSON.stringify(pin));
    const { effective } = resolvePartyPinOverrides(pin, note);
    expect(effective).not.toBe(pin);
    expect(pin).toEqual(snapshot);
    expect(effective.color).toBe('#ff0000');
  });

  it('even a pin with no applied overrides comes back as a copy', () => {
    const pin = makePin();
    expect(resolvePartyPinOverrides(pin, null).effective).not.toBe(pin);
  });

  it('a card edit applied to the stored pins keeps the stored color, range and style', () => {
    const { effective } = resolvePartyPinOverrides(stored[0], note);
    // The card shows `effective` but applies edits to the stored array by id
    const afterRename = updatePartyPin(stored, stored[0].id, { label: 'Renamed' });
    expect(afterRename[0]).toMatchObject({ label: 'Renamed', color: '#c4a57b', range: 30, rangeStyle: 'circle' });
    expect(effective.color).toBe('#ff0000');
  });

  it('a drag and a note repoint applied to the stored array carry no override', () => {
    const moved = movePartyPin(stored, stored[0].id, { x: 9, y: 9 });
    expect(moved[0]).toMatchObject({ color: '#c4a57b', range: 30, rangeStyle: 'circle', position: { x: 9, y: 9 } });
    const repointed = upsertPartyPin(stored, { ...stored[0], partyNote: { enabled: true, path: 'Moved.md' } });
    expect(repointed[0]).toMatchObject({ color: '#c4a57b', range: 30 });
  });
});

describe('beacon-icon validation', () => {
  const icon = (v: unknown) => resolvePartyPinOverrides(makePin(), fm({ 'beacon-icon': v }));

  it('rejects a multi-word string', () => {
    const r = icon('my long text');
    expect(r.fields['beacon-icon'].source).toBe('invalid');
    expect(r.effective.icon).toBeUndefined();
    expect(icon('hello').fields['beacon-icon'].source).toBe('invalid');
  });

  it('accepts an unquoted digit symbol that YAML reads as a number', () => {
    expect(icon(1).effective.icon).toBe('1');
    expect(icon(42).effective.icon).toBe('42');
    expect(icon(12345).fields['beacon-icon'].source).toBe('invalid');
    expect(icon(Number.NaN).fields['beacon-icon'].source).toBe('invalid');
    expect(icon(Number.POSITIVE_INFINITY).fields['beacon-icon'].source).toBe('invalid');
  });

  it('accepts a known ra id and rejects an unknown one', () => {
    expect(icon('ra-axe').effective.icon).toBe('ra-axe');
    expect(icon('ra-nope-nope').fields['beacon-icon'].source).toBe('invalid');
  });

  it('accepts one grapheme: emoji, ZWJ sequence, variation selector, and what the picker can store', () => {
    for (const glyph of ['🐉', '👨‍👩‍👧', '⚔️', '★', 'ab']) {
      expect(icon(glyph).effective.icon).toBe(glyph);
    }
  });
});

describe('formatYamlValue', () => {
  it('quotes a hex color so # is not read as a comment', () => {
    expect(formatYamlValue('#c4a57b')).toBe('"#c4a57b"');
  });

  it('leaves plain ids, numbers and booleans bare', () => {
    expect(formatYamlValue('ra-sword')).toBe('ra-sword');
    expect(formatYamlValue(30)).toBe('30');
    expect(formatYamlValue(false)).toBe('false');
    expect(formatYamlValue('circle')).toBe('circle');
  });

  it('quotes words YAML would turn into other types', () => {
    expect(formatYamlValue('off')).toBe('"off"');
    expect(formatYamlValue('123456')).toBe('"123456"');
    for (const text of ['1', '-1', '1e3', '0x1', '.5', 'true', 'False', 'null', 'NULL', '~', '1.5']) {
      expect(formatYamlValue(text)).toBe(JSON.stringify(text));
    }
  });

  it('leaves ids that merely contain digits bare', () => {
    expect(formatYamlValue('ra-axe2')).toBe('ra-axe2');
    expect(formatYamlValue('1a')).toBe('1a');
  });

  it('quotes a symbol outside the plain character set', () => {
    expect(formatYamlValue('⚔')).toBe('"⚔"');
  });
});

describe('PARTY_NOTE_PROPERTIES table', () => {
  it('lists each supported key once, each with valid-values text and an example that parses', () => {
    const keys = PARTY_NOTE_PROPERTIES.map(def => def.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual([
      'beacon-color', 'beacon-icon', 'beacon-range', 'beacon-range-style', 'beacon-related', 'beacon-discoverable'
    ]);
    for (const def of PARTY_NOTE_PROPERTIES) {
      expect(def.validValues).not.toBe('');
      expect(def.parse(def.example).ok).toBe(true);
    }
  });
});
