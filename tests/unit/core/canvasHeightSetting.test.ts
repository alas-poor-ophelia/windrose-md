/**
 * Canvas / picture frame height settings: validation and the read-side guard.
 */

import { describe, it, expect } from 'vitest';

import { MIN_CANVAS_HEIGHT, heightSettingError, resolveHeight } from '../../../src/core/settingsAccessor';

describe('heightSettingError', () => {
  it('rejects non-numbers, zero, negatives and values under the minimum', () => {
    for (const bad of [Number.NaN, 0, -50, 20, MIN_CANVAS_HEIGHT - 1, undefined, '600']) {
      expect(heightSettingError(bad, MIN_CANVAS_HEIGHT), String(bad)).toBeTypeOf('string');
    }
  });

  it('accepts the minimum and above', () => {
    expect(heightSettingError(MIN_CANVAS_HEIGHT, MIN_CANVAS_HEIGHT)).toBeUndefined();
    expect(heightSettingError(600, MIN_CANVAS_HEIGHT)).toBeUndefined();
  });
});

describe('resolveHeight', () => {
  it('falls back to the default for missing or broken stored values', () => {
    for (const bad of [undefined, null, 0, -50, Number.NaN, 'abc']) {
      expect(resolveHeight(bad, MIN_CANVAS_HEIGHT, 600), String(bad)).toBe(600);
    }
  });

  it('raises a small positive value to the minimum and keeps valid ones', () => {
    expect(resolveHeight(20, MIN_CANVAS_HEIGHT, 600)).toBe(MIN_CANVAS_HEIGHT);
    expect(resolveHeight(450, MIN_CANVAS_HEIGHT, 600)).toBe(450);
  });
});
