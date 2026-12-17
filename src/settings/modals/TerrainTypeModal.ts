import type { App } from 'obsidian';
import { Modal, Setting, setIcon } from 'obsidian';
import { COVERS, RELIEFS, scaleRowTo100 } from '../../generation/hexTerrainCatalog';
import type { Cover, Relief, TerrainType } from '../../generation/hexTerrainCatalog';

const RELIEF_LABELS: Readonly<Record<Relief, string>> = {
  water: 'Deep water', shallows: 'Shallow water', flat: 'Flat', hills: 'Hills', mountain: 'Mountains',
};

const COVER_LABELS: Readonly<Record<Cover, string>> = {
  none: 'None (bare ground)', grass: 'Grass', farm: 'Farmland', forest: 'Forest', evergreen: 'Evergreen forest',
  jungle: 'Jungle', marsh: 'Marsh', sand: 'Sand', snow: 'Snow and ice',
};

/** What the edit dialog hands back: the edited type and its neighbour row. */
interface TerrainTypeEdit {
  type: TerrainType;
  row: Record<string, number>;
}

interface TerrainTypeModalOptions {
  /** The type to edit (a copy is edited). */
  type: TerrainType;
  /** Its neighbour row (a copy is edited). */
  row: Record<string, number>;
  /** The active types the row is shown over, in order, with their labels. */
  columns: ReadonlyArray<{ id: string; label: string }>;
  onSave: (edit: TerrainTypeEdit) => void;
  /** Offered for custom types: delete the type for good. */
  onDelete?: () => void;
}

/**
 * Edits one terrain type of the hex world generator: its name, relief,
 * cover, color and tile, and its neighbour row over the active types (the
 * chance, in percent, that a hex next to it gets each type).
 */
class TerrainTypeModal extends Modal {
  private readonly opts: TerrainTypeModalOptions;
  private readonly type: TerrainType;
  private row: Record<string, number>;

  constructor(app: App, opts: TerrainTypeModalOptions) {
    super(app);
    this.opts = opts;
    this.type = { ...opts.type };
    this.row = { ...opts.row };
  }

  override onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    this.setTitle('Edit terrain type');

    new Setting(contentEl)
      .setName('Name')
      .addText(text => text.setValue(this.type.label).onChange(value => { this.type.label = value; }));

    new Setting(contentEl)
      .setName('Relief')
      .addDropdown(dropdown => {
        for (const r of RELIEFS) dropdown.addOption(r, RELIEF_LABELS[r]);
        dropdown.setValue(this.type.relief).onChange(value => { this.type.relief = value as Relief; });
      });

    new Setting(contentEl)
      .setName('Cover')
      .addDropdown(dropdown => {
        for (const c of COVERS) dropdown.addOption(c, COVER_LABELS[c]);
        dropdown.setValue(this.type.cover).onChange(value => { this.type.cover = value as Cover; });
      });

    new Setting(contentEl)
      .setName('Color')
      .setDesc('The hex paint color, shown under the tile.')
      .addColorPicker(picker => picker.setValue(this.type.color).onChange(value => { this.type.color = value; }));

    new Setting(contentEl)
      .setName('Tile')
      .setDesc('A tile tag, or a tile file name without its extension. Left empty or not found, the relief and cover tiles are stacked.')
      .addText(text => text.setPlaceholder('forestedhills').setValue(this.type.tile ?? '').onChange(value => {
        const tile = value.trim();
        if (tile === '') delete this.type.tile;
        else this.type.tile = tile;
      }));

    this.renderRow(contentEl);

    const buttons = new Setting(contentEl);
    if (this.opts.onDelete !== undefined) {
      const onDelete = this.opts.onDelete;
      buttons.addButton(btn => btn.setButtonText('Delete type').setWarning().onClick(() => {
        onDelete();
        this.close();
      }));
    }
    buttons
      .addButton(btn => btn.setButtonText('Cancel').onClick(() => this.close()))
      .addButton(btn => btn.setButtonText('Save').setCta().onClick(() => {
        if (this.type.label.trim() === '') this.type.label = this.opts.type.label;
        this.opts.onSave({ type: this.type, row: this.row });
        this.close();
      }));
  }

  /** The neighbour row over the active types, with its total and a scale-to-100 button. */
  private renderRow(contentEl: HTMLElement): void {
    const ids = this.opts.columns.map(c => c.id);
    let totalText: HTMLElement | null = null;
    let totalEl: HTMLElement | null = null;
    const inputs: HTMLInputElement[] = [];
    const refreshTotal = (): void => {
      const total = ids.reduce((acc, id) => acc + (this.row[id] ?? 0), 0);
      totalText?.setText(`${Math.round(total * 10) / 10}`);
      totalEl?.toggleClass('is-off', Math.abs(total - 100) > 0.05);
    };

    new Setting(contentEl)
      .setName('Neighbours')
      .setDesc('The chance, in percent, that a hex next to this terrain gets each terrain. A total other than 100 is read in proportion.')
      .setHeading();

    const table = contentEl.createEl('table', { cls: 'windrose-hex-neighbour-row' });
    const body = table.createEl('tbody');
    this.opts.columns.forEach(({ id, label }) => {
      const tr = body.createEl('tr');
      tr.createEl('th', { text: label });
      const input = tr.createEl('td').createEl('input', {
        type: 'number',
        cls: 'windrose-hex-neighbour-input',
        attr: { min: '0', step: 'any', 'aria-label': `Chance of ${label.toLowerCase()}` },
      });
      tr.createEl('td', { text: '%' });
      input.value = String(this.row[id] ?? 0);
      input.addEventListener('change', () => {
        const n = Number.parseFloat(input.value);
        this.row[id] = Number.isFinite(n) && n > 0 ? n : 0;
        input.value = String(this.row[id]);
        refreshTotal();
      });
      inputs.push(input);
    });

    const totalRow = body.createEl('tr', { cls: 'windrose-hex-neighbour-total' });
    totalRow.createEl('th', { text: 'Total' });
    totalEl = totalRow.createEl('td');
    totalText = totalEl.createSpan();
    const scaleBtn = totalRow.createEl('td').createEl('button', {
      cls: 'clickable-icon',
      attr: { 'aria-label': 'Scale to 100' },
    });
    setIcon(scaleBtn, 'percent');
    scaleBtn.addEventListener('click', () => {
      this.row = scaleRowTo100(this.row, ids);
      ids.forEach((id, k) => { inputs[k].value = String(this.row[id] ?? 0); });
      refreshTotal();
    });
    refreshTotal();
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}

export { TerrainTypeModal, RELIEF_LABELS, COVER_LABELS };
