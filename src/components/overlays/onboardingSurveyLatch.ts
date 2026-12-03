/**
 * onboardingSurveyLatch.ts
 *
 * Decides which mounted map shows the first-run survey. Only one survey may
 * show at a time (two maps side by side must not both ask), and it must be
 * one the user can see: Obsidian keeps a hidden Live Preview copy of a note
 * mounted while Reading view shows, and that hidden copy must not hold the
 * survey.
 *
 * Each survey instance joins while its map is visible and leaves when the map
 * is hidden or unmounted. The earliest visible instance owns the survey; when
 * it leaves, the next visible one takes over, so the survey is never lost.
 */

type Notify = () => void;

// Insertion order = the order instances became visible.
const candidates = new Map<object, Notify>();
let owner: object | null = null;

function settle(): void {
  const previous = owner;
  if (owner === null || !candidates.has(owner)) {
    owner = candidates.keys().next().value ?? null;
  }
  if (owner !== previous) {
    for (const notify of [...candidates.values()]) notify();
  }
}

/** Register a visible survey instance; `notify` runs whenever the owner changes. */
function joinSurveyLatch(token: object, notify: Notify): void {
  if (!candidates.has(token)) candidates.set(token, notify);
  settle();
}

/** Withdraw an instance (its map was hidden or unmounted). */
function leaveSurveyLatch(token: object): void {
  candidates.delete(token);
  settle();
}

/** True when `token` is the instance that should show the survey. */
function ownsSurveyLatch(token: object): boolean {
  return owner === token;
}

export { joinSurveyLatch, leaveSurveyLatch, ownsSurveyLatch };
