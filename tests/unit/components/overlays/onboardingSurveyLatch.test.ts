/**
 * First-run survey latch: one survey at a time, always on a visible map, and
 * handed on (not lost) when the showing map goes away.
 */

import { describe, it, expect, afterEach } from 'vitest';

import { joinSurveyLatch, leaveSurveyLatch, ownsSurveyLatch } from '../../../../src/components/overlays/onboardingSurveyLatch';

const joined: object[] = [];
function join(token: object, notify: () => void = () => {}): void {
  joined.push(token);
  joinSurveyLatch(token, notify);
}

afterEach(() => {
  for (const t of joined.splice(0)) leaveSurveyLatch(t);
});

describe('onboarding survey latch', () => {
  it('gives the survey to the first visible map only', () => {
    const a = {}, b = {};
    join(a);
    join(b);
    expect(ownsSurveyLatch(a)).toBe(true);
    expect(ownsSurveyLatch(b)).toBe(false);
  });

  it('a hidden copy that never joins cannot hold the survey', () => {
    const hidden = {}, reading = {};
    join(reading);
    expect(ownsSurveyLatch(hidden)).toBe(false);
    expect(ownsSurveyLatch(reading)).toBe(true);
  });

  it('hands the survey to the next visible map when the owner leaves, and notifies', () => {
    const a = {}, b = {};
    let bNotified = 0;
    join(a);
    join(b, () => { bNotified++; });
    leaveSurveyLatch(a);
    expect(ownsSurveyLatch(b)).toBe(true);
    expect(bNotified).toBeGreaterThan(0);
  });

  it('rejoining keeps the current owner', () => {
    const a = {}, b = {};
    join(a);
    join(b);
    join(a);
    expect(ownsSurveyLatch(a)).toBe(true);
  });
});
