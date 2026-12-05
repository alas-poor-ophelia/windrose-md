import { beforeEach } from "vitest";
import {
  test,
  expect,
  setupErrorTracking,
  navigateToMap,
  waitForContainer,
  getCanvasCenter,
  selectToolByTitle,
  selectSubTool,
  getHistoryButtons,
  doWithApp,
  resetDataFile,
  TEST_MAPS
} from "./helpers";

// Pin state persists across tests since the durability fix (quit-hold) —
// these tests previously relied on teardown save LOSS for isolation.
beforeEach(() => resetDataFile());

// ===========================================
// Party Pin Tests
// ===========================================

/**
 * Activate the party pin tool (a subtool of the Pin group, whose button
 * initially shows Note Pin) and place a pin at the canvas center
 */
async function placePartyPin(page: any): Promise<{ x: number; y: number }> {
  await selectSubTool(page, "note pin", "Beacon");
  const center = await getCanvasCenter(page);
  await page.mouse.click(center.x, center.y);
  await page.waitForTimeout(300);
  return center;
}

test("Party pin tool activates as a Pin group subtool", async ({ page }) => {
  const errors = setupErrorTracking(page);

  await navigateToMap(page, TEST_MAPS.grid);
  await waitForContainer(page);

  await selectSubTool(page, "note pin", "Beacon");

  // The group button now carries the party pin identity and active state
  const toolBtn = page.locator('.windrose-tool-btn[aria-label*="beacon"]');
  const classes = await toolBtn.getAttribute("class");
  expect(classes).toContain("windrose-tool-btn-active");

  expect(errors).toHaveLength(0);
});

test("Clicking with party pin tool places pin with range ring and label", async ({ page }) => {
  const errors = setupErrorTracking(page);

  await navigateToMap(page, TEST_MAPS.grid);
  await waitForContainer(page);

  await placePartyPin(page);

  const overlay = page.locator(".windrose-party-pin-overlay");
  expect(await overlay.isVisible()).toBe(true);

  // Default ring style is a geometric circle, visible without selection
  const ring = page.locator(".windrose-party-pin-ring");
  expect(await ring.isVisible()).toBe(true);

  const label = page.locator(".windrose-party-pin-label");
  expect(await label.textContent()).toBe("The Party");

  expect(errors).toHaveLength(0);
});

test("Controls card appears with the tool active and validates range input", async ({ page }) => {
  const errors = setupErrorTracking(page);

  await navigateToMap(page, TEST_MAPS.grid);
  await waitForContainer(page);

  await placePartyPin(page);

  const card = page.locator(".windrose-party-controls");
  expect(await card.isVisible()).toBe(true);

  const rangeInput = card.locator('input[type="number"]');
  expect(await rangeInput.isVisible()).toBe(true);

  // Invalid range is rejected with feedback and does not clear the ring
  await rangeInput.fill("-10");
  await rangeInput.blur();
  await page.waitForTimeout(200);

  const error = page.locator(".windrose-party-controls-error");
  expect(await error.isVisible()).toBe(true);
  expect(await page.locator(".windrose-party-pin-ring").isVisible()).toBe(true);

  // A valid range clears the feedback
  await rangeInput.fill("20");
  await rangeInput.blur();
  await page.waitForTimeout(200);
  expect(await error.count()).toBe(0);

  expect(errors).toHaveLength(0);
});

test("Cells ring style highlights in-range cells", async ({ page }) => {
  const errors = setupErrorTracking(page);

  await navigateToMap(page, TEST_MAPS.grid);
  await waitForContainer(page);

  await placePartyPin(page);

  const cellsToggle = page.locator('.windrose-party-controls-styles button[aria-label="Highlight every cell or hex in range"]');
  await cellsToggle.click();
  await page.waitForTimeout(300);

  const rangeCells = page.locator(".windrose-party-pin-range-cell");
  const cellCount = await rangeCells.count();
  expect(cellCount).toBeGreaterThan(0);

  // Circle ring replaced by the cell highlight
  expect(await page.locator(".windrose-party-pin-ring").count()).toBe(0);

  expect(errors).toHaveLength(0);
});

test("Dragging with the tool moves the pin and the ring follows", async ({ page }) => {
  const errors = setupErrorTracking(page);

  await navigateToMap(page, TEST_MAPS.grid);
  await waitForContainer(page);

  const center = await placePartyPin(page);

  const marker = page.locator(".windrose-party-pin-overlay g[transform*='scale']").last();
  const before = await marker.getAttribute("transform");

  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.mouse.move(center.x + 120, center.y + 60, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(300);

  const after = await marker.getAttribute("transform");
  expect(after).not.toBe(before);

  expect(errors).toHaveLength(0);
});

test("Removing the pin clears the overlay and undo restores it", async ({ page }) => {
  const errors = setupErrorTracking(page);

  await navigateToMap(page, TEST_MAPS.grid);
  await waitForContainer(page);

  await placePartyPin(page);
  expect(await page.locator(".windrose-party-pin-overlay").isVisible()).toBe(true);

  const removeBtn = page.locator('.windrose-party-controls button[aria-label="Remove beacon"]');
  await removeBtn.click();
  await page.waitForTimeout(300);

  expect(await page.locator(".windrose-party-pin-overlay").count()).toBe(0);

  const { undoBtn } = await getHistoryButtons(page);
  const undoDisabled = await undoBtn.isDisabled();
  expect(undoDisabled).toBe(false);

  await undoBtn.click();
  await page.waitForTimeout(300);
  expect(await page.locator(".windrose-party-pin-overlay").isVisible()).toBe(true);

  expect(errors).toHaveLength(0);
});

test("Icon picker assigns a glyph to the pin head and clear restores the dot", async ({ page }) => {
  const errors = setupErrorTracking(page);

  await navigateToMap(page, TEST_MAPS.grid);
  await waitForContainer(page);

  await placePartyPin(page);

  const card = page.locator(".windrose-party-controls");
  await card.locator('button[aria-label="Beacon icon"]').click();
  await page.waitForTimeout(300);

  const picker = page.locator(".windrose-icon-picker");
  expect(await picker.isVisible()).toBe(true);

  await picker.locator(".windrose-icon-picker-search").fill("dragon");
  await page.waitForTimeout(250);
  await picker.locator('.windrose-icon-picker-cell[aria-label="Dragon"]').click();
  await page.waitForTimeout(400);

  // Picker closes on select; the glyph renders in the pin head in the
  // RPGAwesome font, replacing the plain dot
  expect(await page.locator(".windrose-icon-picker").count()).toBe(0);
  const glyph = page.locator('.windrose-party-pin-overlay text[font-family="rpgawesome"]');
  expect(await glyph.count()).toBe(1);

  // Clear restores the dot
  await card.locator('button[aria-label="Beacon icon"]').click();
  await page.waitForTimeout(300);
  await page.locator(".windrose-icon-picker-clear").click();
  await page.waitForTimeout(400);
  expect(await page.locator('.windrose-party-pin-overlay text[font-family="rpgawesome"]').count()).toBe(0);

  expect(errors).toHaveLength(0);
});

test("Nearby list shows an explicit empty state when nothing is in range", async ({ page }) => {
  const errors = setupErrorTracking(page);

  await navigateToMap(page, TEST_MAPS.grid);
  await waitForContainer(page);

  await placePartyPin(page);

  const empty = page.locator(".windrose-party-controls-nearby-empty");
  expect(await empty.isVisible()).toBe(true);
  expect(await empty.textContent()).toBe("Nothing in range. Objects with a linked note or a label, and other beacons, show here when they are within range.");

  expect(errors).toHaveLength(0);
});

test("Party note is created in the vault and pin removal offers guarded deletion", async ({ page }) => {
  const errors = setupErrorTracking(page);

  await navigateToMap(page, TEST_MAPS.grid);
  await waitForContainer(page);

  // The note is named after the pin's label ("<label> - Nearby.md", via
  // buildPartyNotePath), and the label depends on how many pins the map
  // already holds ("The Party" for the first, "Beacon N" after that). So the
  // test never hard-codes the path: it records which "* - Nearby.md" notes
  // exist before Create and takes the one Create adds.
  const listNearbyNotes = async (): Promise<string[]> =>
    await doWithApp(page, async (app: any) => {
      return app.vault.getMarkdownFiles()
        .map((f: any) => f.path as string)
        .filter((p: string) => p.endsWith(" - Nearby.md"));
    }, {});
  const readPinLabels = async (): Promise<string[]> =>
    await page.locator(".windrose-party-pin-label").allTextContents();

  // Leftover notes from an aborted earlier run carry a foreign pin id and
  // would block Create — clear them so the test is self-healing
  await doWithApp(page, async (app: any) => {
    const stale = app.vault.getMarkdownFiles().filter((f: any) => (f.path as string).endsWith(" - Nearby.md"));
    for (const f of stale) await app.vault.delete(f);
  }, {});

  // Pins can already be on the map at boot (a previous test's pin has been
  // seen to survive the per-test data reset), and pins sharing a cell stack
  // under one visible label, so count pin overlays (one per pin), not labels.
  const pinOverlays = page.locator(".windrose-party-pin-overlay");
  const pinsBefore = await pinOverlays.count();
  const labelsBefore = await readPinLabels();
  await placePartyPin(page);
  const labelsAfter = await readPinLabels();
  const pinCountBeforeRemove = await pinOverlays.count();
  // Diagnostic: what the map held before and after the click.
  console.log(`[party-note] pins before=${pinsBefore} after=${pinCountBeforeRemove} labels before=${JSON.stringify(labelsBefore)} after=${JSON.stringify(labelsAfter)}`);
  expect(pinCountBeforeRemove).toBe(pinsBefore + 1);

  const notesBefore = await listNearbyNotes();

  // Create the note (default folder = vault root)
  const createRow = page.locator(".windrose-party-controls-note-create");
  await createRow.locator("button", { hasText: "Create" }).click();
  await page.waitForTimeout(1000);

  const notesAfter = await listNearbyNotes();
  const createdNotes = notesAfter.filter((p) => !notesBefore.includes(p));
  console.log(`[party-note] notes before=${JSON.stringify(notesBefore)} created=${JSON.stringify(createdNotes)}`);
  expect(createdNotes).toHaveLength(1);
  const notePath = createdNotes[0];
  // Named "<pin label> - Nearby.md" at the vault root (default folder)
  expect(notePath).toMatch(/^(The Party|Beacon \d+) - Nearby\.md$/);

  // The card now offers open + live-update controls instead of Create
  expect(await page.locator('.windrose-party-controls button[aria-label="Open beacon note"]').isVisible()).toBe(true);

  // Removing the pin offers note deletion (never silent) — accept it
  await page.locator('.windrose-party-controls button[aria-label="Remove beacon"]').click();
  await page.waitForTimeout(400);

  const confirm = page.locator(".modal").last();
  expect(await confirm.isVisible()).toBe(true);
  await confirm.locator("button", { hasText: "Delete note" }).click();
  await page.waitForTimeout(600);

  const stillThere = await doWithApp(page, async (app: any, params: any) => {
    return app.vault.getAbstractFileByPath(params.notePath) != null;
  }, { notePath });
  expect(stillThere).toBe(false);
  expect(await page.locator(".windrose-party-pin-overlay").count()).toBe(pinCountBeforeRemove - 1);

  expect(errors).toHaveLength(0);
});

test("Select tool selects the party pin and shows its controls", async ({ page }) => {
  const errors = setupErrorTracking(page);

  await navigateToMap(page, TEST_MAPS.grid);
  await waitForContainer(page);

  const center = await placePartyPin(page);

  // Switching to select hides the card until the pin is actually selected
  await selectToolByTitle(page, "Select and move");
  await page.waitForTimeout(200);
  expect(await page.locator(".windrose-party-controls").count()).toBe(0);

  // Clicking the pin's cell selects it — the controls card appears
  await page.mouse.click(center.x, center.y);
  await page.waitForTimeout(300);
  expect(await page.locator(".windrose-party-controls").isVisible()).toBe(true);

  // Clicking empty ground deselects. The canvas is crowded in the E2E
  // viewport — the controls card flips above/below the pin, the EdgeRail
  // overlay covers the left band, the drawer dock the right — so ask the
  // DOM directly: use the first candidate point where the topmost element
  // is actually the canvas (a click on chrome is not a canvas miss).
  const missPoint = await page.evaluate((c: any) => {
    const candidates = [
      { x: c.x - 150, y: c.y - 150 },
      { x: c.x + 150, y: c.y - 150 },
      { x: c.x - 150, y: c.y + 150 },
      { x: c.x + 150, y: c.y + 150 },
      { x: c.x + 100, y: c.y - 100 },
      { x: c.x - 100, y: c.y + 100 }
    ];
    return candidates.find(p => document.elementFromPoint(p.x, p.y)?.tagName === "CANVAS") ?? null;
  }, { x: center.x, y: center.y });
  expect(missPoint).not.toBeNull();
  await page.mouse.click(missPoint!.x, missPoint!.y);
  await page.waitForTimeout(300);
  expect(await page.locator(".windrose-party-controls").count()).toBe(0);

  expect(errors).toHaveLength(0);
});

test("Party pin places with a ring on hex maps", async ({ page }) => {
  const errors = setupErrorTracking(page);

  await navigateToMap(page, TEST_MAPS.hex);
  await waitForContainer(page);

  await placePartyPin(page);

  expect(await page.locator(".windrose-party-pin-overlay").isVisible()).toBe(true);
  expect(await page.locator(".windrose-party-pin-ring").isVisible()).toBe(true);

  // Cells mode renders the hex bloom as polygons
  const cellsToggle = page.locator('.windrose-party-controls-styles button[aria-label="Highlight every cell or hex in range"]');
  await cellsToggle.click();
  await page.waitForTimeout(300);

  const hexCells = page.locator("polygon.windrose-party-pin-range-cell");
  const hexCount = await hexCells.count();
  expect(hexCount).toBeGreaterThan(0);

  expect(errors).toHaveLength(0);
});
