/**
 * TravelPackEditModal.ts
 *
 * Native Obsidian modal for editing a travel pack: name/description plus
 * the four entity lists (custom units, terrains, travel modes, per-day
 * allowances). Edits apply immediately to plugin settings (instant-apply,
 * matching the settings tab convention).
 *
 * Text edits commit without re-rendering (re-render would steal focus per
 * keystroke); structural changes (add/remove/dropdown) re-render the list.
 *
 * Removing a custom unit that modes reference converts those modes to the
 * unit's base (distance × factor) so speeds stay semantically identical —
 * never dangling references, never silently wrong numbers. Switching a
 * mode's unit converts its distance the same way when the pack relates the
 * two units.
 *
 * Each list renders as a grid under a row of column labels; the grid
 * templates live in scss/_settings.scss (.windrose-travel-pack-grid--*).
 */

import type { App, ColorComponent } from 'obsidian';
import { DropdownComponent, ExtraButtonComponent, Modal, Notice, Setting, TextComponent, setIcon, setTooltip } from 'obsidian';
import type {
  TravelPack,
  TravelUnit,
  TravelTerrain,
  TravelMode,
  TravelAllowance,
  TravelTimeUnit,
} from '#types/settings/travelPack.types';
import type { WindrosePlugin } from '../tabs/settingsTabContext';
import { ConfirmModal } from './ConfirmModal';
import {
  createTravelAllowance,
  createTravelMode,
  createTravelTerrain,
  createTravelUnit,
  convertModeDistance,
  findModesReferencingUnit,
  movePackItem,
  removePackItem,
  removeTravelPack,
  resolvePackUnit,
  upsertPackItem,
  upsertTravelPack,
} from '../../travel/travelPackOperations';
import { colorsMatch, getColorPalette } from '../../drawing/colorOperations';
import { ColorEditModal } from './ColorEditModal';

const DEFAULT_TERRAIN_COLOR = '#a8a29e';
const MODE_TIME_UNITS: TravelTimeUnit[] = ['minutes', 'hours', 'days'];
/** Common units offered in a mode's unit list; any other unit goes in "Other unit" */
const STANDARD_UNITS = ['mi', 'km', 'ft', 'm'];
const OTHER_UNIT = 'other';
const MAX_DAY_HOURS = 24;

type PackListKey = keyof PackItemTypes;

/** A positive number that may also have an upper limit, with its own message */
interface NumberLimit {
  max: number;
  message: string;
}

/** Maps each pack list key to its entity type so patchItem patches typecheck */
interface PackItemTypes {
  units: TravelUnit;
  terrains: TravelTerrain;
  modes: TravelMode;
  allowances: TravelAllowance;
}

class TravelPackEditModal extends Modal {
  private plugin: WindrosePlugin;
  private packId: string;
  private onChanged: () => void;
  private notifyTimer: number | null = null;
  /** Terrain ids whose full palette list is open, kept across re-renders */
  private expandedTerrains = new Set<string>();
  /** Live palette container per terrain id, so a palette change repaints in
   *  place instead of re-rendering (and unfocusing) the whole modal */
  private terrainPaletteEls = new Map<string, HTMLElement>();
  /** Fingerprint of the palette the strips were last drawn from */
  private paletteSignature = '';
  private settingsListener: (() => void) | null = null;
  /** Row colour picker per terrain id, so a colour set outside the row shows in it */
  private terrainColorPickers = new Map<string, ColorComponent>();
  /** Inputs that a re-render may need to focus, keyed `name:<id>` or `unit:<id>` */
  private focusTargets = new Map<string, HTMLInputElement>();
  /** Focus target to focus and scroll to after the next render */
  private pendingFocus: string | null = null;
  /** Mode ids whose unit list sits on "Other unit", kept across re-renders */
  private otherUnitModes = new Set<string>();
  /** Mode ids whose distance was typed since the last render: a unit picked
   *  right after typing the number belongs to it, so it is not converted */
  private typedDistances = new Set<string>();
  /** The pack was just created by the settings tab's + button */
  private isNew: boolean;
  /** Whether anything was committed since the modal opened */
  private edited = false;

  constructor(app: App, plugin: WindrosePlugin, packId: string, onChanged: () => void, options: { isNew?: boolean } = {}) {
    super(app);
    this.plugin = plugin;
    this.packId = packId;
    this.onChanged = onChanged;
    this.isNew = options.isNew ?? false;
  }

  private getPack(): TravelPack | null {
    return (this.plugin.settings.travelPacks ?? []).find(p => p.id === this.packId) ?? null;
  }

  /**
   * Settings mutate synchronously; persistence + onChanged fan out either
   * immediately (structural edits, rerender=true) or debounced (per-keystroke
   * text edits, rerender=false). onChanged rebuilds the settings tab behind
   * the modal AND dispatches windrose-settings-changed to every open map
   * view — per-character that cascade is a full-app refresh storm.
   */
  private commit(pack: TravelPack, rerender: boolean): void {
    this.edited = true;
    this.plugin.settings.travelPacks = upsertTravelPack(this.plugin.settings.travelPacks ?? [], pack);
    if (rerender) {
      this.flushNotify();
      this.render();
    } else {
      if (this.notifyTimer != null) window.clearTimeout(this.notifyTimer);
      this.notifyTimer = window.setTimeout(() => this.flushNotify(), 600);
    }
  }

  /** Persist settings and notify listeners, cancelling any pending debounce */
  private flushNotify(): void {
    if (this.notifyTimer != null) {
      window.clearTimeout(this.notifyTimer);
      this.notifyTimer = null;
    }
    void this.plugin.saveSettings();
    this.onChanged();
  }

  /**
   * Patch one field of a pack entity by id, spreading the LIVE entity from
   * settings — never the render-time closure copy. Spreading the captured
   * entity would clobber every other field edited since the last re-render
   * (the stale-closure clobber: type a name, then a factor, name reverts).
   */
  private patchItem<K extends keyof PackItemTypes>(
    key: K,
    itemId: string,
    patch: Partial<PackItemTypes[K]>,
    rerender = false
  ): void {
    const current = this.getPack();
    if (!current) return;
    const item = (current[key] as PackItemTypes[K][]).find(e => e.id === itemId);
    if (!item) return;
    this.commit(upsertPackItem(current, key, { ...item, ...patch }), rerender);
  }

  /** Parse a positive number from an input; returns null when invalid */
  private parsePositive(raw: string): number | null {
    if (raw.trim() === '') return null;
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) return null;
    return value;
  }

  private setInvalid(input: HTMLInputElement, invalid: boolean): void {
    input.toggleClass('is-invalid', invalid);
    if (invalid) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }

  /**
   * Bind a numeric field so half-typed values ('', '0', '0.') never nag.
   *
   * Typing an invalid value only marks the input (silent, per keystroke);
   * the Notice fires once on commit — blur or Enter — and the value the
   * field had before this edit comes back (and is saved again: typing "25"
   * passes through a valid "2" on the way). Valid keystrokes still apply
   * live, as before. `limit` adds an upper bound, read at check time.
   */
  private bindPositiveNumber(
    input: HTMLInputElement,
    label: string,
    initial: number,
    apply: (value: number) => void,
    limit?: () => NumberLimit
  ): void {
    let before = initial;
    input.addEventListener('focus', () => {
      const value = this.parsePositive(input.value);
      if (value != null) before = value;
    });
    const problem = (): string | null => {
      const value = this.parsePositive(input.value);
      if (value == null) return `${label} must be a number greater than zero.`;
      const bound = limit?.();
      if (bound != null && value > bound.max) return bound.message;
      return null;
    };
    input.addEventListener('input', () => {
      if (problem() != null) {
        this.setInvalid(input, true);
        return;
      }
      this.setInvalid(input, false);
      apply(Number(input.value));
    });
    input.addEventListener('change', () => {
      const message = problem();
      if (message == null) {
        before = Number(input.value);
        return;
      }
      new Notice(message);
      input.value = String(before);
      this.setInvalid(input, false);
      apply(before);
    });
  }

  /**
   * Bind a text field that must not be empty, the same way as numbers:
   * a blank field is marked while typing and never saved, and on commit a
   * Notice explains and the text from before this edit comes back.
   */
  private bindRequiredText(
    input: HTMLInputElement,
    label: string,
    initial: string,
    apply: (value: string) => void
  ): void {
    let before = initial;
    input.addEventListener('focus', () => {
      if (input.value.trim() !== '') before = input.value.trim();
    });
    input.addEventListener('input', () => {
      const value = input.value.trim();
      this.setInvalid(input, value === '');
      if (value !== '') apply(value);
    });
    input.addEventListener('change', () => {
      if (input.value.trim() !== '') {
        before = input.value.trim();
        return;
      }
      new Notice(`${label} cannot be empty.`);
      input.value = before;
      this.setInvalid(input, false);
      apply(before);
    });
  }

  /** A text input in a grid cell, bound so it can never save an empty value */
  private addRequiredText(
    parentEl: HTMLElement,
    label: string,
    value: string,
    apply: (value: string) => void,
    focusKey?: string
  ): TextComponent {
    const text = new TextComponent(parentEl);
    text.setValue(value);
    text.setPlaceholder(label);
    text.inputEl.setAttribute('aria-label', label);
    this.bindRequiredText(text.inputEl, label, value, apply);
    if (focusKey != null) this.focusTargets.set(focusKey, text.inputEl);
    return text;
  }

  /** A number input in a grid cell, bound to stay positive (and under `limit`) */
  private addPositiveNumber(
    parentEl: HTMLElement,
    label: string,
    value: number,
    apply: (value: number) => void,
    limit?: () => NumberLimit
  ): TextComponent {
    const text = new TextComponent(parentEl);
    text.setValue(String(value));
    text.inputEl.type = 'number';
    text.inputEl.setAttribute('aria-label', label);
    this.bindPositiveNumber(text.inputEl, label, value, apply, limit);
    return text;
  }

  /** One list row: a Setting whose control area is the section's grid */
  private createRow(containerEl: HTMLElement, grid: string): Setting {
    const row = new Setting(containerEl);
    row.settingEl.addClass('windrose-travel-pack-row');
    row.controlEl.addClass('windrose-travel-pack-grid', `windrose-travel-pack-grid--${grid}`);
    return row;
  }

  /** Column labels above a list, laid out on the same grid as its rows */
  private renderColumnLabels(containerEl: HTMLElement, grid: string, labels: string[]): void {
    const header = containerEl.createDiv({
      cls: ['windrose-travel-pack-grid', `windrose-travel-pack-grid--${grid}`, 'windrose-travel-pack-columns'],
      attr: { 'aria-hidden': 'true' },
    });
    for (const label of labels) header.createDiv({ cls: 'windrose-travel-pack-column-label', text: label });
    // Empty cell over the row buttons
    header.createDiv();
  }

  /** Move up, move down and remove buttons at the end of a row */
  private addRowActions(
    row: Setting,
    key: PackListKey,
    itemId: string,
    index: number,
    count: number,
    removeLabel: string,
    onRemove: () => void
  ): void {
    const actions = row.controlEl.createDiv({ cls: 'windrose-travel-pack-actions' });
    new ExtraButtonComponent(actions)
      .setIcon('chevron-up')
      .setTooltip('Move up')
      .setDisabled(index === 0)
      .onClick(() => { this.moveItem(key, itemId, -1); });
    new ExtraButtonComponent(actions)
      .setIcon('chevron-down')
      .setTooltip('Move down')
      .setDisabled(index === count - 1)
      .onClick(() => { this.moveItem(key, itemId, 1); });
    new ExtraButtonComponent(actions)
      .setIcon('trash-2')
      .setTooltip(removeLabel)
      .onClick(onRemove);
  }

  private moveItem(key: PackListKey, itemId: string, offset: number): void {
    const current = this.getPack();
    if (current) this.commit(movePackItem(current, key, itemId, offset), true);
  }

  /** Add a new entity and focus its name field after the re-render */
  private addItem(key: PackListKey, item: PackItemTypes[PackListKey]): void {
    const current = this.getPack();
    if (!current) return;
    this.pendingFocus = `name:${item.id}`;
    this.commit(upsertPackItem(current, key, item), true);
  }

  override onOpen(): void {
    this.modalEl.addClass('windrose-travel-pack-modal');
    // The title sits in the modal header, which stays put while the content scrolls
    this.setTitle('Edit travel pack');
    this.settingsListener = () => { this.handleSettingsChanged(); };
    window.addEventListener('windrose-settings-changed', this.settingsListener);
    this.render();
  }

  /** Fingerprint of the palette: identity, colour and label of every entry */
  private computePaletteSignature(): string {
    return getColorPalette().map(entry => `${entry.id}:${entry.color}:${entry.label}`).join('|');
  }

  /**
   * Repaint terrain palettes when the palette itself changed (a colour added
   * or edited elsewhere). Every settings save fires this event — including
   * this modal's own debounced text saves — so the signature check is what
   * keeps typing from being interrupted by a repaint.
   */
  private handleSettingsChanged(): void {
    const signature = this.computePaletteSignature();
    if (signature === this.paletteSignature) return;
    this.paletteSignature = signature;
    const pack = this.getPack();
    if (!pack) return;
    for (const [terrainId, paletteEl] of this.terrainPaletteEls) {
      const terrain = pack.terrains.find(t => t.id === terrainId);
      if (terrain) this.fillTerrainPalette(paletteEl, terrain);
    }
  }

  private render(): void {
    const { contentEl } = this;
    // The content area is the scroll container; keep its place across the rebuild
    const scrollTop = contentEl.scrollTop;
    contentEl.empty();
    this.terrainPaletteEls.clear();
    this.terrainColorPickers.clear();
    this.focusTargets.clear();
    this.typedDistances.clear();
    this.paletteSignature = this.computePaletteSignature();
    const pack = this.getPack();
    if (!pack) {
      contentEl.createEl('p', { text: 'This travel pack no longer exists.' });
      return;
    }

    new Setting(contentEl)
      .setName('Name')
      .addText(text => {
        text.setValue(pack.name);
        this.bindRequiredText(text.inputEl, 'Pack name', pack.name, value => {
          const current = this.getPack();
          if (current) this.commit({ ...current, name: value }, false);
        });
      });

    new Setting(contentEl)
      .setName('Description')
      .addText(text => {
        text.setValue(pack.description ?? '');
        text.setPlaceholder('Optional');
        text.onChange(value => {
          const current = this.getPack();
          if (!current) return;
          const trimmed = value.trim();
          if (trimmed === '') {
            const { description: _removed, ...rest } = current;
            this.commit(rest, false);
          } else {
            this.commit({ ...current, description: trimmed }, false);
          }
        });
      });

    this.renderUnits(contentEl, pack);
    this.renderTerrains(contentEl, pack);
    this.renderModes(contentEl, pack);
    this.renderAllowances(contentEl, pack);

    contentEl.scrollTop = scrollTop;
    if (this.pendingFocus != null) {
      const target = this.focusTargets.get(this.pendingFocus);
      this.pendingFocus = null;
      if (target) {
        target.focus();
        target.select();
        target.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  // ===========================================
  // Custom units
  // ===========================================

  private renderUnits(containerEl: HTMLElement, pack: TravelPack): void {
    new Setting(containerEl).setName('Custom units').setHeading()
      .setDesc('Distance units from your game, each defined as a number of a standard unit. For example, a hex that is 6 mi across equals 6, with mi as its base unit.')
      .addExtraButton(btn => btn
        .setIcon('plus')
        .setTooltip('Add unit')
        .onClick(() => { this.addItem('units', createTravelUnit()); }));

    if (pack.units.length > 0) {
      this.renderColumnLabels(containerEl, 'units', ['Name', 'Abbreviation', 'Equals', 'Base unit']);
    }
    pack.units.forEach((unit, index) => {
      const row = this.createRow(containerEl, 'units');
      this.addRequiredText(row.controlEl, 'Unit name', unit.name, name => {
        this.patchItem('units', unit.id, { name });
      }, `name:${unit.id}`);
      // The abbreviation is optional: without one, the name stands in
      const abbreviation = new TextComponent(row.controlEl);
      abbreviation.setValue(unit.abbreviation);
      abbreviation.setPlaceholder('Optional');
      abbreviation.inputEl.setAttribute('aria-label', 'Abbreviation');
      abbreviation.onChange(value => {
        this.patchItem('units', unit.id, { abbreviation: value.trim() });
      });
      this.addPositiveNumber(row.controlEl, 'Conversion factor', unit.factor, factor => {
        this.patchItem('units', unit.id, { factor });
      });
      this.addRequiredText(row.controlEl, 'Base unit', unit.baseUnit, baseUnit => {
        this.patchItem('units', unit.id, { baseUnit });
      });
      this.addRowActions(row, 'units', unit.id, index, pack.units.length, 'Remove unit', () => {
        void this.removeUnit(unit.id);
      });
    });
  }

  /** Unit removal converts referencing modes to the unit's base so speeds keep meaning */
  private async removeUnit(unitId: string): Promise<void> {
    const pack = this.getPack();
    if (!pack) return;
    const unit = resolvePackUnit(pack, unitId);
    const referencing = findModesReferencingUnit(pack, unitId);

    if (unit && referencing.length > 0) {
      const confirmed = await new ConfirmModal(this.app, {
        message: `${referencing.length} travel ${referencing.length === 1 ? 'mode uses' : 'modes use'} "${unit.name}". Removing the unit converts ${referencing.length === 1 ? 'that mode' : 'those modes'} to ${unit.baseUnit} (1 ${unit.name} = ${unit.factor} ${unit.baseUnit}). The speeds stay the same.`,
        confirmText: 'Remove unit',
      }).openAndGetValue();
      if (!confirmed) return;
    }

    let next = pack;
    if (unit) {
      for (const mode of referencing) {
        const converted: TravelMode = {
          ...mode,
          distance: mode.distance * unit.factor,
          unit: { type: 'standard', unit: unit.baseUnit },
        };
        next = upsertPackItem(next, 'modes', converted);
      }
    }
    this.commit(removePackItem(next, 'units', unitId), true);
  }

  // ===========================================
  // Terrains
  // ===========================================

  private renderTerrains(containerEl: HTMLElement, pack: TravelPack): void {
    new Setting(containerEl).setName('Terrain types').setHeading()
      .setDesc('Each terrain multiplies travel speed. Above 1 is faster (a road) and below 1 is slower (a swamp). The measure tool reads a route\'s terrain from the map. A cell or hex painted in a terrain\'s color, or holding a tile with its tag, counts as that terrain. When two terrains tie on a stretch of route and the stretch before it does not decide, the one higher in this list wins.')
      .addExtraButton(btn => btn
        .setIcon('plus')
        .setTooltip('Add terrain')
        .onClick(() => { this.addItem('terrains', createTravelTerrain({ color: DEFAULT_TERRAIN_COLOR })); }));

    if (pack.terrains.length > 0) {
      this.renderColumnLabels(containerEl, 'terrains', ['Name', 'Multiplier', 'Color']);
    }
    pack.terrains.forEach((terrain, index) => {
      const row = this.createRow(containerEl, 'terrains');
      this.addRequiredText(row.controlEl, 'Terrain name', terrain.name, name => {
        this.patchItem('terrains', terrain.id, { name });
      }, `name:${terrain.id}`);
      this.addPositiveNumber(row.controlEl, 'Speed multiplier', terrain.multiplier, multiplier => {
        this.patchItem('terrains', terrain.id, { multiplier });
      });
      row.addColorPicker(picker => {
        picker.setValue(terrain.color ?? DEFAULT_TERRAIN_COLOR);
        picker.onChange(value => {
          this.patchItem('terrains', terrain.id, { color: value });
        });
        this.terrainColorPickers.set(terrain.id, picker);
      });
      this.addRowActions(row, 'terrains', terrain.id, index, pack.terrains.length, 'Remove terrain', () => {
        void this.removeTerrain(terrain.id);
      });
      this.renderTerrainDetails(containerEl, terrain);
    });
  }

  /** Routes store terrain ids, so removal makes them fall back to plain speed */
  private async removeTerrain(terrainId: string): Promise<void> {
    const terrain = this.getPack()?.terrains.find(t => t.id === terrainId);
    if (!terrain) return;
    const confirmed = await new ConfirmModal(this.app, {
      message: `Remove terrain "${terrain.name}"? Routes that use it will travel at plain speed.`,
      confirmText: 'Remove terrain',
      isDestructive: true,
    }).openAndGetValue();
    if (!confirmed) return;
    const current = this.getPack();
    if (current) this.commit(removePackItem(current, 'terrains', terrainId), true);
  }

  /**
   * The second line of a terrain row: a one-click strip of the user's own
   * map palette (so route colors match the paint they describe without
   * copying hex codes through the OS color dialog), and the tile tag that
   * automatic categorization matches placed tiles against.
   *
   * This is a plain block rather than a Setting because the modal hides
   * `.setting-item-info` on pack rows — setName/setDesc would render nothing.
   */
  private renderTerrainDetails(containerEl: HTMLElement, terrain: TravelTerrain): void {
    const details = containerEl.createDiv({ cls: 'windrose-travel-terrain-details' });

    const palette = details.createDiv({ cls: 'windrose-travel-terrain-palette' });
    this.terrainPaletteEls.set(terrain.id, palette);
    this.fillTerrainPalette(palette, terrain);

    const tagField = details.createDiv({ cls: 'windrose-travel-terrain-tag' });
    const input = tagField.createEl('input', {
      cls: 'windrose-travel-terrain-tag-input',
      attr: { type: 'text', placeholder: 'Tile tag', 'aria-label': 'Tile tag' },
    });
    input.value = terrain.tileTag ?? '';
    input.addEventListener('input', () => {
      const trimmed = input.value.trim();
      const current = this.getPack();
      if (!current) return;
      if (trimmed === '') {
        const item = current.terrains.find(t => t.id === terrain.id);
        if (!item) return;
        const { tileTag: _removed, ...rest } = item;
        this.commit(upsertPackItem(current, 'terrains', rest), false);
      } else {
        this.patchItem('terrains', terrain.id, { tileTag: trimmed });
      }
    });
    tagField.createDiv({
      cls: 'windrose-travel-terrain-hint',
      text: 'A cell or hex that holds a tile with this tag counts as this terrain.',
    });
  }

  /**
   * The palette region of a terrain row: the compact one-click strip, an
   * ellipsis toggle, and (when open) the same palette spelled out with
   * labels plus an "Add color" entry. Repainted in place so an added colour
   * shows up without re-rendering the modal.
   */
  private fillTerrainPalette(paletteEl: HTMLElement, terrain: TravelTerrain): void {
    paletteEl.empty();
    const entries = getColorPalette();
    const activeColor = terrain.color ?? DEFAULT_TERRAIN_COLOR;
    const expanded = this.expandedTerrains.has(terrain.id);

    const swatches = paletteEl.createDiv({ cls: 'windrose-travel-terrain-swatches' });
    for (const entry of entries) {
      const swatch = swatches.createEl('button', {
        cls: 'windrose-travel-terrain-swatch',
        attr: { type: 'button' },
      });
      swatch.setCssStyles({ backgroundColor: entry.color });
      setTooltip(swatch, entry.label);
      swatch.setAttribute('aria-label', entry.label);
      if (colorsMatch(entry.color, activeColor)) swatch.addClass('is-selected');
      swatch.onclick = () => {
        this.patchItem('terrains', terrain.id, { color: entry.color }, true);
      };
    }

    const moreBtn = swatches.createEl('button', {
      cls: 'windrose-travel-terrain-more',
      attr: { type: 'button', 'aria-label': 'More colors', 'aria-expanded': String(expanded) },
    });
    setIcon(moreBtn, 'more-horizontal');
    setTooltip(moreBtn, 'More colors');
    if (expanded) moreBtn.addClass('is-active');
    moreBtn.onclick = () => {
      if (expanded) {
        this.expandedTerrains.delete(terrain.id);
      } else {
        this.expandedTerrains.add(terrain.id);
      }
      this.fillTerrainPalette(paletteEl, terrain);
    };

    if (!expanded) return;

    const list = paletteEl.createDiv({ cls: 'windrose-travel-terrain-expanded' });
    for (const entry of entries) {
      const option = list.createEl('button', {
        cls: 'windrose-travel-terrain-option',
        attr: { type: 'button', 'aria-label': entry.label },
      });
      const chip = option.createSpan({ cls: 'windrose-travel-terrain-option-swatch' });
      chip.setCssStyles({ backgroundColor: entry.color });
      option.createSpan({ cls: 'windrose-travel-terrain-option-label', text: entry.label });
      if (colorsMatch(entry.color, activeColor)) option.addClass('is-selected');
      option.onclick = () => {
        this.patchItem('terrains', terrain.id, { color: entry.color }, true);
      };
    }

    const addBtn = list.createEl('button', {
      cls: 'windrose-travel-terrain-add',
      attr: { type: 'button', 'aria-label': 'Add color' },
    });
    const addIcon = addBtn.createSpan({ cls: 'windrose-travel-terrain-add-icon' });
    setIcon(addIcon, 'plus');
    addBtn.createSpan({ cls: 'windrose-travel-terrain-option-label', text: 'Add color' });
    setTooltip(addBtn, 'Add color');
    addBtn.onclick = () => { this.addPaletteColor(terrain.id); };
  }

  /**
   * Open the shared colour editor in create mode; whatever the user adds
   * becomes this terrain's colour. The new entry is identified by diffing
   * the custom-colour ids, so a cancelled dialog changes nothing.
   */
  private addPaletteColor(terrainId: string): void {
    const beforeIds = new Set((this.plugin.settings.customPaletteColors ?? []).map(c => c.id));
    new ColorEditModal(this.app, this.plugin, null, () => {
      const added = (this.plugin.settings.customPaletteColors ?? []).find(c => !beforeIds.has(c.id));
      this.expandedTerrains.add(terrainId);
      if (added) {
        this.patchItem('terrains', terrainId, { color: added.color });
        this.terrainColorPickers.get(terrainId)?.setValue(added.color);
      }
      // ColorEditModal only mutates settings — persist here, which also fires
      // windrose-settings-changed for every other palette consumer.
      this.flushNotify();
      this.paletteSignature = this.computePaletteSignature();
      const paletteEl = this.terrainPaletteEls.get(terrainId);
      const terrain = this.getPack()?.terrains.find(t => t.id === terrainId);
      if (paletteEl && terrain) this.fillTerrainPalette(paletteEl, terrain);
    }).open();
  }

  // ===========================================
  // Travel modes
  // ===========================================

  private renderModes(containerEl: HTMLElement, pack: TravelPack): void {
    new Setting(containerEl).setName('Travel modes').setHeading()
      .setDesc('Ways to travel, each with a speed given as a distance per time. For example, 24 mi per 8 hours, or 3 hexes per 1 day. For a unit that is not in the list, choose the other unit option and type its name.')
      .addExtraButton(btn => btn
        .setIcon('plus')
        .setTooltip('Add mode')
        .onClick(() => { this.addItem('modes', createTravelMode()); }));

    if (pack.modes.length > 0) {
      this.renderColumnLabels(containerEl, 'modes', ['Name', 'Distance', 'Unit', 'Time', '']);
    }
    pack.modes.forEach((mode, index) => {
      const row = this.createRow(containerEl, 'modes');
      this.addRequiredText(row.controlEl, 'Mode name', mode.name, name => {
        this.patchItem('modes', mode.id, { name });
      }, `name:${mode.id}`);
      this.addPositiveNumber(row.controlEl, 'Distance', mode.distance, distance => {
        this.typedDistances.add(mode.id);
        this.patchItem('modes', mode.id, { distance });
      });
      this.renderModeUnit(row.controlEl.createDiv({ cls: 'windrose-travel-pack-unit-cell' }), pack, mode);
      this.addPositiveNumber(row.controlEl, 'Time span', mode.timeValue, timeValue => {
        this.patchItem('modes', mode.id, { timeValue });
      });
      const timeUnit = new DropdownComponent(row.controlEl);
      for (const unit of MODE_TIME_UNITS) timeUnit.addOption(unit, unit);
      timeUnit.setValue(mode.timeUnit);
      timeUnit.selectEl.setAttribute('aria-label', 'Time unit');
      timeUnit.onChange(value => {
        // Options are populated from MODE_TIME_UNITS, so the cast is sound
        this.patchItem('modes', mode.id, { timeUnit: value as TravelTimeUnit });
      });
      this.addRowActions(row, 'modes', mode.id, index, pack.modes.length, 'Remove mode', () => {
        const current = this.getPack();
        if (current) this.commit(removePackItem(current, 'modes', mode.id), true);
      });
    });
  }

  /**
   * A mode's distance unit as one list: the pack's own units (referenced by
   * id, never by name: TM-11), the common standard units, and "Other unit",
   * which shows a text box for any other unit name.
   */
  private renderModeUnit(cellEl: HTMLElement, pack: TravelPack, mode: TravelMode): void {
    const dropdown = new DropdownComponent(cellEl);
    dropdown.selectEl.setAttribute('aria-label', 'Unit');
    for (const unit of pack.units) dropdown.addOption(`custom:${unit.id}`, unit.name);
    for (const unit of STANDARD_UNITS) dropdown.addOption(`standard:${unit}`, unit);
    dropdown.addOption(OTHER_UNIT, 'Other unit');

    const ref = mode.unit;
    if (ref.type === 'custom') {
      dropdown.setValue(`custom:${ref.unitId}`);
    } else {
      const standard = STANDARD_UNITS.find(u => u === ref.unit.trim().toLowerCase());
      dropdown.setValue(standard != null && !this.otherUnitModes.has(mode.id) ? `standard:${standard}` : OTHER_UNIT);
    }
    dropdown.onChange(value => { this.changeModeUnit(mode.id, value); });

    if (dropdown.getValue() === OTHER_UNIT && ref.type === 'standard') {
      this.addRequiredText(cellEl, 'Unit', ref.unit, unit => {
        this.patchItem('modes', mode.id, { unit: { type: 'standard', unit } });
      }, `unit:${mode.id}`);
    }
  }

  /**
   * Switch a mode's unit from the unit list. When the pack relates the old
   * and new units, the distance is converted so the speed stays the same,
   * unless the distance was just typed: then the user is entering a new
   * number and unit together ("2", then "League").
   */
  private changeModeUnit(modeId: string, value: string): void {
    const pack = this.getPack();
    const live = pack?.modes.find(m => m.id === modeId);
    if (!pack || !live) return;

    if (value === OTHER_UNIT) {
      this.otherUnitModes.add(modeId);
      this.pendingFocus = `unit:${modeId}`;
      // A pack unit typed by name means the same unit, so the speed is unchanged
      const typed = live.unit.type === 'custom'
        ? resolvePackUnit(pack, live.unit.unitId)
        : null;
      const unit: TravelMode['unit'] = typed != null
        ? { type: 'standard', unit: typed.abbreviation !== '' ? typed.abbreviation : typed.name }
        : live.unit;
      this.patchItem('modes', modeId, { unit }, true);
      return;
    }

    this.otherUnitModes.delete(modeId);
    const unit: TravelMode['unit'] = value.startsWith('custom:')
      ? { type: 'custom', unitId: value.slice('custom:'.length) }
      : { type: 'standard', unit: value.slice('standard:'.length) };
    if (this.typedDistances.has(modeId)) {
      this.patchItem('modes', modeId, { unit }, true);
      return;
    }
    const from = this.unitLabel(pack, live.unit);
    const to = this.unitLabel(pack, unit);
    const converted = convertModeDistance(pack, live.distance, live.unit, unit);
    if (converted != null && converted !== live.distance) {
      new Notice(`Changed ${live.name} from ${live.distance} ${from} to ${converted} ${to}, so its speed stays the same.`);
      this.patchItem('modes', modeId, { unit, distance: converted }, true);
      return;
    }
    if (converted == null && from.toLowerCase() !== to.toLowerCase()) {
      new Notice(`${live.name} now covers ${live.distance} ${to}. This pack does not say how ${from} and ${to} relate, so check that the distance is right.`);
    }
    this.patchItem('modes', modeId, { unit }, true);
  }

  /** The name a mode unit shows as */
  private unitLabel(pack: TravelPack, ref: TravelMode['unit']): string {
    if (ref.type === 'standard') return ref.unit;
    return resolvePackUnit(pack, ref.unitId)?.name ?? 'a removed unit';
  }

  // ===========================================
  // Per-day allowances
  // ===========================================

  private renderAllowances(containerEl: HTMLElement, pack: TravelPack): void {
    new Setting(containerEl).setName('Day lengths').setHeading()
      .setDesc('How many hours of travel count as one day. For example, 8 hours at a normal pace or 12 on a forced march. The measure tool uses the day length you choose to show travel time in days.')
      .addExtraButton(btn => btn
        .setIcon('plus')
        .setTooltip('Add day length')
        .onClick(() => { this.addItem('allowances', createTravelAllowance()); }));

    if (pack.allowances.length > 0) {
      this.renderColumnLabels(containerEl, 'allowances', ['Name', 'Travel time', 'Unit']);
    }
    pack.allowances.forEach((allowance, index) => {
      const row = this.createRow(containerEl, 'allowances');
      this.addRequiredText(row.controlEl, 'Day length name', allowance.name, name => {
        this.patchItem('allowances', allowance.id, { name });
      }, `name:${allowance.id}`);
      this.addPositiveNumber(row.controlEl, 'Time per day', allowance.timeValue, timeValue => {
        this.patchItem('allowances', allowance.id, { timeValue });
      }, () => (allowance.timeUnit === 'minutes'
        ? { max: MAX_DAY_HOURS * 60, message: `A day length can be at most ${MAX_DAY_HOURS * 60} minutes (${MAX_DAY_HOURS} hours).` }
        : { max: MAX_DAY_HOURS, message: `A day length can be at most ${MAX_DAY_HOURS} hours.` }));
      const timeUnit = new DropdownComponent(row.controlEl);
      timeUnit.addOption('hours', 'Hours/day');
      timeUnit.addOption('minutes', 'Minutes/day');
      timeUnit.setValue(allowance.timeUnit);
      timeUnit.selectEl.setAttribute('aria-label', 'Time unit');
      timeUnit.onChange(value => {
        // Options are 'hours'/'minutes' only, matching the allowance union
        this.changeAllowanceUnit(allowance.id, value as TravelAllowance['timeUnit']);
      });
      this.addRowActions(row, 'allowances', allowance.id, index, pack.allowances.length, 'Remove day length', () => {
        const current = this.getPack();
        if (current) this.commit(removePackItem(current, 'allowances', allowance.id), true);
      });
    });
  }

  /** Switching hours and minutes converts the number, so the day keeps its length */
  private changeAllowanceUnit(allowanceId: string, timeUnit: TravelAllowance['timeUnit']): void {
    const live = this.getPack()?.allowances.find(a => a.id === allowanceId);
    if (!live || live.timeUnit === timeUnit) return;
    const timeValue = Math.round((timeUnit === 'minutes' ? live.timeValue * 60 : live.timeValue / 60) * 10000) / 10000;
    new Notice(`Changed ${live.name} from ${live.timeValue} ${live.timeUnit} to ${timeValue} ${timeUnit}, so the day stays the same length.`);
    this.patchItem('allowances', allowanceId, { timeUnit, timeValue }, true);
  }

  override onClose(): void {
    // Flush any debounced text-edit save so closing the modal never drops
    // the last keystrokes.
    if (this.notifyTimer != null) this.flushNotify();
    // A pack made by the settings tab's + button and closed untouched was
    // never wanted: remove it instead of leaving an empty "New travel pack".
    if (this.isNew && !this.edited) {
      this.plugin.settings.travelPacks = removeTravelPack(this.plugin.settings.travelPacks ?? [], this.packId);
      this.flushNotify();
    }
    if (this.settingsListener) {
      window.removeEventListener('windrose-settings-changed', this.settingsListener);
      this.settingsListener = null;
    }
    this.terrainPaletteEls.clear();
    this.terrainColorPickers.clear();
    this.focusTargets.clear();
    this.contentEl.empty();
  }
}

export { TravelPackEditModal };
