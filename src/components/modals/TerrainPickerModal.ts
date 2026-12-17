import type { App } from 'obsidian';
import { FuzzySuggestModal } from 'obsidian';
import type { TerrainType } from '../../generation/hexTerrainCatalog';

/** Pick a hex world terrain type by name (active types listed first). */
class TerrainPickerModal extends FuzzySuggestModal<TerrainType> {
  constructor(app: App, private readonly types: TerrainType[], private readonly onPick: (type: TerrainType) => void) {
    super(app);
    this.setPlaceholder('Terrain type');
  }

  getItems(): TerrainType[] {
    return this.types;
  }

  getItemText(type: TerrainType): string {
    return type.label;
  }

  onChooseItem(type: TerrainType): void {
    this.onPick(type);
  }
}

export { TerrainPickerModal };
