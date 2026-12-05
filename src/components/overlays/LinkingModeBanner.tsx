import type { LinkingSource } from '../../context/ObjectLinkingContext.tsx';

import { useEffect, useRef } from 'preact/hooks';
import type { VNode } from 'preact';
import { getObjectType } from '../../objects/objectTypeResolver';
import { Icon } from '../shared/Icon';
import { tooltipRef } from '../shared/obsidianTooltip';






interface LinkingModeBannerProps {
  linkingFrom: LinkingSource;
  onCancel: () => void;
}

const LinkingModeBanner = ({ linkingFrom, onCancel }: LinkingModeBannerProps): VNode => {
  const objectDef = getObjectType(linkingFrom.objectType);
  const objectLabel = objectDef?.label || linkingFrom.objectType;
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        onCancel();
      }
    };

    // Listen on the window that owns this banner (popout-safe).
    const win = rootRef.current?.ownerDocument.defaultView ?? window;
    win.addEventListener('keydown', handleKeyDown);
    return () => win.removeEventListener('keydown', handleKeyDown);
  }, [onCancel]);

  return (
    <div ref={rootRef} className="windrose-linking-banner">
      <div className="windrose-linking-banner-content">
        <Icon icon="lucide-link-2" />
        <span>Linking from <strong>{objectLabel}</strong>. Choose the object to link it to.</span>
        <button
          className="windrose-linking-banner-cancel"
          onClick={onCancel}
          ref={tooltipRef('Cancel (Esc)')}
        >
          Cancel
        </button>
      </div>
    </div>
  );
};

export { LinkingModeBanner };