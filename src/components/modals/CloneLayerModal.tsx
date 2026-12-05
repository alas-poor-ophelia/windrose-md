/**
 * CloneLayerModal.tsx
 *
 * Modal for choosing layer clone mode: full clone or map-only.
 * Uses native Obsidian Modal via the bridge when available,
 * falls back to Preact overlay otherwise.
 */

import type { TargetedMouseEvent, VNode } from 'preact';

import { Modal } from 'obsidian';
import type { App } from 'obsidian';


type CloneMode = 'all' | 'mapOnly';

interface CloneLayerModalProps {
  layerName: string;
  onClone: (mode: CloneMode) => void;
  onCancel: () => void;
}

function openNativeCloneLayerModal(options: {
  app: App;
  layerName: string;
  onClone: (mode: CloneMode) => void;
  onCancel?: () => void;
}): boolean {
  try {

    const { app, layerName, onClone, onCancel } = options;

    const modal = new (class extends Modal {
      private submitted = false;

      override onOpen(): void {
        const { contentEl, titleEl } = this;
        titleEl.setText(`Clone layer "${layerName}"`);

        contentEl.createEl('p', {
          text: 'Clone everything on the layer, or only the map itself, without its objects, text labels, and fog of war.'
        });

        const buttonContainer = contentEl.createDiv({ cls: 'modal-button-container' });

        const cancelBtn = buttonContainer.createEl('button', { text: 'Cancel' });
        cancelBtn.addEventListener('click', () => this.close());

        const mapOnlyBtn = buttonContainer.createEl('button', { text: 'Map only' });
        mapOnlyBtn.addEventListener('click', () => {
          this.submitted = true;
          onClone('mapOnly');
          this.close();
        });

        const cloneAllBtn = buttonContainer.createEl('button', {
          text: 'Clone all',
          cls: 'mod-cta'
        });
        cloneAllBtn.addEventListener('click', () => {
          this.submitted = true;
          onClone('all');
          this.close();
        });
      }

      override onClose(): void {
        if (!this.submitted && onCancel) {
          onCancel();
        }
        this.contentEl.empty();
      }
    })(app);

    modal.open();
    return true;
  } catch (e) {
    console.warn('[Windrose] Failed to open native clone modal, falling back to Preact:', (e as Error).message);
    return false;
  }
}

const CloneLayerModal = ({
  layerName,
  onClone,
  onCancel
}: CloneLayerModalProps): VNode => {

  const handleModalClick = (e: TargetedMouseEvent<HTMLDivElement>): void => {
    e.stopPropagation();
  };

  return (
    <div className="windrose-modal-overlay" onClick={onCancel}>
      <div className="windrose-modal-content" onClick={handleModalClick}>
        <h3 className="windrose-modal-title">{`Clone layer "${layerName}"`}</h3>

        <p style={{ margin: '0 0 16px 0' }}>
          {'Clone everything on the layer, or only the map itself, without its objects, text labels, and fog of war.'}
        </p>

        <div className="windrose-modal-buttons">
          <button
            className="windrose-modal-btn windrose-modal-btn-cancel"
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            className="windrose-modal-btn"
            onClick={() => onClone('mapOnly')}
          >
            Map only
          </button>
          <button
            className="windrose-modal-btn windrose-modal-btn-submit"
            onClick={() => onClone('all')}
          >
            Clone all
          </button>
        </div>
      </div>
    </div>
  );
};

export { CloneLayerModal, openNativeCloneLayerModal };