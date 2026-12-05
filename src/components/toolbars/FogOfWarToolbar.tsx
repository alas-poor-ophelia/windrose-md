/**
 * FogOfWarToolbar.tsx
 *
 * Floating toolbar for Fog of War drawing tools.
 * Appears when FoW tools are toggled from the visibility menu.
 */

import type { FogOfWarState } from './VisibilityToolbar.tsx';
import type { FogToolId } from '#types/hooks/fog.types';
import type { VNode } from 'preact';

import { useCallback } from 'preact/hooks';
import { Modal } from 'obsidian';
import { useApp } from '../../context/AppContext';
import { Icon } from '../shared/Icon';
import { tooltipRef } from '../shared/obsidianTooltip';


interface FogOfWarToolbarProps {
  isOpen: boolean;
  fogOfWarState: FogOfWarState;
  onFogToolSelect: (tool: FogToolId) => void;
  onFogVisibilityToggle: () => void;
  onFogFillAll: () => void;
  onFogClearAll: () => void;
}

const FogOfWarToolbar = ({
  isOpen,
  fogOfWarState,
  onFogToolSelect,
  onFogVisibilityToggle,
  onFogFillAll,
  onFogClearAll
}: FogOfWarToolbarProps): VNode | null => {
  const app = useApp();

  const handleClearAll = useCallback(() => {
    const modal = new Modal(app);
    modal.titleEl.setText('Clear all fog');
    modal.contentEl.createEl('p', {
      text: 'This will remove all fog from the current layer. This cannot be undone.'
    });

    const buttonRow = modal.contentEl.createDiv({ cls: 'modal-button-container' });
    const cancelBtn = buttonRow.createEl('button', { text: 'Cancel' });
    cancelBtn.addEventListener('click', () => modal.close());

    const deleteBtn = buttonRow.createEl('button', { text: 'Clear all fog', cls: 'mod-warning' });
    deleteBtn.addEventListener('click', () => { modal.close(); onFogClearAll(); });

    modal.open();
  }, [app, onFogClearAll]);

  if (!isOpen) return null;

  return (
    <div className="windrose-fow-floating-toolbar">
      <button
        className={`windrose-fow-tool-btn ${!fogOfWarState.enabled ? 'disabled' : ''}`}
        onClick={onFogVisibilityToggle}
        ref={tooltipRef(fogOfWarState.enabled ? "Hide fog" : "Show fog")}
        disabled={!fogOfWarState.initialized}
      >
        <Icon icon={fogOfWarState.enabled ? "lucide-eye" : "lucide-eye-off"} />
      </button>

      <div className="windrose-fow-floating-separator" />

      <button
        className={`windrose-fow-tool-btn ${fogOfWarState.activeTool === 'paint' ? 'active' : ''}`}
        onClick={() => onFogToolSelect('paint')}
        ref={tooltipRef('Paint fog over the map')}
      >
        <Icon icon="lucide-paintbrush" />
      </button>

      <button
        className={`windrose-fow-tool-btn ${fogOfWarState.activeTool === 'erase' ? 'active' : ''}`}
        onClick={() => onFogToolSelect('erase')}
        ref={tooltipRef('Erase fog to reveal the map')}
      >
        <Icon icon="lucide-eraser" />
      </button>

      <button
        className={`windrose-fow-tool-btn ${fogOfWarState.activeTool === 'rectangle' ? 'active' : ''}`}
        onClick={() => onFogToolSelect('rectangle')}
        ref={tooltipRef('Fog a rectangle: click two corners')}
      >
        <Icon icon="lucide-square" />
      </button>

      <div className="windrose-fow-floating-separator" />

      <button
        className="windrose-fow-tool-btn"
        onClick={onFogFillAll}
        ref={tooltipRef('Fog every painted cell (on a hex map, every hex)')}
      >
        <Icon icon="lucide-paint-bucket" />
      </button>

      <button
        className="windrose-fow-tool-btn"
        onClick={handleClearAll}
        ref={tooltipRef('Remove all fog from the current layer')}
      >
        <Icon icon="lucide-x-square" />
      </button>
    </div>
  );
};

export { FogOfWarToolbar };