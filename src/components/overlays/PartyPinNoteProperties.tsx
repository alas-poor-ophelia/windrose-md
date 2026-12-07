/**
 * PartyPinNoteProperties.tsx
 *
 * Beacon-note properties on the controls card: the "Set in the Beacon note"
 * hint shown under a locked field, and the Note properties panel that lists
 * every supported key with its valid values, the value in effect and its
 * source, plus Copy and Add to note buttons.
 *
 * Read-only toward the note: Add to note runs only on its click.
 */

import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { Notice } from 'obsidian';
import type { PartyPin } from '#types/core/map.types';

import {
  PARTY_NOTE_PROPERTIES,
  formatYamlValue
} from '../../objects/partyNoteOverrides';
import type { PartyNotePropertyDef, PartyPinOverrideResult } from '../../objects/partyNoteOverrides';
import { Icon } from '../shared/Icon';
import { tooltipRef } from '../shared/obsidianTooltip';

/** Id of a locked field's hint, so the field can point at it with aria-describedby */
function partyPinHintId(pinId: string, key: string): string {
  return `windrose-party-hint-${pinId}-${key}`;
}

interface PartyPinLockedHintProps {
  /** The locked field, named in the hint because icon and color hints sit together under the header */
  field: string;
  /** Lets the locked control name this hint in aria-describedby */
  id?: string;
  /** Open the Beacon note (flushes any pending write first) */
  onOpenNote?: () => void;
}

/** Shown under a field whose value comes from the Beacon note */
const PartyPinLockedHint = ({ field, id, onOpenNote }: PartyPinLockedHintProps): VNode => (
  <button
    id={id}
    className="windrose-party-controls-locked"
    ref={tooltipRef('Open the Beacon note')}
    aria-label={`${field} set in the Beacon note. Open the Beacon note`}
    onClick={() => onOpenNote?.()}
  >
    <Icon icon="lucide-lock" size={11} />
    <span>{field} set in the Beacon note</span>
    <Icon icon="lucide-external-link" size={11} />
  </button>
);

interface PartyPinNotePropertiesProps {
  /** The STORED pin; Copy and Add to note use its values, never the note's */
  pin: PartyPin;
  overrides: PartyPinOverrideResult | undefined;
  /** Open the Beacon note */
  onOpenNote?: () => void;
  /** Write one key into the note's frontmatter (only on click) */
  onAddNoteProperty?: (key: string, value: string | number | boolean) => Promise<void> | void;
}

/** The map's own value for a key, or undefined when the map holds none */
function mapValueFor(def: PartyNotePropertyDef, pin: PartyPin): string | number | boolean | undefined {
  const stored = def.read(pin);
  return stored == null || stored === '' ? undefined : stored;
}

function describeValue(value: string | number | boolean | undefined): string {
  if (value == null || value === '') return 'none';
  return String(value);
}

const PartyPinNoteProperties = ({ pin, overrides, onOpenNote, onAddNoteProperty }: PartyPinNotePropertiesProps): VNode => {
  const [expanded, setExpanded] = useState(false);
  const hasNote = pin.partyNote != null;
  const canAdd = overrides?.matched === true;
  const noteMissing = hasNote && overrides?.noteExists === false;
  // The note exists but its marker names another Beacon, or is absent (a copied note)
  const noteEmpty = hasNote && !noteMissing && overrides?.noteEmpty === true;
  const noteNotOurs = hasNote && !noteMissing && !noteEmpty && overrides != null && overrides.noteIndexed !== false && !overrides.matched;
  let intro = 'These properties go in the Beacon note, once the Beacon has one.';
  if (noteMissing) intro = 'The Beacon note is not at its saved path. Opening it finds a moved copy or creates the note again.';
  else if (noteEmpty) intro = 'The Beacon note is empty. Opening it fills it in again.';
  else if (noteNotOurs) intro = 'The properties in this note are ignored, because it belongs to another Beacon or is not a Beacon note.';
  else if (hasNote) intro = 'Add these properties to the Beacon note to change the Beacon. While a property is in the note, the note wins.';

  const copy = (def: PartyNotePropertyDef): void => {
    // The map's value, or the example when the map holds none (the row says which)
    const text = `${def.key}: ${formatYamlValue(mapValueFor(def, pin) ?? def.example)}`;
    void navigator.clipboard.writeText(text).then(
      () => new Notice(`Copied ${def.key}`),
      () => new Notice('Could not copy to the clipboard.')
    );
  };

  return (
    <div className="windrose-party-controls-props">
      <button
        className={`windrose-party-controls-props-toggle ${expanded ? 'expanded' : ''}`}
        aria-expanded={expanded}
        onClick={() => setExpanded(open => !open)}
      >
        <Icon icon="lucide-list" size={12} />
        <span>Note properties</span>
        <Icon icon={expanded ? 'lucide-chevron-up' : 'lucide-chevron-down'} size={12} />
      </button>

      {expanded && (
        <>
          <div className="windrose-party-controls-props-intro">
            {intro}
          </div>
          {PARTY_NOTE_PROPERTIES.map(def => {
            const field = overrides?.fields[def.key];
            const source = field?.source ?? 'map';
            const keyAbsent = source === 'map';
            const mapValue = mapValueFor(def, pin);
            const isExample = mapValue === undefined;
            // The example only helps when neither the note nor the map gives a value
            const showExample = isExample && source !== 'note';
            return (
              <div key={def.key} className={`windrose-party-controls-props-row is-${source}`}>
                <code className="windrose-party-controls-props-key">{def.key}</code>
                <div className="windrose-party-controls-props-valid">{def.validValues}</div>
                {source === 'invalid' && (
                  <div className="windrose-party-controls-props-reason">
                    {`Ignored: ${field?.reason ?? 'invalid value'}`}
                  </div>
                )}
                <div className="windrose-party-controls-props-state">
                  {`${describeValue(field?.value ?? def.read(pin))} (${source === 'note' ? 'from the note' : 'from the map'})`}
                </div>
                {showExample && (
                  <div className="windrose-party-controls-props-example">
                    {`Example: ${describeValue(def.example)}`}
                  </div>
                )}
                <div className="windrose-party-controls-props-actions">
                  <button
                    className="windrose-party-controls-props-button"
                    ref={tooltipRef(isExample ? `Copy ${def.key} with an example value` : `Copy ${def.key} with the map's value`)}
                    aria-label={isExample ? `Copy ${def.key} example` : `Copy ${def.key}`}
                    onClick={() => copy(def)}
                  >
                    Copy
                  </button>
                  {hasNote && canAdd && keyAbsent && mapValue !== undefined && (
                    <button
                      className="windrose-party-controls-props-button"
                      ref={tooltipRef(`Add ${def.key} to the Beacon note`)}
                      aria-label={`Add ${def.key} to the Beacon note`}
                      onClick={() => { void onAddNoteProperty?.(def.key, mapValue); }}
                    >
                      Add to note
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          {hasNote && onOpenNote && (
            <button
              className="windrose-party-controls-props-button windrose-party-controls-props-open"
              onClick={onOpenNote}
            >
              <Icon icon="lucide-external-link" size={12} />
              <span>Open the Beacon note</span>
            </button>
          )}
        </>
      )}
    </div>
  );
};

export { PartyPinLockedHint, PartyPinNoteProperties, partyPinHintId };
