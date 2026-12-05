// FooterHelp.tsx - Optional map footer: map id, selected colour name, the
// active tool's hint, generic navigation help and active-layer counts.

import type { VNode } from 'preact';
import type { MapData } from '#types/index';
import type { ToolId } from '#types/tools/tool.types';
import { getColorByHex, isDefaultColor } from '../../drawing/colorOperations';
import { allAuthoredCells, getActiveLayer } from '../../persistence/layerAccessor';

interface FooterHelpProps {
  mapId: string;
  mapData: MapData;
  selectedColor: string;
  currentTool: ToolId;
  selectedObjectType: string | null;
}

function colorDisplayName(selectedColor: string): string {
  if (isDefaultColor(selectedColor)) return 'Default';
  const colorDef = getColorByHex(selectedColor);
  return colorDef ? colorDef.label : selectedColor;
}

function toolHint(currentTool: ToolId, selectedObjectType: string | null): string {
  switch (currentTool) {
    case 'select': return 'Click text or an object to select it. Drag to move it. Press R to rotate it or Delete to remove it.';
    case 'draw': return 'Click or drag to paint cells.';
    case 'erase': return 'Click or drag to erase. Text goes first, then objects, tiles, walls, and cells.';
    case 'rectangle': return 'Click two corners to fill a rectangle.';
    case 'circle': return 'Click the center, then the edge, to fill a circle.';
    case 'clearArea': return 'Click two corners to clear everything in the rectangle.';
    case 'addObject': return selectedObjectType != null && selectedObjectType !== '' ? 'Click to place the object.' : 'Choose an object in the objects panel.';
    case 'addNote': return 'Click to place a note pin.';
    case 'addText': return 'Click to add a text label.';
    default: return '';
  }
}

const FooterHelp = ({ mapId, mapData, selectedColor, currentTool, selectedObjectType }: FooterHelpProps): VNode => {
  const layer = getActiveLayer(mapData);
  return (
    <div className="windrose-footer">
      Map ID: {mapId}. Color: {colorDisplayName(selectedColor)}. {toolHint(currentTool, selectedObjectType)} Pan with a middle-button drag, a two-finger drag, or a trackpad scroll. Zoom with the wheel or a pinch. Click the compass to rotate. Painted cells: {allAuthoredCells(layer).length}. Objects: {layer.objects.length}. Text labels: {layer.textLabels.length}.
    </div>
  );
};

export { FooterHelp };
