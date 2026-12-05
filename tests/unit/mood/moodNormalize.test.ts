/**
 * moodNormalize / moodPresets / moodSummary Unit Tests
 */

import { describe, it, expect } from "vitest";

import { editMood, isMoodActive, isMoodNone, normalizeMood, sameMoodValues, snapDetent } from "../../../src/mood/moodNormalize";
import { MOOD_NONE, MOOD_PRESETS, MOOD_PRESET_ORDER, presetLabel } from "../../../src/mood/moodPresets";
import { moodSummary } from "../../../src/mood/moodSummary";

describe("normalizeMood", () => {
  it.each([null, undefined, 3, "dusk", [1, 2], true])("treats %j as absent", raw => {
    expect(normalizeMood(raw)).toBeNull();
  });

  it("rounds and clamps custom values", () => {
    expect(normalizeMood({
      preset: "custom", saturation: -140.4, warmth: 12.6, hue: 400,
      vignette: { strength: 55.5, size: -3, softness: 101, color: "#AABBCC" },
    })).toEqual({
      preset: "custom", saturation: -100, warmth: 13, hue: 180,
      vignette: { strength: 56, size: 0, softness: 100, color: "#aabbcc" },
    });
  });

  it("a bad colour becomes #000000; missing numbers fall back to None", () => {
    const m = normalizeMood({ preset: "custom", saturation: "x", vignette: { color: "red" } });
    expect(m).toEqual({
      preset: "custom", saturation: 0, warmth: 0, hue: 0,
      vignette: { strength: 0, size: 50, softness: 60, color: "#000000" },
    });
  });

  it("a stored 'night' loads as custom and keeps its values", () => {
    const m = normalizeMood({
      preset: "night", saturation: -55, warmth: -40, hue: 0,
      vignette: { strength: 80, size: 60, softness: 55, color: "#0b1630" },
    });
    expect(m).toEqual({
      preset: "custom", saturation: -55, warmth: -40, hue: 0,
      vignette: { strength: 80, size: 60, softness: 55, color: "#0b1630" },
    });
  });

  it("an unknown preset becomes custom", () => {
    expect(normalizeMood({ preset: "sepia", saturation: 10 })?.preset).toBe("custom");
  });

  it("a named preset takes its values from the table", () => {
    const m = normalizeMood({
      preset: "frost", saturation: 99, warmth: 99, hue: 99,
      vignette: { strength: 1, size: 1, softness: 1, color: "#ffffff" },
    });
    expect(m).toEqual({
      preset: "frost", saturation: -30, warmth: -60, hue: 0,
      vignette: { strength: 55, size: 55, softness: 65, color: "#0b1630" },
    });
    // A fresh copy, never the table entry
    expect(m).not.toBe(MOOD_PRESETS.frost);
    expect(m?.vignette).not.toBe(MOOD_PRESETS.frost.vignette);
  });
});

describe("presets", () => {
  it("are gentle: saturation in -70..+30, hue 0", () => {
    for (const p of Object.values(MOOD_PRESETS)) {
      expect(p.saturation).toBeGreaterThanOrEqual(-70);
      expect(p.saturation).toBeLessThanOrEqual(30);
      expect(p.hue).toBe(0);
    }
  });

  it("has seven chips without Night", () => {
    expect(MOOD_PRESET_ORDER).toEqual(["none", "dusk", "grim", "faded", "frost", "ember", "custom"]);
    expect(MOOD_PRESET_ORDER.map(presetLabel)).toEqual(["None", "Dusk", "Grim", "Faded", "Frost", "Ember", "Custom"]);
  });
});

describe("isMoodNone / isMoodActive / editMood / snapDetent", () => {
  it("None is inactive; a preset is active only while enabled", () => {
    expect(isMoodNone(MOOD_NONE)).toBe(true);
    expect(isMoodActive(MOOD_NONE, true)).toBe(false);
    expect(isMoodActive(MOOD_PRESETS.grim, true)).toBe(true);
    expect(isMoodActive(MOOD_PRESETS.grim, false)).toBe(false);
  });

  it("a Custom mood that changes nothing is not active", () => {
    const neutral = editMood(MOOD_PRESETS.grim, { saturation: 0, warmth: 0, vignette: { strength: 0 } });
    expect(neutral.preset).toBe("custom");
    expect(isMoodActive(neutral, true)).toBe(false);
    expect(isMoodActive(editMood(neutral, { hue: 1 }), true)).toBe(true);
    expect(isMoodActive(editMood(neutral, { vignette: { strength: 1 } }), true)).toBe(true);
  });

  it("sameMoodValues ignores the preset id but not any value", () => {
    expect(sameMoodValues(editMood(MOOD_PRESETS.frost, { hue: 0 }), MOOD_PRESETS.frost)).toBe(true);
    expect(sameMoodValues(editMood(MOOD_PRESETS.frost, { vignette: { color: "#000000" } }), MOOD_PRESETS.frost)).toBe(false);
  });

  it("editMood selects custom, keeps other values, clamps", () => {
    const m = editMood(MOOD_PRESETS.dusk, { saturation: 250, vignette: { size: 70.4 } });
    expect(m).toEqual({
      preset: "custom", saturation: 100, warmth: 20, hue: 0,
      vignette: { strength: 35, size: 70, softness: 75, color: "#2e1a2a" },
    });
    expect(MOOD_PRESETS.dusk.vignette.size).toBe(50);
  });

  it("snapDetent snaps within the detent", () => {
    expect(snapDetent(3, 0, 3)).toBe(0);
    expect(snapDetent(-2, 0, 3)).toBe(0);
    expect(snapDetent(4, 0, 3)).toBe(4);
  });
});

describe("moodSummary", () => {
  it("names the preset and the vignette strength", () => {
    expect(moodSummary(MOOD_PRESETS.frost, { enabled: true, inherited: false })).toBe("Frost · vignette 55");
  });

  it("prefixes Off while bypassed", () => {
    expect(moodSummary(MOOD_PRESETS.frost, { enabled: false, inherited: false })).toBe("Off · Frost · vignette 55");
  });

  it("marks an inherited mood", () => {
    expect(moodSummary(MOOD_PRESETS.grim, { enabled: true, inherited: true })).toBe("Grim · vignette 75 · from parent");
  });

  it("None is just None; no vignette part when strength is 0", () => {
    expect(moodSummary(MOOD_NONE, { enabled: false, inherited: false })).toBe("None");
    const custom = editMood(MOOD_NONE, { saturation: -20 });
    expect(moodSummary(custom, { enabled: true, inherited: false })).toBe("Custom");
  });
});
