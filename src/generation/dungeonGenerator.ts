/**
 * dungeonGenerator.ts
 * 
 * Pure procedural dungeon generation module for Windrose MapDesigner.
 * Implements a four-phase pipeline:
 *   1. Room Generation - scatter rooms with collision detection (monte carlo problem)
 *   2. Connection Graph - determine which rooms connect (via MST algorithm)
 *   3. Corridor Carving - create paths between connected rooms (a nightmare)
 *   4. Cell Generation - convert to Windrose cell format
 * 
 */
import { mintId } from '../core/ids';

// =============================================================================
// TYPES
// =============================================================================

export interface CellCoord {
  x: number;
  y: number;
}

interface RoomRect extends CellCoord {
  width: number;
  height: number;
}

export interface DungeonRoom extends RoomRect {
  id: number;
  shape: string;
  /** Composite rooms: which letter shape was generated */
  compositeType?: string;
  /** Circle rooms only */
  radius?: number;
  /** Composite (L/T) rooms only */
  parts?: RoomRect[];
}

interface DungeonCell extends CellCoord {
  color: string;
  segments?: Record<string, boolean>;
  opacity?: number;
}

interface WallEdge {
  x: number;
  y: number;
  side: string;
  color: string;
}

interface DungeonObject {
  id: string;
  type: string;
  position: CellCoord;
  alignment?: string | null;
  scale?: number;
  rotation?: number;
}

/** Corridor cell: plain position, or a diagonal segment cell carrying color and segments. */
interface CorridorCell extends CellCoord {
  color?: string;
  segments?: Record<string, boolean>;
}

interface DiagonalPath {
  cells: CorridorCell[];
  orderedPath: CellCoord[];
  width: number;
  hasDiagonals: boolean;
}

interface CorridorConnection {
  cells: CorridorCell[];
  orderedPath: CellCoord[];
  width: number;
  hasDiagonals?: boolean;
  roomA: DungeonRoom;
  roomB: DungeonRoom;
}

interface CorridorResult {
  cells: CorridorCell[];
  byConnection: CorridorConnection[];
}

export interface DungeonResult {
  cells: DungeonCell[];
  objects: DungeonObject[];
  edges: WallEdge[];
  metadata: {
    rooms: DungeonRoom[];
    connections: Array<[number, number]>;
    gridWidth: number;
    gridHeight: number;
    roomCount: number;
    doorCount: number;
    secretDoorCount: number;
    hasWideCorridors: boolean;
    hasDiagonalCorridors: boolean;
    entryRoomId?: number;
    exitRoomId?: number;
    waterRoomIds: number[];
    corridorResult: CorridorResult;
    doorPositions: CellCoord[];
    style: string;
  };
}

interface RoomSizeRange {
  minWidth: number;
  maxWidth: number;
  minHeight: number;
  maxHeight: number;
}

interface DungeonPreset {
  gridWidth: number;
  gridHeight: number;
  roomCount: { min: number; max: number };
  roomSize: RoomSizeRange;
  padding: number;
  corridorWidth: number;
  corridorStyle: string;
  circleChance: number;
  complexRoomChance: number;
  loopChance: number;
  doorChance: number;
  secretDoorChance: number;
  wideCorridorChance: number;
  diagonalCorridorChance: number;
}

interface CarvedPath {
  cells: CorridorCell[];
  orderedPath: CellCoord[];
  width: number;
}

type OffsetPathResult = CarvedPath;

/** Composite room before generateRooms assigns its id. */
type UnnumberedRoom = Omit<DungeonRoom, 'id'>;

interface StraightRun {
  startIdx: number;
  endIdx: number;
  direction: string;
}

interface DoorCandidate extends CellCoord {
  type: string;
  alignment: string;
  roomId: number;
  scale: number;
  isSecret: boolean;
}

/** Preset merged with a style overlay and caller overrides. */
type DungeonConfig = DungeonPreset & {
  roomSizeBias?: number;
  waterChance?: number;
  style?: string;
  floorColor?: string;
  wallColor?: string;
  waterColor?: string;
  waterOpacity?: number;
};

// =============================================================================
// PRESETS
// =============================================================================

const DUNGEON_PRESETS: Record<string, DungeonPreset> = {
  small: {
    // "Tight Lair" - cramped goblin den, linear flow, get in and get out
    gridWidth: 20,
    gridHeight: 20,
    roomCount: { min: 3, max: 5 },
    roomSize: { minWidth: 3, maxWidth: 5, minHeight: 3, maxHeight: 5 },
    padding: 1,
    corridorWidth: 1,
    corridorStyle: 'straight',
    circleChance: 0.15,
    complexRoomChance: 0.1,
    loopChance: 0,
    doorChance: 0.7,
    secretDoorChance: 0.05,
    wideCorridorChance: 0,
    diagonalCorridorChance: 0
  },
  medium: {
    // "Complex" - classic dungeon, multiple paths, exploration, some grand halls
    gridWidth: 40,
    gridHeight: 40,
    roomCount: { min: 8, max: 12 },
    roomSize: { minWidth: 4, maxWidth: 8, minHeight: 4, maxHeight: 8 },
    padding: 2,
    corridorWidth: 1,
    corridorStyle: 'straight',
    circleChance: 0.3,
    complexRoomChance: 0.15,
    loopChance: 0.15,
    doorChance: 0.7,
    secretDoorChance: 0.05,
    wideCorridorChance: 0.25,
    diagonalCorridorChance: 0.5
  },
  large: {
    // "Grand" - fortress/temple scale, grand corridors, many chambers, sprawling
    gridWidth: 60,
    gridHeight: 60,
    roomCount: { min: 10, max: 15 },
    roomSize: { minWidth: 4, maxWidth: 10, minHeight: 4, maxHeight: 10 },
    padding: 3,
    corridorWidth: 1,
    corridorStyle: 'straight',
    circleChance: 0.3,
    complexRoomChance: 0.15,
    loopChance: 0.08,
    doorChance: 0.7,
    secretDoorChance: 0.05,
    wideCorridorChance: 0.5,
    diagonalCorridorChance: 0.5
  }
};

// =============================================================================
// DUNGEON STYLES
// Styles are overlay configurations applied on top of size presets.
// They define the "flavor" of the dungeon independent of its size.
// =============================================================================

const DUNGEON_STYLES: Record<string, { name: string; description: string; overrides: Partial<DungeonConfig> }> = {
  classic: {
    // Default balanced dungeon - no overrides needed
    name: 'Classic',
    description: 'A mix of rectangular and round rooms, with doors on most entrances',
    overrides: {
      waterChance: 0.15,
      diagonalCorridorChance: 0.5
    }
  },
  cavern: {
    name: 'Cavern',
    description: 'Round caves joined by winding passages, with no doors and more water',
    overrides: {
      circleChance: 0.6,
      complexRoomChance: 0.05,
      corridorStyle: 'organic',
      doorChance: 0,
      secretDoorChance: 0,
      loopChance: 0.2,
      roomSizeBias: 0.3,
      waterChance: 0.35,
      diagonalCorridorChance: 0.7  // More organic paths
    }
  },
  fortress: {
    name: 'Fortress',
    description: 'Rectangular rooms, wide corridors, and a door on almost every entrance',
    overrides: {
      circleChance: 0,
      complexRoomChance: 0.25,
      corridorStyle: 'straight',
      doorChance: 0.95,
      secretDoorChance: 0.02,
      wideCorridorChance: 0.7,
      roomSizeBias: -0.2,
      waterChance: 0.05,
      diagonalCorridorChance: 0.2  // Military = more ordered
    }
  },
  crypt: {
    name: 'Crypt',
    description: 'Small rooms, narrow corridors, and more secret doors',
    overrides: {
      circleChance: 0.1,
      complexRoomChance: 0.1,
      corridorStyle: 'straight',
      doorChance: 0.5,
      secretDoorChance: 0.2,
      loopChance: 0.02,
      wideCorridorChance: 0,
      roomSizeBias: -0.4,
      waterChance: 0.20,
      diagonalCorridorChance: 0.3
    }
  }
};

const DEFAULT_FLOOR_COLOR = '#c4a57b';
const DEFAULT_WATER_COLOR = '#4a90d9';
const DEFAULT_WATER_OPACITY = 0.6;
const DEFAULT_WALL_COLOR = '#333333';

// =============================================================================
// UTILITY FUNCTIONS
// =============================================================================

function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/**
 * Generate a random integer with bias toward min or max.
 * @param {number} min - Minimum value
 * @param {number} max - Maximum value  
 * @param {number} bias - Bias from -1 (favor min/compact) to 1 (favor max/spacious), 0 = uniform
 */
function biasedRandomInt(min: number, max: number, bias = 0): number {
  if (bias === 0) return randomInt(min, max);
  
  // Use power curve to skew distribution
  // bias > 0: skew toward max (spacious)
  // bias < 0: skew toward min (compact)
  const t = Math.random();
  const exponent = bias > 0 ? 1 / (1 + bias * 2) : 1 + Math.abs(bias) * 2;
  const skewed = Math.pow(t, exponent);
  
  return Math.floor(min + skewed * (max - min + 1));
}

function rectanglesOverlap(a: RoomRect, b: RoomRect, padding = 0): boolean {
  return !(
    a.x + a.width + padding <= b.x ||
    b.x + b.width + padding <= a.x ||
    a.y + a.height + padding <= b.y ||
    b.y + b.height + padding <= a.y
  );
}

function getRoomCenter(room: DungeonRoom): CellCoord {
  if (room.shape === 'circle') {
    return {
      x: Math.floor(room.x + (room.radius ?? 0)),
      y: Math.floor(room.y + (room.radius ?? 0))
    };
  }
  return {
    x: Math.floor(room.x + room.width / 2),
    y: Math.floor(room.y + room.height / 2)
  };
}

function cellKey(x: number, y: number): string {
  return `${x},${y}`;
}

function isCellInRoom(x: number, y: number, room: DungeonRoom): boolean {
  if (x < room.x || x >= room.x + room.width ||
      y < room.y || y >= room.y + room.height) {
    return false;
  }
  
  if (room.shape === 'circle') {
    const centerX = room.x + (room.radius ?? 0);
    const centerY = room.y + (room.radius ?? 0);
    const dx = x + 0.5 - centerX;
    const dy = y + 0.5 - centerY;
    return dx * dx + dy * dy <= (room.radius ?? 0) * (room.radius ?? 0);
  }
  
  if (room.shape === 'composite') {
    // Check if cell is in any of the room's parts
    return (room.parts ?? []).some(part => 
      x >= part.x && x < part.x + part.width &&
      y >= part.y && y < part.y + part.height
    );
  }
  
  return true;
}

/**
 * Check if cell is in room's RECTANGULAR bounds only.
 * Used for door detection to avoid circular room corner issues.
 */
function isCellInRoomRect(x: number, y: number, room: RoomRect): boolean {
  return x >= room.x && x < room.x + room.width &&
         y >= room.y && y < room.y + room.height;
}

function generateObjectId(): string {
  return mintId('obj');
}

// =============================================================================
// COMPOSITE ROOM GENERATION (L and T shapes)
// =============================================================================

/**
 * Generate an L-shaped room from two overlapping rectangles.
 * The L can be in any of 4 orientations.
 * @param {number} x - Base x position
 * @param {number} y - Base y position  
 * @param {Object} roomSize - {minWidth, maxWidth, minHeight, maxHeight}
 * @param {number} bias - Room size bias (-1 to 1)
 * @returns {Object} Room with shape='composite' and parts array
 */
function generateLShapedRoom(x: number, y: number, roomSize: RoomSizeRange, bias = 0): UnnumberedRoom {
  // Generate two rectangles that will form the L
  // First rectangle is the "stem", second is the "foot"
  const stemWidth = biasedRandomInt(roomSize.minWidth, roomSize.maxWidth, bias);
  const stemHeight = biasedRandomInt(Math.max(roomSize.minHeight, 4), roomSize.maxHeight + 2, bias);
  
  const footWidth = biasedRandomInt(roomSize.minWidth, roomSize.maxWidth + 2, bias);
  const footHeight = biasedRandomInt(Math.max(2, Math.floor(roomSize.minHeight / 2)), Math.floor(roomSize.maxHeight / 2) + 1, bias);
  
  // Choose orientation (which corner the L bends toward)
  const orientation = randomInt(0, 3);
  
  let parts;
  switch (orientation) {
    case 0: // └ shape - foot extends right from bottom of stem
      parts = [
        { x: x, y: y, width: stemWidth, height: stemHeight },
        { x: x + stemWidth - Math.min(2, stemWidth - 1), y: y + stemHeight - footHeight, width: footWidth, height: footHeight }
      ];
      break;
    case 1: // ┘ shape - foot extends left from bottom of stem
      parts = [
        { x: x + footWidth - Math.min(2, footWidth - 1), y: y, width: stemWidth, height: stemHeight },
        { x: x, y: y + stemHeight - footHeight, width: footWidth, height: footHeight }
      ];
      break;
    case 2: // ┐ shape - foot extends left from top of stem  
      parts = [
        { x: x + footWidth - Math.min(2, footWidth - 1), y: y + footHeight - Math.min(2, footHeight - 1), width: stemWidth, height: stemHeight },
        { x: x, y: y, width: footWidth, height: footHeight }
      ];
      break;
    case 3: // ┌ shape - foot extends right from top of stem
    default:
      parts = [
        { x: x, y: y + footHeight - Math.min(2, footHeight - 1), width: stemWidth, height: stemHeight },
        { x: x + stemWidth - Math.min(2, stemWidth - 1), y: y, width: footWidth, height: footHeight }
      ];
      break;
  }
  
  // Calculate bounding box
  const minX = Math.min(...parts.map(p => p.x));
  const minY = Math.min(...parts.map(p => p.y));
  const maxX = Math.max(...parts.map(p => p.x + p.width));
  const maxY = Math.max(...parts.map(p => p.y + p.height));
  
  // Normalize parts to be relative to bounding box origin
  const normalizedParts = parts.map(p => ({
    x: p.x - minX + x,
    y: p.y - minY + y,
    width: p.width,
    height: p.height
  }));
  
  return {
    x: x,
    y: y,
    width: maxX - minX,
    height: maxY - minY,
    shape: 'composite',
    compositeType: 'L',
    parts: normalizedParts
  };
}

/**
 * Generate a T-shaped room from two overlapping rectangles.
 * The T can be in any of 4 orientations.
 * @param {number} x - Base x position
 * @param {number} y - Base y position
 * @param {Object} roomSize - {minWidth, maxWidth, minHeight, maxHeight}
 * @param {number} bias - Room size bias (-1 to 1)
 * @returns {Object} Room with shape='composite' and parts array
 */
function generateTShapedRoom(x: number, y: number, roomSize: RoomSizeRange, bias = 0): UnnumberedRoom {
  // T-shape needs a minimum size to look good
  const stemWidth = biasedRandomInt(Math.max(2, roomSize.minWidth - 1), Math.max(3, roomSize.maxWidth - 2), bias);
  const stemHeight = biasedRandomInt(Math.max(roomSize.minHeight, 4), roomSize.maxHeight + 2, bias);
  
  const capWidth = biasedRandomInt(roomSize.minWidth + 2, roomSize.maxWidth + 4, bias);
  const capHeight = biasedRandomInt(2, Math.floor(roomSize.maxHeight / 2) + 1, bias);
  
  // Choose orientation
  const orientation = randomInt(0, 3);
  
  let parts;
  const stemOffset = Math.floor((capWidth - stemWidth) / 2);
  
  switch (orientation) {
    case 0: // ┴ shape - cap on bottom
      parts = [
        { x: x + stemOffset, y: y, width: stemWidth, height: stemHeight },
        { x: x, y: y + stemHeight - Math.min(2, capHeight), width: capWidth, height: capHeight }
      ];
      break;
    case 1: // ┬ shape - cap on top
      parts = [
        { x: x + stemOffset, y: y + capHeight - Math.min(2, capHeight), width: stemWidth, height: stemHeight },
        { x: x, y: y, width: capWidth, height: capHeight }
      ];
      break;
    case 2: // ┤ shape - cap on left (rotated T)
      parts = [
        { x: x + capHeight - Math.min(2, capHeight), y: y + stemOffset, width: stemHeight, height: stemWidth },
        { x: x, y: y, width: capHeight, height: capWidth }
      ];
      break;
    case 3: // ├ shape - cap on right (rotated T)
    default:
      parts = [
        { x: x, y: y + stemOffset, width: stemHeight, height: stemWidth },
        { x: x + stemHeight - Math.min(2, capHeight), y: y, width: capHeight, height: capWidth }
      ];
      break;
  }
  
  // Calculate bounding box
  const minX = Math.min(...parts.map(p => p.x));
  const minY = Math.min(...parts.map(p => p.y));
  const maxX = Math.max(...parts.map(p => p.x + p.width));
  const maxY = Math.max(...parts.map(p => p.y + p.height));
  
  // Normalize parts to bounding box origin
  const normalizedParts = parts.map(p => ({
    x: p.x - minX + x,
    y: p.y - minY + y,
    width: p.width,
    height: p.height
  }));
  
  return {
    x: x,
    y: y,
    width: maxX - minX,
    height: maxY - minY,
    shape: 'composite',
    compositeType: 'T',
    parts: normalizedParts
  };
}

/**
 * Generate a composite (L or T shaped) room.
 * 70% chance of L-shape, 30% chance of T-shape.
 * @param {number} x - Base x position
 * @param {number} y - Base y position
 * @param {Object} roomSize - {minWidth, maxWidth, minHeight, maxHeight}
 * @param {number} bias - Room size bias
 * @returns {Object} Composite room
 */
function generateCompositeRoom(x: number, y: number, roomSize: RoomSizeRange, bias = 0): UnnumberedRoom {
  if (Math.random() < 0.7) {
    return generateLShapedRoom(x, y, roomSize, bias);
  } else {
    return generateTShapedRoom(x, y, roomSize, bias);
  }
}

// =============================================================================
// PHASE 1: ROOM GENERATION
// =============================================================================

function generateRooms(config: DungeonConfig): DungeonRoom[] {
  const {
    gridWidth,
    gridHeight,
    roomCount,
    roomSize,
    padding,
    circleChance = 0,
    complexRoomChance = 0,
    roomSizeBias = 0
  } = config;
  
  const targetCount = randomInt(roomCount.min, roomCount.max);
  const rooms: DungeonRoom[] = [];
  const maxAttempts = targetCount * 50;
  let attempts = 0;
  
  while (rooms.length < targetCount && attempts < maxAttempts) {
    attempts++;
    
    // Determine room type: circle, composite (L/T), or rectangle
    const roll = Math.random();
    const isCircle = roll < circleChance;
    const isComposite = !isCircle && roll < circleChance + complexRoomChance;
    
    let newRoom;
    
    if (isCircle) {
      const minRadius = Math.floor(Math.min(roomSize.minWidth, roomSize.minHeight) / 2);
      const maxRadius = Math.floor(Math.max(roomSize.maxWidth, roomSize.maxHeight) / 2);
      const radius = biasedRandomInt(Math.max(2, minRadius), Math.max(3, maxRadius), roomSizeBias);
      const diameter = radius * 2;
      
      const margin = padding + 1;
      const maxX = gridWidth - diameter - margin;
      const maxY = gridHeight - diameter - margin;
      
      if (maxX < margin || maxY < margin) continue;
      
      const x = randomInt(margin, maxX);
      const y = randomInt(margin, maxY);
      
      newRoom = {
        id: rooms.length,
        x, y,
        width: diameter,
        height: diameter,
        shape: 'circle',
        radius
      };
    } else if (isComposite) {
      // Generate composite room, then check if it fits
      const margin = padding + 1;
      
      // Estimate max bounds for composite (they can be larger than normal rooms)
      const estimatedMaxSize = roomSize.maxWidth + roomSize.maxHeight;
      const maxX = gridWidth - estimatedMaxSize - margin;
      const maxY = gridHeight - estimatedMaxSize - margin;
      
      if (maxX < margin || maxY < margin) continue;
      
      const x = randomInt(margin, maxX);
      const y = randomInt(margin, maxY);
      
      newRoom = generateCompositeRoom(x, y, roomSize, roomSizeBias) as DungeonRoom;
      newRoom.id = rooms.length;
      
      // Verify the room fits within grid bounds
      if (newRoom.x + newRoom.width > gridWidth - margin ||
          newRoom.y + newRoom.height > gridHeight - margin) {
        continue;
      }
    } else {
      const width = biasedRandomInt(roomSize.minWidth, roomSize.maxWidth, roomSizeBias);
      const height = biasedRandomInt(roomSize.minHeight, roomSize.maxHeight, roomSizeBias);
      
      const margin = padding + 1;
      const maxX = gridWidth - width - margin;
      const maxY = gridHeight - height - margin;
      
      if (maxX < margin || maxY < margin) continue;
      
      const x = randomInt(margin, maxX);
      const y = randomInt(margin, maxY);
      
      newRoom = {
        id: rooms.length,
        x, y,
        width,
        height,
        shape: 'rectangle'
      };
    }
    
    const hasOverlap = rooms.some(existing => 
      rectanglesOverlap(newRoom, existing, padding)
    );
    
    if (!hasOverlap) {
      rooms.push(newRoom);
    }
  }
  
  return rooms;
}

// =============================================================================
// PHASE 2: CONNECTION GRAPH (MST)
// =============================================================================

function getRoomDistance(roomA: DungeonRoom, roomB: DungeonRoom): number {
  const centerA = getRoomCenter(roomA);
  const centerB = getRoomCenter(roomB);
  const dx = centerB.x - centerA.x;
  const dy = centerB.y - centerA.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function buildConnectionGraph(rooms: DungeonRoom[], loopChance = 0): Array<[DungeonRoom, DungeonRoom]> {
  if (rooms.length < 2) return [];
  
  const connections: Array<[DungeonRoom, DungeonRoom]> = [];
  const connectedIndices = new Set([0]);
  const unconnectedIndices = new Set(rooms.map((_, i) => i).filter(i => i !== 0));
  
  const allEdges = [];
  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      allEdges.push({
        i, j,
        distance: getRoomDistance(rooms[i], rooms[j])
      });
    }
  }
  
  allEdges.sort((a, b) => a.distance - b.distance);
  
  const mstEdges = new Set();
  
  while (unconnectedIndices.size > 0) {
    let bestEdge = null;
    let bestDistance = Infinity;
    
    for (const edge of allEdges) {
      const iConnected = connectedIndices.has(edge.i);
      const jConnected = connectedIndices.has(edge.j);
      
      if (iConnected === jConnected) continue;
      
      if (edge.distance < bestDistance) {
        bestDistance = edge.distance;
        bestEdge = edge;
      }
    }
    
    if (bestEdge) {
      connections.push([rooms[bestEdge.i], rooms[bestEdge.j]]);
      mstEdges.add(bestEdge);
      
      const newConnected = connectedIndices.has(bestEdge.i) ? bestEdge.j : bestEdge.i;
      connectedIndices.add(newConnected);
      unconnectedIndices.delete(newConnected);
    } else {
      break;
    }
  }
  
  if (loopChance > 0) {
    for (const edge of allEdges) {
      if (mstEdges.has(edge)) continue;
      if (Math.random() < loopChance) {
        connections.push([rooms[edge.i], rooms[edge.j]]);
      }
    }
  }
  
  return connections;
}

// =============================================================================
// PHASE 3: CORRIDOR CARVING
// =============================================================================

/**
 * Check if a cell is adjacent to a room (but not inside it).
 * Used to detect if a corridor runs along a room's wall.
 */
function isCellAdjacentToRoom(x: number, y: number, room: DungeonRoom): boolean {
  if (isCellInRoomRect(x, y, room)) return false;
  
  return isCellInRoomRect(x - 1, y, room) ||
         isCellInRoomRect(x + 1, y, room) ||
         isCellInRoomRect(x, y - 1, room) ||
         isCellInRoomRect(x, y + 1, room);
}

/**
 * Try to find an offset path that avoids adjacency issues.
 * Creates a 3-segment "Z-shape" path by offsetting the elbow point.
 */
function tryOffsetPath(centerA: CellCoord, centerB: CellCoord, width: number, startOffset: number, endOffset: number, allRooms: DungeonRoom[], roomA: DungeonRoom, roomB: DungeonRoom): OffsetPathResult | null {
  const dx = centerB.x - centerA.x;
  const dy = centerB.y - centerA.y;
  const xDir = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const yDir = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  
  // Try various elbow offsets
  const offsets = [2, -2, 3, -3, 4, -4];
  
  for (const offset of offsets) {
    // Try horizontal-first with offset elbow
    const elbowX = centerB.x + offset;
    const elbowY = centerA.y;
    
    if (isOffsetPathClear(centerA, centerB, elbowX, elbowY, width, startOffset, endOffset, allRooms, roomA, roomB, xDir, yDir)) {
      return carveOffsetPath(centerA, centerB, elbowX, elbowY, width, startOffset, endOffset, xDir, yDir, true);
    }
    
    // Try vertical-first with offset elbow
    const elbowX2 = centerA.x;
    const elbowY2 = centerB.y + offset;
    
    if (isOffsetPathClear(centerA, centerB, elbowX2, elbowY2, width, startOffset, endOffset, allRooms, roomA, roomB, xDir, yDir)) {
      return carveOffsetPath(centerA, centerB, elbowX2, elbowY2, width, startOffset, endOffset, xDir, yDir, false);
    }
  }
  
  return null; // No clear offset found
}

/**
 * Check if an offset path would be clear of adjacency issues.
 */
function isOffsetPathClear(centerA: CellCoord, centerB: CellCoord, elbowX: number, elbowY: number, width: number, startOffset: number, endOffset: number, allRooms: DungeonRoom[], roomA: DungeonRoom, roomB: DungeonRoom, _xDir: number, _yDir: number): boolean {
  const corridorCells = [];
  
  // Segment 1: centerA to elbow
  const seg1Horizontal = (elbowY === centerA.y);
  if (seg1Horizontal) {
    const dir = elbowX > centerA.x ? 1 : -1;
    for (let x = centerA.x; x !== elbowX + dir; x += dir) {
      for (let w = startOffset; w <= endOffset; w++) {
        corridorCells.push({ x, y: centerA.y + w });
      }
    }
  } else {
    const dir = elbowY > centerA.y ? 1 : -1;
    for (let y = centerA.y; y !== elbowY + dir; y += dir) {
      for (let w = startOffset; w <= endOffset; w++) {
        corridorCells.push({ x: centerA.x + w, y });
      }
    }
  }
  
  // Segment 2: elbow to centerB
  if (seg1Horizontal) {
    // Second segment is vertical
    const dir = centerB.y > elbowY ? 1 : -1;
    for (let y = elbowY; y !== centerB.y + dir; y += dir) {
      for (let w = startOffset; w <= endOffset; w++) {
        corridorCells.push({ x: elbowX + w, y });
      }
    }
  } else {
    // Second segment is horizontal
    const dir = centerB.x > elbowX ? 1 : -1;
    for (let x = elbowX; x !== centerB.x + dir; x += dir) {
      for (let w = startOffset; w <= endOffset; w++) {
        corridorCells.push({ x, y: elbowY + w });
      }
    }
  }
  
  // Check if path runs alongside source or dest room
  if (runsAlongsideRoom(corridorCells, roomA)) return false;
  if (runsAlongsideRoom(corridorCells, roomB)) return false;
  
  // Check adjacency to other rooms
  for (const room of allRooms) {
    if (room.id === roomA?.id || room.id === roomB?.id) continue;
    
    let adjacentCount = 0;
    for (const cell of corridorCells) {
      if (isCellInRoomRect(cell.x, cell.y, roomA)) continue;
      if (isCellInRoomRect(cell.x, cell.y, roomB)) continue;
      
      if (isCellAdjacentToRoom(cell.x, cell.y, room)) {
        adjacentCount++;
        if (adjacentCount > 1) return false;
      }
    }
  }
  
  return true;
}

/**
 * Carve a path with a specified elbow point.
 */
function carveOffsetPath(centerA: CellCoord, centerB: CellCoord, elbowX: number, elbowY: number, width: number, startOffset: number, endOffset: number, xDir: number, yDir: number, horizontalFirst: boolean): OffsetPathResult {
  const cells = [];
  const orderedPath = [];
  
  if (horizontalFirst) {
    // Horizontal to elbow
    const hDir = elbowX > centerA.x ? 1 : elbowX < centerA.x ? -1 : 0;
    if (hDir !== 0) {
      for (let x = centerA.x; x !== elbowX + hDir; x += hDir) {
        orderedPath.push({ x, y: centerA.y });
        for (let w = startOffset; w <= endOffset; w++) {
          cells.push({ x, y: centerA.y + w });
        }
      }
    }
    
    // Vertical from elbow to centerB.y
    const vDir = centerB.y > elbowY ? 1 : centerB.y < elbowY ? -1 : 0;
    if (vDir !== 0) {
      for (let y = elbowY; y !== centerB.y + vDir; y += vDir) {
        orderedPath.push({ x: elbowX, y });
        for (let w = startOffset; w <= endOffset; w++) {
          cells.push({ x: elbowX + w, y });
        }
      }
    }
    
    // Horizontal from elbowX to centerB.x (if needed)
    const hDir2 = centerB.x > elbowX ? 1 : centerB.x < elbowX ? -1 : 0;
    if (hDir2 !== 0 && elbowX !== centerB.x) {
      for (let x = elbowX + hDir2; x !== centerB.x + hDir2; x += hDir2) {
        orderedPath.push({ x, y: centerB.y });
        for (let w = startOffset; w <= endOffset; w++) {
          cells.push({ x, y: centerB.y + w });
        }
      }
    }
  } else {
    // Vertical to elbow
    const vDir = elbowY > centerA.y ? 1 : elbowY < centerA.y ? -1 : 0;
    if (vDir !== 0) {
      for (let y = centerA.y; y !== elbowY + vDir; y += vDir) {
        orderedPath.push({ x: centerA.x, y });
        for (let w = startOffset; w <= endOffset; w++) {
          cells.push({ x: centerA.x + w, y });
        }
      }
    }
    
    // Horizontal from elbow to centerB.x
    const hDir = centerB.x > elbowX ? 1 : centerB.x < elbowX ? -1 : 0;
    if (hDir !== 0) {
      for (let x = elbowX; x !== centerB.x + hDir; x += hDir) {
        orderedPath.push({ x, y: elbowY });
        for (let w = startOffset; w <= endOffset; w++) {
          cells.push({ x, y: elbowY + w });
        }
      }
    }
    
    // Vertical from elbowY to centerB.y (if needed)
    const vDir2 = centerB.y > elbowY ? 1 : centerB.y < elbowY ? -1 : 0;
    if (vDir2 !== 0 && elbowY !== centerB.y) {
      for (let y = elbowY + vDir2; y !== centerB.y + vDir2; y += vDir2) {
        orderedPath.push({ x: centerB.x, y });
        for (let w = startOffset; w <= endOffset; w++) {
          cells.push({ x: centerB.x + w, y });
        }
      }
    }
  }
  
  return { cells, orderedPath, width };
}

function carveCorridorBetween(roomA: DungeonRoom, roomB: DungeonRoom, width = 1, allRooms: DungeonRoom[] = []): CarvedPath {
  const centerA = getRoomCenter(roomA);
  const centerB = getRoomCenter(roomB);
  
  const cells = [];
  const orderedPath = [];
  
  // Calculate width offsets for corridor spreading
  const startOffset = -Math.floor((width - 1) / 2);
  const endOffset = Math.floor(width / 2);
  
  // Determine direction
  const dx = centerB.x - centerA.x;
  const dy = centerB.y - centerA.y;
  const xDir = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const yDir = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  
  // Check both L-orientations for adjacency issues
  const horizontalFirstBad = wouldRunAdjacentToRoom(
    centerA, centerB, true, allRooms, roomA, roomB, width
  );
  const verticalFirstBad = wouldRunAdjacentToRoom(
    centerA, centerB, false, allRooms, roomA, roomB, width
  );
  
  // If BOTH orientations are bad, try using a 3-segment path with offset elbow
  if (horizontalFirstBad && verticalFirstBad) {
    const offsetResult = tryOffsetPath(centerA, centerB, width, startOffset, endOffset, allRooms, roomA, roomB);
    if (offsetResult) {
      return offsetResult;
    }
  }
  
  // Prefer horizontal-first randomly, but avoid adjacency issues
  let horizontalFirst;
  if (horizontalFirstBad && !verticalFirstBad) {
    horizontalFirst = false;
  } else if (verticalFirstBad && !horizontalFirstBad) {
    horizontalFirst = true;
  } else {
    horizontalFirst = Math.random() < 0.5;
  }
  
  if (horizontalFirst) {
    // Horizontal from A's center.x toward B's center.x, then vertical to B's center
    for (let x = centerA.x; x !== centerB.x + xDir; x += xDir || 1) {
      if (xDir === 0) break;
      orderedPath.push({ x, y: centerA.y });
      for (let w = startOffset; w <= endOffset; w++) {
        cells.push({ x, y: centerA.y + w });
      }
    }
    
    // Vertical segment at B's x
    const yStart = xDir === 0 ? centerA.y : centerA.y + yDir;
    for (let y = yStart; y !== centerB.y + yDir; y += yDir || 1) {
      if (yDir === 0) break;
      orderedPath.push({ x: centerB.x, y });
      for (let w = startOffset; w <= endOffset; w++) {
        cells.push({ x: centerB.x + w, y });
      }
    }
  } else {
    // Vertical from A's center.y toward B's center.y, then horizontal to B's center
    for (let y = centerA.y; y !== centerB.y + yDir; y += yDir || 1) {
      if (yDir === 0) break;
      orderedPath.push({ x: centerA.x, y });
      for (let w = startOffset; w <= endOffset; w++) {
        cells.push({ x: centerA.x + w, y });
      }
    }
    
    // Horizontal segment at B's y
    const xStart = yDir === 0 ? centerA.x : centerA.x + xDir;
    for (let x = xStart; x !== centerB.x + xDir; x += xDir || 1) {
      if (xDir === 0) break;
      orderedPath.push({ x, y: centerB.y });
      for (let w = startOffset; w <= endOffset; w++) {
        cells.push({ x, y: centerB.y + w });
      }
    }
  }
  
  // Ensure we include both endpoints
  if (orderedPath.length === 0 || 
      (orderedPath[orderedPath.length - 1].x !== centerB.x || 
       orderedPath[orderedPath.length - 1].y !== centerB.y)) {
    orderedPath.push({ x: centerB.x, y: centerB.y });
    for (let w = startOffset; w <= endOffset; w++) {
      cells.push({ x: centerB.x + w, y: centerB.y });
      cells.push({ x: centerB.x, y: centerB.y + w });
    }
  }
  
  return { cells, orderedPath, width };
}

/**
 * Check if corridor cells run alongside a room (adjacent but outside) for more than 1 cell.
 * This catches cases like a corridor running along a room's wall before entering it.
 */
function runsAlongsideRoom(corridorCells: CellCoord[], room: DungeonRoom): boolean {
  let adjacentOutsideCount = 0;
  
  for (const cell of corridorCells) {
    // Skip cells that are INSIDE the room (those are fine - it's the entry)
    if (isCellInRoomRect(cell.x, cell.y, room)) continue;
    
    // Check if this cell is adjacent to the room
    if (isCellAdjacentToRoom(cell.x, cell.y, room)) {
      adjacentOutsideCount++;
      if (adjacentOutsideCount > 1) {
        return true;
      }
    }
  }
  
  return false;
}

function wouldRunAdjacentToRoom(centerA: CellCoord, centerB: CellCoord, horizontalFirst: boolean, allRooms: DungeonRoom[], roomA: DungeonRoom, roomB: DungeonRoom, width = 1): boolean {
  const dx = centerB.x - centerA.x;
  const dy = centerB.y - centerA.y;
  const xDir = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const yDir = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  
  // Width offsets (must match carveCorridorBetween)
  const startOffset = -Math.floor((width - 1) / 2);
  const endOffset = Math.floor(width / 2);
  
  // Collect ALL corridor cells 
  const corridorCells = [];
  
  if (horizontalFirst) {
    // First segment: horizontal at centerA.y
    if (xDir !== 0) {
      for (let x = centerA.x; x !== centerB.x + xDir; x += xDir) {
        for (let w = startOffset; w <= endOffset; w++) {
          corridorCells.push({ x, y: centerA.y + w });
        }
      }
    }
    // Second segment: vertical at centerB.x (starts at centerA.y + yDir to skip elbow)
    if (yDir !== 0) {
      const yStart = xDir === 0 ? centerA.y : centerA.y + yDir;
      for (let y = yStart; y !== centerB.y + yDir; y += yDir) {
        for (let w = startOffset; w <= endOffset; w++) {
          corridorCells.push({ x: centerB.x + w, y });
        }
      }
    }
  } else {
    // First segment: vertical at centerA.x
    if (yDir !== 0) {
      for (let y = centerA.y; y !== centerB.y + yDir; y += yDir) {
        for (let w = startOffset; w <= endOffset; w++) {
          corridorCells.push({ x: centerA.x + w, y });
        }
      }
    }
    // Second segment: horizontal at centerB.y (starts at centerA.x + xDir to skip elbow)
    if (xDir !== 0) {
      const xStart = yDir === 0 ? centerA.x : centerA.x + xDir;
      for (let x = xStart; x !== centerB.x + xDir; x += xDir) {
        for (let w = startOffset; w <= endOffset; w++) {
          corridorCells.push({ x, y: centerB.y + w });
        }
      }
    }
  }
  
  // Check if path runs alongside source or dest room
  if (runsAlongsideRoom(corridorCells, roomA)) {
    return true;
  }
  if (runsAlongsideRoom(corridorCells, roomB)) {
    return true;
  }
  
  // Check each corridor cell for adjacency to OTHER rooms
  for (const room of allRooms) {
    if (room.id === roomA.id || room.id === roomB.id) continue;
    
    let adjacentCount = 0;
    for (const cell of corridorCells) {
      // Skip cells inside source or dest rooms
      if (isCellInRoomRect(cell.x, cell.y, roomA)) continue;
      if (isCellInRoomRect(cell.x, cell.y, roomB)) continue;
      
      if (isCellAdjacentToRoom(cell.x, cell.y, room)) {
        adjacentCount++;
        if (adjacentCount > 1) {
          return true;
        }
      }
    }
  }
  
  return false;
}

function carveCorridors(connections: Array<[DungeonRoom, DungeonRoom]>, corridorWidth = 1, allRooms: DungeonRoom[] = [], corridorStyle = 'straight'): CorridorResult {
  const allCorridorCells = [];
  const corridorsByConnection = [];
  
  for (const [roomA, roomB] of connections) {
    let result = carveCorridorBetween(roomA, roomB, corridorWidth, allRooms);
    
    // Apply wobble for organic style
    if (corridorStyle === 'organic') {
      result = addCorridorWobble(result, allRooms, roomA, roomB);
    }
    
    allCorridorCells.push(...result.cells);
    corridorsByConnection.push({
      roomA,
      roomB,
      cells: result.cells,
      orderedPath: result.orderedPath,
      width: result.width
    });
  }
  
  return { cells: allCorridorCells, byConnection: corridorsByConnection };
}

// =============================================================================
// ORGANIC CORRIDOR GENERATION (Wobble/Wander)
// =============================================================================

/**
 * Check if a wobble at position (x,y) would cause adjacency issues.
 * @param {number} x - X coordinate
 * @param {number} y - Y coordinate
 * @param {Array} allRooms - All rooms in the dungeon
 * @param {Object} roomA - Source room (allowed to be adjacent)
 * @param {Object} roomB - Dest room (allowed to be adjacent)
 * @param {Set} existingCells - Set of "x,y" keys for existing corridor cells
 * @returns {boolean} True if wobble would cause issues
 */
function wouldWobbleCauseIssues(x: number, y: number, allRooms: DungeonRoom[], roomA: DungeonRoom, roomB: DungeonRoom, _existingCells: Set<string>): boolean {
  // Check adjacency to rooms other than source/dest
  for (const room of allRooms) {
    if (room.id === roomA.id || room.id === roomB.id) continue;
    
    // Don't wobble into another room
    if (isCellInRoomRect(x, y, room)) return true;
    
    // Don't wobble adjacent to another room
    if (isCellAdjacentToRoom(x, y, room)) return true;
  }
  
  return false;
}

/**
 * Find straight runs in the ordered path (sequences of 4+ cells in same direction).
 * @param {Array} orderedPath - Array of {x, y} points
 * @returns {Array} Array of {startIdx, endIdx, direction} for each straight run
 */
function findStraightRuns(orderedPath: CellCoord[]): StraightRun[] {
  const runs: StraightRun[] = [];
  if (orderedPath.length < 4) return runs;
  
  let runStart = 0;
  let runDirection = null;
  
  for (let i = 1; i < orderedPath.length; i++) {
    const prev = orderedPath[i - 1];
    const curr = orderedPath[i];
    
    const dx = curr.x - prev.x;
    const direction = dx !== 0 ? 'horizontal' : 'vertical';
    
    if (direction !== runDirection) {
      // End previous run if it was long enough
      if (runDirection !== null && i - runStart >= 4) {
        runs.push({ startIdx: runStart, endIdx: i - 1, direction: runDirection });
      }
      runStart = i - 1;
      runDirection = direction;
    }
  }
  
  // Check final run
  if (runDirection !== null && orderedPath.length - runStart >= 4) {
    runs.push({ startIdx: runStart, endIdx: orderedPath.length - 1, direction: runDirection });
  }
  
  return runs;
}

/**
 * Apply wobble to a straight corridor, making it more organic.
 * @param {Object} corridorResult - Result from carveCorridorBetween
 * @param {Array} allRooms - All rooms for collision checking
 * @param {Object} roomA - Source room
 * @param {Object} roomB - Destination room
 * @returns {Object} Modified corridor result with wobbled path
 */
function addCorridorWobble(corridorResult: CarvedPath, allRooms: DungeonRoom[], roomA: DungeonRoom, roomB: DungeonRoom): CarvedPath {
  const { orderedPath, width } = corridorResult;
  
  // Don't wobble very short corridors
  if (orderedPath.length < 6) return corridorResult;
  
  // Find straight runs that are candidates for wobble
  const runs = findStraightRuns(orderedPath);
  if (runs.length === 0) return corridorResult;
  
  // Create a mutable copy of the path
  const wobbledPath = orderedPath.map(p => ({ ...p }));
  
  // Build set of existing cells for self-intersection check
  const existingCells = new Set(corridorResult.cells.map(c => `${c.x},${c.y}`));
  
  // Wobble settings
  const wobbleChance = 0.25; // Chance to start a wobble
  const wobblePersist = 0.7; // Chance to continue wobbling in same direction
  
  for (const run of runs) {
    // Don't wobble the first 2 or last 2 cells of a run (keep entries/exits clean)
    const safeStart = run.startIdx + 2;
    const safeEnd = run.endIdx - 2;
    
    if (safeEnd <= safeStart) continue;
    
    let currentWobble = 0; // -1, 0, or 1
    
    for (let i = safeStart; i <= safeEnd; i++) {
      const point = wobbledPath[i];
      
      // Decide whether to change wobble state
      if (currentWobble === 0) {
        // Maybe start wobbling
        if (Math.random() < wobbleChance) {
          currentWobble = Math.random() < 0.5 ? 1 : -1;
        }
      } else {
        // Maybe stop or continue wobbling
        if (Math.random() > wobblePersist) {
          currentWobble = 0;
        }
      }
      
      if (currentWobble !== 0) {
        // Calculate the wobbled position
        let newX = point.x;
        let newY = point.y;
        
        if (run.direction === 'horizontal') {
          newY = point.y + currentWobble;
        } else {
          newX = point.x + currentWobble;
        }
        
        // Check if wobble is safe
        if (!wouldWobbleCauseIssues(newX, newY, allRooms, roomA, roomB, existingCells)) {
          point.x = newX;
          point.y = newY;
        } else {
          // Can't wobble here, reset wobble state
          currentWobble = 0;
        }
      }
    }
  }
  
  // Rebuild cells from wobbled path, filling diagonal gaps
  const newCells = rebuildCellsFromPath(wobbledPath, width, allRooms, roomA, roomB);
  
  return {
    cells: newCells,
    orderedPath: wobbledPath,
    width
  };
}

/**
 * Check if adding a fill cell at (x,y) would cause issues with room adjacency.
 * @returns {boolean} True if fill would cause problems
 */
function wouldFillCauseIssues(x: number, y: number, allRooms: DungeonRoom[], roomA: DungeonRoom | null, roomB: DungeonRoom | null): boolean {
  for (const room of allRooms) {
    if (room.id === roomA?.id || room.id === roomB?.id) continue;
    
    // Don't fill into another room
    if (isCellInRoomRect(x, y, room)) return true;
    
    // Don't fill adjacent to another room
    if (isCellAdjacentToRoom(x, y, room)) return true;
  }
  return false;
}

/**
 * Rebuild the full cells array from a (possibly wobbled) centerline path.
 * Fills in diagonal gaps to ensure all cells are orthogonally connected.
 * @param {Array} path - Array of {x, y} centerline points
 * @param {number} width - Corridor width
 * @param {Array} allRooms - All rooms for fill safety checking
 * @param {Object} roomA - Source room
 * @param {Object} roomB - Destination room
 * @returns {Array} Array of {x, y} cells
 */
function rebuildCellsFromPath(path: CellCoord[], width: number, allRooms: DungeonRoom[] = [], roomA: DungeonRoom | null = null, roomB: DungeonRoom | null = null): CellCoord[] {
  const cellSet = new Set<string>();
  const cells: CellCoord[] = [];
  
  const startOffset = -Math.floor((width - 1) / 2);
  const endOffset = Math.floor(width / 2);
  
  /**
   * Add a cell and its width expansion to the cell set
   */
  const addCellWithWidth = (x: number, y: number, expandDir: string): void => {
    if (expandDir === 'vertical' || expandDir === 'both') {
      for (let w = startOffset; w <= endOffset; w++) {
        const key = `${x},${y + w}`;
        if (!cellSet.has(key)) {
          cellSet.add(key);
          cells.push({ x: x, y: y + w });
        }
      }
    }
    if (expandDir === 'horizontal' || expandDir === 'both') {
      for (let w = startOffset; w <= endOffset; w++) {
        const key = `${x + w},${y}`;
        if (!cellSet.has(key)) {
          cellSet.add(key);
          cells.push({ x: x + w, y: y });
        }
      }
    }
  };
  
  for (let i = 0; i < path.length; i++) {
    const curr = path[i];
    const prev = path[i - 1];
    const next = path[i + 1];
    
    // Check for diagonal step from prev to curr - need to fill the gap
    if (prev !== undefined) {
      const dx = curr.x - prev.x;
      const dy = curr.y - prev.y;
      
      if (dx !== 0 && dy !== 0) {
        // Diagonal step detected - add fill cell(s) to connect orthogonally
        // Two options: (prev.x, curr.y) or (curr.x, prev.y)
        const fill1 = { x: prev.x, y: curr.y };
        const fill2 = { x: curr.x, y: prev.y };
        
        // Check which fills are safe
        const fill1Safe = !roomA || !wouldFillCauseIssues(fill1.x, fill1.y, allRooms, roomA, roomB);
        const fill2Safe = !roomA || !wouldFillCauseIssues(fill2.x, fill2.y, allRooms, roomA, roomB);
        
        // Add safe fill(s) - prefer adding both for a smoother corner if both are safe
        if (fill1Safe && fill2Safe) {
          // Add both for a nice filled corner
          addCellWithWidth(fill1.x, fill1.y, 'both');
          addCellWithWidth(fill2.x, fill2.y, 'both');
        } else if (fill1Safe) {
          addCellWithWidth(fill1.x, fill1.y, 'both');
        } else if (fill2Safe) {
          addCellWithWidth(fill2.x, fill2.y, 'both');
        }
        // If neither is safe, we skip the fill - corridor may have a gap
        // but this shouldn't happen often since we validate wobbles
      }
    }
    
    // Determine segment direction for width expansion
    let direction = 'both'; // Default: expand in both directions for corners
    
    if (prev !== undefined && next !== undefined) {
      const fromPrev = { dx: curr.x - prev.x, dy: curr.y - prev.y };
      const toNext = { dx: next.x - curr.x, dy: next.y - curr.y };
      
      // If moving horizontally, expand vertically
      if (fromPrev.dx !== 0 && toNext.dx !== 0 && fromPrev.dy === 0 && toNext.dy === 0) {
        direction = 'vertical';
      }
      // If moving vertically, expand horizontally
      else if (fromPrev.dy !== 0 && toNext.dy !== 0 && fromPrev.dx === 0 && toNext.dx === 0) {
        direction = 'horizontal';
      }
    } else if (prev !== undefined) {
      direction = (prev.x !== curr.x) ? 'vertical' : 'horizontal';
    } else if (next !== undefined) {
      direction = (next.x !== curr.x) ? 'vertical' : 'horizontal';
    }
    
    // Add cells for this path point
    addCellWithWidth(curr.x, curr.y, direction);
  }
  
  return cells;
}

// =============================================================================
// DIAGONAL CORRIDOR GENERATION
// =============================================================================

/**
 * Segment mapping for diagonal directions.
 * Each diagonal direction fills 4 segments (matching CORNER_SEGMENT_FILL pattern).
 */
const DIAGONAL_SEGMENTS: Record<string, Record<string, boolean>> = {
  // NE direction (moving right and up) - matches TR corner
  ne: { nw: true, n: true, ne: true, e: true },
  // SE direction (moving right and down) - matches BR corner
  se: { ne: true, e: true, se: true, s: true },
  // SW direction (moving left and down) - matches BL corner
  sw: { se: true, s: true, sw: true, w: true },
  // NW direction (moving left and up) - matches TL corner
  nw: { sw: true, w: true, nw: true, n: true }
};

/**
 * Determine the primary diagonal direction from one point to another.
 * @param {number} dx - X difference (positive = moving right)
 * @param {number} dy - Y difference (positive = moving down)
 * @returns {string|null} Diagonal direction ('ne', 'se', 'sw', 'nw') or null if not diagonal
 */
function getDiagonalDirection(dx: number, dy: number): string | null {
  if (dx === 0 || dy === 0) return null;
  if (dx > 0 && dy < 0) return 'ne';  // Right and up
  if (dx > 0 && dy > 0) return 'se';  // Right and down
  if (dx < 0 && dy > 0) return 'sw';  // Left and down
  if (dx < 0 && dy < 0) return 'nw';  // Left and up
  return null;
}

/**
 * Check if rooms are positioned to allow a clean diagonal path.
 * Diagonals work best when rooms are offset both horizontally and vertically.
 * @returns {boolean} True if diagonal corridor is appropriate
 */
function canUseDiagonalCorridor(roomA: DungeonRoom, roomB: DungeonRoom, allRooms: DungeonRoom[]): boolean {
  const centerA = getRoomCenter(roomA);
  const centerB = getRoomCenter(roomB);

  const dx = Math.abs(centerB.x - centerA.x);
  const dy = Math.abs(centerB.y - centerA.y);

  // Need at least 3 cells of offset in both directions for a visible diagonal
  if (dx < 3 || dy < 3) return false;

  // Check if diagonal path would cross another room
  const diagonalDir = getDiagonalDirection(centerB.x - centerA.x, centerB.y - centerA.y);
  if (diagonalDir === null) return false;

  // Sample points along diagonal path
  const steps = Math.min(dx, dy);
  const stepX = (centerB.x - centerA.x) / steps;
  const stepY = (centerB.y - centerA.y) / steps;

  for (let i = 1; i < steps; i++) {
    const testX = Math.round(centerA.x + stepX * i);
    const testY = Math.round(centerA.y + stepY * i);

    for (const room of allRooms) {
      if (room.id === roomA.id || room.id === roomB.id) continue;
      if (isCellInRoomRect(testX, testY, room)) return false;
    }
  }

  return true;
}

/**
 * Create a segment cell for diagonal corridor.
 * @param {number} x - Cell X coordinate
 * @param {number} y - Cell Y coordinate
 * @param {string} diagonalDir - Diagonal direction ('ne', 'se', 'sw', 'nw')
 * @param {string} color - Cell color
 * @returns {Object} Cell with segments property
 */
function createDiagonalSegmentCell(x: number, y: number, diagonalDir: string, color: string): DungeonCell {
  return {
    x,
    y,
    color,
    segments: { ...DIAGONAL_SEGMENTS[diagonalDir] }
  };
}

/**
 * Carve a diagonal corridor between two rooms.
 * Uses segment cells for 45-degree paths, transitioning to full cells at room boundaries.
 * @param {Object} roomA - Source room
 * @param {Object} roomB - Destination room
 * @param {number} width - Corridor width (1 or 2)
 * @param {Array} allRooms - All rooms for collision checking
 * @param {string} color - Floor color
 * @returns {Object} { cells: Array, orderedPath: Array, width: number, hasDiagonals: boolean }
 */
function carveDiagonalCorridor(roomA: DungeonRoom, roomB: DungeonRoom, width: number, allRooms: DungeonRoom[], color: string): DiagonalPath {
  const centerA = getRoomCenter(roomA);
  const centerB = getRoomCenter(roomB);

  const dx = centerB.x - centerA.x;
  const dy = centerB.y - centerA.y;
  const xDir = dx > 0 ? 1 : -1;
  const yDir = dy > 0 ? 1 : -1;
  const diagonalDir = getDiagonalDirection(dx, dy);
  if (diagonalDir === null) {
    throw new Error('carveDiagonalCorridor requires a non-axis-aligned offset');
  }

  const cells: CorridorCell[] = [];
  const orderedPath: CellCoord[] = [];
  const cellSet = new Set<string>();

  const addCell = (cell: CorridorCell): void => {
    const key = cellKey(cell.x, cell.y);
    if (!cellSet.has(key)) {
      cellSet.add(key);
      cells.push(cell);
    }
  };

  let currentX = centerA.x;
  let currentY = centerA.y;

  // Phase 1: Exit room A with orthogonal cells
  while (isCellInRoomRect(currentX, currentY, roomA) ||
         isCellInRoomRect(currentX + xDir, currentY, roomA)) {
    orderedPath.push({ x: currentX, y: currentY });
    addCell({ x: currentX, y: currentY, color });
    if (width === 2) {
      // Add adjacent cell for width
      if (dy !== 0) addCell({ x: currentX + 1, y: currentY, color });
      else addCell({ x: currentX, y: currentY + 1, color });
    }
    currentX += xDir;
    if (currentX === centerB.x) break;
  }

  // Phase 2: Diagonal corridor with full cells at diagonal positions and segment cells in crooks
  // Crooks fill the triangular gaps between diagonal full cells with wedge-shaped segments
  const diagonalSteps = Math.min(Math.abs(centerB.x - currentX), Math.abs(centerB.y - currentY));

  // Crook segment patterns based on diagonal direction
  // Each direction needs specific segment wedges to create smooth 45° walls
  const CROOK_SEGMENTS: Record<string, { horizontal: string; vertical: string }> = {
    se: { horizontal: 'sw', vertical: 'ne' },
    nw: { horizontal: 'ne', vertical: 'sw' },
    ne: { horizontal: 'nw', vertical: 'se' },
    sw: { horizontal: 'se', vertical: 'nw' }
  };
  const crookPattern = CROOK_SEGMENTS[diagonalDir];

  for (let i = 0; i < diagonalSteps; i++) {
    // Check if we're entering room B - add entry crook and stop diagonal
    if (isCellInRoomRect(currentX, currentY, roomB)) {
      // Add diagonal segment at room entry to smooth the diagonal wall termination
      addCell(createDiagonalSegmentCell(currentX, currentY, diagonalDir, color));
      break;
    }

    orderedPath.push({ x: currentX, y: currentY });

    // Place full cell at diagonal position
    addCell({ x: currentX, y: currentY, color });

    // Place segment cells in the crooks (triangular gaps)
    // Horizontal crook: adjacent in x direction
    addCell(createDiagonalSegmentCell(currentX + xDir, currentY, crookPattern.horizontal, color));
    // Vertical crook: adjacent in y direction
    addCell(createDiagonalSegmentCell(currentX, currentY + yDir, crookPattern.vertical, color));

    if (width === 2) {
      // Width 2: Add parallel diagonal track
      // Full cell on parallel diagonal
      const parallelX = (diagonalDir === 'ne' || diagonalDir === 'se') ? currentX + 1 : currentX - 1;
      const parallelY = (diagonalDir === 'se' || diagonalDir === 'sw') ? currentY + 1 : currentY - 1;
      addCell({ x: parallelX, y: parallelY, color });
    }

    currentX += xDir;
    currentY += yDir;
  }

  // Transition crook: fill the gap where diagonal meets orthogonal
  if (diagonalSteps > 0 && !isCellInRoomRect(currentX, currentY, roomB)) {
    const remainingX = centerB.x - currentX;
    const remainingY = centerB.y - currentY;

    if (remainingX !== 0 && remainingY === 0) {
      // Continuing horizontally only - add vertical crook behind current position
      addCell(createDiagonalSegmentCell(currentX - xDir, currentY, crookPattern.vertical, color));
    } else if (remainingY !== 0 && remainingX === 0) {
      // Continuing vertically only - add horizontal crook behind current position
      addCell(createDiagonalSegmentCell(currentX, currentY - yDir, crookPattern.horizontal, color));
    }
  }

  // Phase 3: Finish with orthogonal to room B center
  while (currentX !== centerB.x || currentY !== centerB.y) {
    orderedPath.push({ x: currentX, y: currentY });
    addCell({ x: currentX, y: currentY, color });
    if (width === 2) {
      if (currentX !== centerB.x) addCell({ x: currentX, y: currentY + 1, color });
      else addCell({ x: currentX + 1, y: currentY, color });
    }

    if (currentX !== centerB.x) currentX += xDir;
    else if (currentY !== centerB.y) currentY += yDir;
    else break;
  }

  // Add final cell
  orderedPath.push({ x: centerB.x, y: centerB.y });
  addCell({ x: centerB.x, y: centerB.y, color });

  return {
    cells,
    orderedPath,
    width,
    hasDiagonals: true
  };
}

/**
 * Carve corridors with diagonal style option.
 * @param {Array} connections - Room connection pairs
 * @param {number} corridorWidth - Base corridor width
 * @param {Array} allRooms - All rooms
 * @param {string} corridorStyle - 'straight', 'organic', or 'diagonal'
 * @param {number} diagonalChance - Probability of using diagonal (0-1)
 * @param {string} color - Floor color
 * @returns {Object} { cells: Array, byConnection: Array }
 */
function carveCorridorsWithDiagonals(connections: Array<[DungeonRoom, DungeonRoom]>, corridorWidth: number, allRooms: DungeonRoom[], corridorStyle: string, diagonalChance: number, color: string): CorridorResult {
  const allCorridorCells: CorridorCell[] = [];
  const corridorsByConnection: CorridorConnection[] = [];

  for (const [roomA, roomB] of connections) {
    let result: CarvedPath | DiagonalPath | null = null;
    let usedDiagonal = false;

    // Try diagonal if style allows and rooms are suitable
    if (corridorStyle === 'diagonal' || (corridorStyle !== 'organic' && diagonalChance > 0)) {
      const tryDiagonal = corridorStyle === 'diagonal' || Math.random() < diagonalChance;

      if (tryDiagonal && canUseDiagonalCorridor(roomA, roomB, allRooms)) {
        result = carveDiagonalCorridor(roomA, roomB, corridorWidth, allRooms, color);
        usedDiagonal = true;
      }
    }

    // Fall back to standard corridor
    if (result === null) {
      result = carveCorridorBetween(roomA, roomB, corridorWidth, allRooms);

      // Apply wobble for organic style
      if (corridorStyle === 'organic') {
        result = addCorridorWobble(result, allRooms, roomA, roomB);
      }
    }

    allCorridorCells.push(...result.cells);
    corridorsByConnection.push({
      roomA,
      roomB,
      cells: result.cells,
      orderedPath: result.orderedPath,
      width: result.width,
      hasDiagonals: usedDiagonal
    });
  }

  return { cells: allCorridorCells, byConnection: corridorsByConnection };
}

// =============================================================================
// PHASE 3.5: DOOR DETECTION
// =============================================================================

/**
 * Find door candidates by walking corridors and detecting room boundary crossings.
 * Uses actual room shape (isCellInRoom) for accurate detection with composite/circular rooms.
 */
function findDoorCandidatesForConnection(roomA: DungeonRoom, roomB: DungeonRoom, orderedPath: CellCoord[], corridorWidth: number): DoorCandidate[] {
  const candidates: DoorCandidate[] = [];

  if (orderedPath.length < 2) return candidates;

  let prevInA = isCellInRoom(orderedPath[0].x, orderedPath[0].y, roomA);
  let prevInB = isCellInRoom(orderedPath[0].x, orderedPath[0].y, roomB);

  for (let i = 1; i < orderedPath.length; i++) {
    const curr = orderedPath[i];
    const prev = orderedPath[i - 1];

    const currInA = isCellInRoom(curr.x, curr.y, roomA);
    const currInB = isCellInRoom(curr.x, curr.y, roomB);

    // Exiting room A
    if (prevInA && !currInA) {
      const dx = curr.x - prev.x;
      const dy = curr.y - prev.y;
      const type = (dy === 0) ? 'door-vertical' : 'door-horizontal';
      const alignment = getAlignmentFromDelta(-dx, -dy);

      addDoorsForWidth(candidates, curr, type, alignment, roomA.id, corridorWidth, dx, dy);
    }

    // Entering room B
    if (!prevInB && currInB) {
      const dx = curr.x - prev.x;
      const dy = curr.y - prev.y;
      const type = (dy === 0) ? 'door-vertical' : 'door-horizontal';
      const alignment = getAlignmentFromDelta(dx, dy);

      addDoorsForWidth(candidates, prev, type, alignment, roomB.id, corridorWidth, dx, dy);
    }

    prevInA = currInA;
    prevInB = currInB;
  }

  return candidates;
}

function getAlignmentFromDelta(dx: number, dy: number): string {
  // Always use cardinal directions (no diagonal door rotation)
  // For diagonal movement, pick the dominant axis or default to vertical
  if (dy < 0) return 'north';
  if (dy > 0) return 'south';
  if (dx < 0) return 'west';
  if (dx > 0) return 'east';
  return 'center';
}

function addDoorsForWidth(candidates: DoorCandidate[], baseCell: CellCoord, type: string, alignment: string, roomId: number, width: number, pathDx: number, pathDy: number): void {
  const startOffset = -Math.floor((width - 1) / 2);
  const endOffset = Math.floor(width / 2);

  // Spread perpendicular to path direction
  const spreadX = pathDy !== 0; // Vertical path = spread horizontally

  for (let w = startOffset; w <= endOffset; w++) {
    candidates.push({
      x: spreadX ? baseCell.x + w : baseCell.x,
      y: spreadX ? baseCell.y : baseCell.y + w,
      type,
      alignment,
      roomId,
      scale: 1,
      isSecret: false
    });
  }
}

/**
 * Validate a door position to filter out floating doors.
 * A valid door must be adjacent to its associated room (touching from outside).
 * @param {Object} pos - Door position with x, y, roomId
 * @param {Array<Object>} rooms - All rooms to find the associated room
 * @param {Set<string>} [corridorCellSet] - Set of corridor cell keys for intersection check
 * @param {Set<string>} [segmentCellSet] - Set of diagonal segment cell keys to exclude
 * @returns {boolean} True if door position is valid
 */
function isValidDoorPosition(pos: DoorCandidate, rooms: DungeonRoom[], corridorCellSet: Set<string> | null = null, segmentCellSet: Set<string> | null = null): boolean {
  const room = rooms.find(r => r.id === pos.roomId);
  if (!room) return false;

  // Door should be adjacent to its room (touching from outside)
  const adjacentToRoom = isCellInRoom(pos.x - 1, pos.y, room) ||
                         isCellInRoom(pos.x + 1, pos.y, room) ||
                         isCellInRoom(pos.x, pos.y - 1, room) ||
                         isCellInRoom(pos.x, pos.y + 1, room);
  if (!adjacentToRoom) return false;

  const posKey = `${pos.x},${pos.y}`;

  // Doors should not be placed on diagonal segment cells
  if (segmentCellSet && segmentCellSet.has(posKey)) {
    return false;
  }

  // Door must be in a corridor cell (not floating in void)
  if (corridorCellSet) {
    if (!corridorCellSet.has(posKey)) {
      return false;
    }

    // Must not be at corridor intersection (floating door)
    if (isAtCorridorIntersection(pos, corridorCellSet, rooms)) {
      return false;
    }
  }

  return true;
}

/**
 * Check if a position is at a corridor intersection (4-way cross).
 * Doors at intersections tend to "float" and look wrong.
 * @param {{x: number, y: number}} pos - Position to check
 * @param {Set<string>} corridorCellSet - Set of corridor cell keys ("x,y")
 * @param {Array<Object>} rooms - All rooms to check if position is inside one
 * @returns {boolean} True if position is at a 4-way corridor intersection
 */
function isAtCorridorIntersection(pos: CellCoord, corridorCellSet: Set<string>, rooms: DungeonRoom[]): boolean {
  // If position is inside a room, it's not at a corridor intersection
  if (rooms.some(r => isCellInRoom(pos.x, pos.y, r))) return false;

  const hasN = corridorCellSet.has(`${pos.x},${pos.y - 1}`);
  const hasS = corridorCellSet.has(`${pos.x},${pos.y + 1}`);
  const hasE = corridorCellSet.has(`${pos.x + 1},${pos.y}`);
  const hasW = corridorCellSet.has(`${pos.x - 1},${pos.y}`);

  // Intersection = corridor extends in both perpendicular directions
  return (hasN && hasS) && (hasE && hasW);
}

/**
 * Find all valid door candidate positions from corridor connections.
 * @param {Array<Object>} corridorsByConnection - Corridor data with roomA, roomB, orderedPath, width
 * @param {Array<Object>} rooms - All dungeon rooms
 * @param {Set<string>} [corridorCellSet] - Set of corridor cell keys for validation
 * @param {Set<string>} [segmentCellSet] - Set of diagonal segment cell keys to exclude
 * @returns {Array<Object>} Valid door candidate positions
 */
function findDoorCandidates(corridorsByConnection: CorridorConnection[], rooms: DungeonRoom[], corridorCellSet: Set<string> | null = null, segmentCellSet: Set<string> | null = null): DoorCandidate[] {
  const allCandidates: DoorCandidate[] = [];
  const globalProcessed = new Set<string>();

  for (const { roomA, roomB, orderedPath, width } of corridorsByConnection) {
    const candidates = findDoorCandidatesForConnection(roomA, roomB, orderedPath, width);

    for (const candidate of candidates) {
      const key = `${candidate.x},${candidate.y},${candidate.alignment}`;
      // Validate door position to filter out floating doors
      if (!globalProcessed.has(key) && isValidDoorPosition(candidate, rooms, corridorCellSet, segmentCellSet)) {
        allCandidates.push(candidate);
        globalProcessed.add(key);
      }
    }
  }

  return allCandidates;
}

/**
 * Check if a cell is orthogonally adjacent to a room.
 * @param {number} x - Cell x coordinate
 * @param {number} y - Cell y coordinate
 * @param {Object} room - Room to check adjacency against
 * @returns {boolean} True if cell has at least one orthogonal neighbor inside the room
 */
function isCellAdjacentToRoomForOpening(x: number, y: number, room: DungeonRoom): boolean {
  return isCellInRoom(x - 1, y, room) || isCellInRoom(x + 1, y, room) ||
         isCellInRoom(x, y - 1, room) || isCellInRoom(x, y + 1, room);
}

/**
 * Calculate the width of a room opening at a door position.
 * Scans perpendicular to the door alignment to find contiguous corridor cells adjacent to the room.
 * @param {{x: number, y: number}} doorPos - Starting door position
 * @param {Object} room - Room the door opens into
 * @param {Set<string>} carvedCellSet - Set of all carved cell keys (rooms + corridors)
 * @param {string} alignment - Door alignment ('north', 'south', 'east', 'west')
 * @param {Set<string>} [corridorCellSet] - Optional corridor-only cell set for accuracy
 * @returns {{width: number, cells: Array<{x: number, y: number}>}} Opening width and cells
 */
function calculateRoomOpeningWidth(doorPos: CellCoord, room: DungeonRoom, carvedCellSet: Set<string>, alignment: string, corridorCellSet: Set<string> | null): { width: number; cells: CellCoord[] } {
  // Determine scan direction (perpendicular to alignment)
  const scanDir = (alignment === 'north' || alignment === 'south')
    ? { dx: 1, dy: 0 }  // scan horizontally
    : { dx: 0, dy: 1 }; // scan vertically

  const openingCells = [{ x: doorPos.x, y: doorPos.y }];

  // Use corridorCellSet if available for more accurate detection
  const cellSet = corridorCellSet ?? carvedCellSet;

  for (let i = 1; i < 10; i++) {
    const testX = doorPos.x + scanDir.dx * i;
    const testY = doorPos.y + scanDir.dy * i;
    const key = `${testX},${testY}`;
    // Cell must be in corridor (not room) and adjacent to the room
    if (cellSet.has(key) && !isCellInRoom(testX, testY, room) && isCellAdjacentToRoomForOpening(testX, testY, room)) {
      openingCells.push({ x: testX, y: testY });
    } else break;
  }

  for (let i = 1; i < 10; i++) {
    const testX = doorPos.x - scanDir.dx * i;
    const testY = doorPos.y - scanDir.dy * i;
    const key = `${testX},${testY}`;
    // Cell must be in corridor (not room) and adjacent to the room
    if (cellSet.has(key) && !isCellInRoom(testX, testY, room) && isCellAdjacentToRoomForOpening(testX, testY, room)) {
      openingCells.unshift({ x: testX, y: testY }); // Add to front to maintain order
    } else break;
  }

  return { width: openingCells.length, cells: openingCells };
}

/**
 * Generate wall edges for cells that need to be closed off.
 * Creates edges on the room-facing side of corridor cells.
 * @param {Array<{x: number, y: number}>} cells - Cells to generate edges for
 * @param {string} alignment - Door alignment determining edge placement direction
 * @param {string} [wallColor] - Edge color for the generated walls
 * @returns {Array<{x: number, y: number, side: string, color: string}>} Wall edge definitions
 */
function generateWallEdgesForCells(cells: CellCoord[], alignment: string, wallColor = DEFAULT_WALL_COLOR): WallEdge[] {
  const edges = [];

  for (const cell of cells) {
    if (alignment === 'north') {
      // Wall on north side of corridor cell = bottom edge of cell above
      edges.push({ x: cell.x, y: cell.y - 1, side: 'bottom', color: wallColor });
    } else if (alignment === 'south') {
      // Wall on south side of corridor cell = bottom edge of this cell
      edges.push({ x: cell.x, y: cell.y, side: 'bottom', color: wallColor });
    } else if (alignment === 'east') {
      // Wall on east side of corridor cell = right edge of this cell
      edges.push({ x: cell.x, y: cell.y, side: 'right', color: wallColor });
    } else if (alignment === 'west') {
      // Wall on west side of corridor cell = right edge of cell to the left
      edges.push({ x: cell.x - 1, y: cell.y, side: 'right', color: wallColor });
    }
  }

  return edges;
}

/**
 * Generate wall edges for all corridor cells adjacent to rooms.
 * This ensures the entire room perimeter is closed off except where doors are.
 * @param {Array<Object>} rooms - All dungeon rooms
 * @param {Set<string>} corridorCellSet - Set of corridor cell keys ("x,y")
 * @param {Array<{x: number, y: number}>} doorPositions - Door positions to skip
 * @param {string} [wallColor] - Edge color for the generated walls
 * @returns {Array<{x: number, y: number, side: string, color: string}>} Deduplicated wall edges
 */
function generateAllRoomBoundaryEdges(rooms: DungeonRoom[], corridorCellSet: Set<string>, doorPositions: CellCoord[], wallColor = DEFAULT_WALL_COLOR): WallEdge[] {
  const edges = [];

  const doorSet = new Set(doorPositions.map(d => `${d.x},${d.y}`));

  // For each corridor cell, check if it's adjacent to any room
  for (const cellKey of corridorCellSet) {
    const [x, y] = cellKey.split(',').map(Number);

    // Skip if this cell has a door
    if (doorSet.has(cellKey)) continue;

    // Check each direction for adjacent rooms
    for (const room of rooms) {
      // North neighbor in room = add bottom edge to cell above (which is in room)
      if (isCellInRoom(x, y - 1, room) && !isCellInRoom(x, y, room)) {
        edges.push({ x, y: y - 1, side: 'bottom', color: wallColor });
      }
      // South neighbor in room = add bottom edge to this cell
      if (isCellInRoom(x, y + 1, room) && !isCellInRoom(x, y, room)) {
        edges.push({ x, y, side: 'bottom', color: wallColor });
      }
      // West neighbor in room = add right edge to cell to the left (which is in room)
      if (isCellInRoom(x - 1, y, room) && !isCellInRoom(x, y, room)) {
        edges.push({ x: x - 1, y, side: 'right', color: wallColor });
      }
      // East neighbor in room = add right edge to this cell
      if (isCellInRoom(x + 1, y, room) && !isCellInRoom(x, y, room)) {
        edges.push({ x, y, side: 'right', color: wallColor });
      }
    }
  }

  const edgeSet = new Set();
  const uniqueEdges = [];
  for (const edge of edges) {
    const key = `${edge.x},${edge.y},${edge.side}`;
    if (!edgeSet.has(key)) {
      edgeSet.add(key);
      uniqueEdges.push(edge);
    }
  }

  return uniqueEdges;
}

/**
 * Find rooms that have no adjacent doors.
 * @param {Array<Object>} rooms - All dungeon rooms
 * @param {Array<{x: number, y: number}>} doorPositions - Existing door positions
 * @returns {Array<Object>} Rooms with no adjacent doors
 */
function getIsolatedRooms(rooms: DungeonRoom[], doorPositions: CellCoord[]): DungeonRoom[] {
  return rooms.filter(room => {
    for (const door of doorPositions) {
      if (isCellAdjacentToRoomForOpening(door.x, door.y, room)) {
        return false;
      }
    }
    return true;
  });
}

/**
 * Find rooms that have no doors and add a secret door by converting one edge.
 * @param {Array<Object>} rooms - All dungeon rooms
 * @param {Array<{x: number, y: number}>} doorPositions - Existing door positions
 * @param {Array<Object>} wallEdges - Wall edges that can be converted to secret doors
 * @param {Set<string>} corridorCellSet - Set of corridor cell keys
 * @param {number} secretDoorQuota - Remaining quota of secret doors to create for isolated rooms
 * @returns {{updatedEdges: Array<Object>, secretDoorObjects: Array<Object>}} Updated edges with secret doors
 */
function addSecretDoorsToIsolatedRooms(rooms: DungeonRoom[], doorPositions: CellCoord[], wallEdges: WallEdge[], corridorCellSet: Set<string>, secretDoorQuota = Infinity): { updatedEdges: WallEdge[]; secretDoorObjects: DungeonObject[] } {
  const isolatedRooms = getIsolatedRooms(rooms, doorPositions);

  if (isolatedRooms.length === 0) {
    return { updatedEdges: wallEdges, secretDoorObjects: [] };
  }

  const existingDoorPositions = new Set(doorPositions.map(d => `${d.x},${d.y}`));

  const secretDoorObjects: DungeonObject[] = [];
  const edgesToRemove = new Set<number>();
  let secretDoorsCreated = 0;

  for (const room of isolatedRooms) {
    const roomEdges = [];

    for (let i = 0; i < wallEdges.length; i++) {
      const edge = wallEdges[i];

      // Check if this edge borders the room
      // For 'bottom' edge at (x, y): the cell above (x, y) or below (x, y+1) should be in room
      // For 'right' edge at (x, y): the cell left (x, y) or right (x+1, y) should be in room
      let bordersRoom = false;
      let corridorCell = null;
      let alignment = null;

      if (edge.side === 'bottom') {
        // Bottom edge: room could be above (y) or below (y+1)
        if (isCellInRoom(edge.x, edge.y, room)) {
          bordersRoom = true;
          corridorCell = { x: edge.x, y: edge.y + 1 };
          alignment = 'south';
        } else if (isCellInRoom(edge.x, edge.y + 1, room)) {
          bordersRoom = true;
          corridorCell = { x: edge.x, y: edge.y };
          alignment = 'north';
        }
      } else if (edge.side === 'right') {
        // Right edge: room could be left (x) or right (x+1)
        if (isCellInRoom(edge.x, edge.y, room)) {
          bordersRoom = true;
          corridorCell = { x: edge.x + 1, y: edge.y };
          alignment = 'east';
        } else if (isCellInRoom(edge.x + 1, edge.y, room)) {
          bordersRoom = true;
          corridorCell = { x: edge.x, y: edge.y };
          alignment = 'west';
        }
      }

      if (bordersRoom && corridorCell) {
        // Verify the corridor cell is actually in the corridor
        const corridorKey = `${corridorCell.x},${corridorCell.y}`;
        // Skip if there's already a door at this position
        if (corridorCellSet.has(corridorKey) && !existingDoorPositions.has(corridorKey)) {
          roomEdges.push({ index: i, edge, corridorCell, alignment });
        }
      }
    }

    // Pick a random edge to create opening (and possibly secret door)
    if (roomEdges.length > 0) {
      const chosen = roomEdges[Math.floor(Math.random() * roomEdges.length)];

      edgesToRemove.add(chosen.index);

      if (secretDoorsCreated < secretDoorQuota) {
        secretDoorObjects.push({
          id: generateObjectId(),
          type: 'secret-door',
          position: { x: chosen.corridorCell.x, y: chosen.corridorCell.y },
          alignment: chosen.alignment,
          scale: 1,
          rotation: 0
        });
        secretDoorsCreated++;
      }
    }
  }

  const updatedEdges = wallEdges.filter((_, i) => !edgesToRemove.has(i));

  return { updatedEdges, secretDoorObjects };
}

/**
 * Group door candidates into contiguous entrance groups and apply door/secret chances.
 */
function groupDoorCandidates(candidates: DoorCandidate[]): DoorCandidate[][] {
  if (candidates.length === 0) return [];
  
  // Group by roomId and alignment
  const groups = new Map<string, DoorCandidate[]>();
  
  for (const door of candidates) {
    const groupKey = `${door.roomId}-${door.alignment}`;
    if (!groups.has(groupKey)) {
      groups.set(groupKey, []);
    }
    groups.get(groupKey)?.push(door);
  }
  
  // Split non-contiguous doors into separate groups
  const finalGroups: DoorCandidate[][] = [];
  
  for (const [, doorList] of groups) {
    // Sort by position
    doorList.sort((a, b) => {
      if (a.x !== b.x) return a.x - b.x;
      return a.y - b.y;
    });
    
    let currentGroup = [doorList[0]];
    
    for (let i = 1; i < doorList.length; i++) {
      const prev = doorList[i - 1];
      const curr = doorList[i];
      
      const isAdjacent = (Math.abs(curr.x - prev.x) <= 1 && curr.y === prev.y) ||
                         (Math.abs(curr.y - prev.y) <= 1 && curr.x === prev.x);
      
      if (isAdjacent) {
        currentGroup.push(curr);
      } else {
        finalGroups.push(currentGroup);
        currentGroup = [curr];
      }
    }
    
    finalGroups.push(currentGroup);
  }
  
  return finalGroups;
}

/**
 * Find door positions and generate wall edges for wide openings.
 * @param {Array<Object>} corridorsByConnection - Corridor data with roomA, roomB, orderedPath, width
 * @param {Array<Object>} rooms - All dungeon rooms
 * @param {number} [doorChance=0.7] - Probability of placing a door at each entrance
 * @param {number} [secretDoorChance=0.05] - Probability that a door is secret
 * @param {Set<string>} [carvedCellSet] - Set of all carved cell keys for opening width
 * @param {Set<string>} [corridorCellSet] - Set of corridor cell keys for validation
 * @param {Set<string>} [segmentCellSet] - Set of diagonal segment cell keys to exclude
 * @param {string} [wallColor] - Edge color for wide-opening wall edges
 * @returns {{doorPositions: Array<Object>, wallEdges: Array<Object>}} Door positions and wall edges
 */
function findDoorPositions(corridorsByConnection: CorridorConnection[], rooms: DungeonRoom[], doorChance = 0.7, secretDoorChance = 0.05, carvedCellSet: Set<string> | null = null, corridorCellSet: Set<string> | null = null, segmentCellSet: Set<string> | null = null, wallColor = DEFAULT_WALL_COLOR): { doorPositions: DoorCandidate[]; wallEdges: WallEdge[] } {
  const candidates = findDoorCandidates(corridorsByConnection, rooms, corridorCellSet, segmentCellSet);
  const groups = groupDoorCandidates(candidates);

  const doorPositions = [];
  const wallEdges = [];

  for (const group of groups) {
    // Roll once per entrance group
    if (Math.random() > doorChance) continue;

    // Roll once for secret door for this entrance
    const isSecret = Math.random() < secretDoorChance;

    // If we have carvedCellSet, calculate actual opening width
    if (carvedCellSet && group.length > 0) {
      const firstDoor = group[0];
      const room = rooms.find(r => r.id === firstDoor.roomId);

      if (room) {
        const opening = calculateRoomOpeningWidth(firstDoor, room, carvedCellSet, firstDoor.alignment, corridorCellSet);

        if (opening.width > 2) {
          // Wide opening: place max 2 doors in center, wall edges for the rest
          const centerIdx = Math.floor(opening.cells.length / 2);
          const doorCount = Math.min(2, opening.cells.length);
          const startIdx = centerIdx - Math.floor(doorCount / 2);
          const endIdx = startIdx + doorCount;

          // Add doors for center cells
          for (let i = startIdx; i < endIdx; i++) {
            const cell = opening.cells[i];
            doorPositions.push({
              x: cell.x,
              y: cell.y,
              type: firstDoor.type,
              alignment: firstDoor.alignment,
              roomId: firstDoor.roomId,
              isSecret,
              scale: doorCount >= 2 ? 1.2 : 1
            });
          }

          // Generate wall edges for cells outside door area
          const cellsForWalls = [
            ...opening.cells.slice(0, startIdx),
            ...opening.cells.slice(endIdx)
          ];
          const edges = generateWallEdgesForCells(cellsForWalls, firstDoor.alignment, wallColor);
          wallEdges.push(...edges);

          continue; // Skip normal group processing
        }
      }
    }

    // Normal processing: mark all doors in group with same secret status
    for (const door of group) {
      doorPositions.push({
        ...door,
        isSecret,
        scale: group.length >= 2 ? 1.2 : 1 // Wider entrances = grander doors
      });
    }
  }

  return { doorPositions, wallEdges };
}

function generateDoorObjects(doorPositions: DoorCandidate[]): DungeonObject[] {
  return doorPositions.map(pos => {
    // Calculate rotation based on alignment
    let rotation = 0;
    // Secret doors on vertical passages need rotation
    if (pos.type === 'door-vertical' && pos.isSecret &&
        (pos.alignment === 'east' || pos.alignment === 'west')) {
      rotation = 90;
    }

    return {
      id: generateObjectId(),
      type: pos.isSecret ? 'secret-door' : pos.type,
      position: { x: pos.x, y: pos.y },
      alignment: pos.alignment,
      scale: pos.scale || 1,
      rotation
    };
  });
}

// =============================================================================
// PHASE 3.6: STAIR GENERATION
// =============================================================================

function getRoomCells(room: DungeonRoom): CellCoord[] {
  const cells = [];
  for (let x = room.x; x < room.x + room.width; x++) {
    for (let y = room.y; y < room.y + room.height; y++) {
      if (isCellInRoom(x, y, room)) {
        cells.push({ x, y });
      }
    }
  }
  return cells;
}

function findEntryExitRooms(rooms: DungeonRoom[]): { entry: DungeonRoom | null; exit: DungeonRoom | null } {
  if (rooms.length === 0) return { entry: null, exit: null };
  if (rooms.length === 1) return { entry: rooms[0], exit: rooms[0] };
  
  // Find topmost-leftmost room for entry (stairs down into dungeon)
  // Find bottommost-rightmost room for exit (stairs up out of dungeon)
  let entry = rooms[0];
  let exit = rooms[0];
  
  for (const room of rooms) {
    const roomCenter = getRoomCenter(room);
    const entryCenter = getRoomCenter(entry);
    const exitCenter = getRoomCenter(exit);
    
    // Entry: prefer top-left
    if (roomCenter.y < entryCenter.y || 
        (roomCenter.y === entryCenter.y && roomCenter.x < entryCenter.x)) {
      entry = room;
    }
    
    // Exit: prefer bottom-right
    if (roomCenter.y > exitCenter.y || 
        (roomCenter.y === exitCenter.y && roomCenter.x > exitCenter.x)) {
      exit = room;
    }
  }
  
  return { entry, exit };
}

function generateStairObjects(entryRoom: DungeonRoom | null, exitRoom: DungeonRoom | null): DungeonObject[] {
  const objects = [];
  
  if (entryRoom) {
    const entryCells = getRoomCells(entryRoom);
    if (entryCells.length > 0) {
      const cell = entryCells[Math.floor(Math.random() * entryCells.length)];
      objects.push({
        id: generateObjectId(),
        type: 'stairs-down',
        position: { x: cell.x, y: cell.y },
        alignment: 'center',
        scale: 1,
        rotation: 0
      });
    }
  }
  
  if (exitRoom && exitRoom !== entryRoom) {
    const exitCells = getRoomCells(exitRoom);
    if (exitCells.length > 0) {
      const cell = exitCells[Math.floor(Math.random() * exitCells.length)];
      objects.push({
        id: generateObjectId(),
        type: 'stairs-up',
        position: { x: cell.x, y: cell.y },
        alignment: 'center',
        scale: 1,
        rotation: 0
      });
    }
  }
  
  return objects;
}

// =============================================================================
// PHASE 3.7: WATER FEATURE GENERATION
// =============================================================================

/**
 * Select rooms to contain water based on waterChance.
 * Avoids entry/exit rooms.
 * @param {Array} rooms - All rooms
 * @param {number} waterChance - Probability (0-1) for each room to contain water
 * @param {number|null} entryRoomId - Entry room ID to exclude
 * @param {number|null} exitRoomId - Exit room ID to exclude
 * @returns {Array} Array of room IDs selected for water
 */
function selectWaterRooms(rooms: DungeonRoom[], waterChance: number, entryRoomId: number | null | undefined, exitRoomId: number | null | undefined): number[] {
  const waterRoomIds = [];

  for (const room of rooms) {
    // Skip entry/exit rooms
    if (room.id === entryRoomId || room.id === exitRoomId) continue;

    // Roll for water
    if (Math.random() < waterChance) {
      waterRoomIds.push(room.id);
    }
  }

  return waterRoomIds;
}

/**
 * Generate water cells for selected rooms.
 * Water is rendered as cells with a distinct blue color and reduced opacity.
 * @param {Array} rooms - All rooms
 * @param {Array} waterRoomIds - IDs of rooms to fill with water
 * @param {string} waterColor - Color for water cells
 * @param {number} waterOpacity - Opacity for water cells (0-1)
 * @returns {Array} Array of water cell objects {x, y, color, opacity}
 */
function generateWaterCells(rooms: DungeonRoom[], waterRoomIds: number[], waterColor: string, waterOpacity: number): DungeonCell[] {
  const waterCells = [];
  const waterRoomSet = new Set(waterRoomIds);

  for (const room of rooms) {
    if (!waterRoomSet.has(room.id)) continue;

    // Fill entire room with water
    for (let x = room.x; x < room.x + room.width; x++) {
      for (let y = room.y; y < room.y + room.height; y++) {
        if (isCellInRoom(x, y, room)) {
          waterCells.push({ x, y, color: waterColor, opacity: waterOpacity });
        }
      }
    }
  }

  return waterCells;
}

// =============================================================================
// PHASE 4: CELL GENERATION
// =============================================================================

function generateCells(rooms: DungeonRoom[], corridorCells: CorridorCell[], color = DEFAULT_FLOOR_COLOR): DungeonCell[] {
  const cellMap = new Map<string, DungeonCell>();

  // Add room cells (always full cells)
  for (const room of rooms) {
    for (let x = room.x; x < room.x + room.width; x++) {
      for (let y = room.y; y < room.y + room.height; y++) {
        if (isCellInRoom(x, y, room)) {
          cellMap.set(cellKey(x, y), { x, y, color });
        }
      }
    }
  }

  // Add corridor cells (may include segment cells from diagonals)
  for (const cell of corridorCells) {
    const key = cellKey(cell.x, cell.y);
    const existing = cellMap.get(key);

    if (!existing) {
      // No existing cell - add corridor cell as-is (may be segment or full)
      if (cell.segments) {
        cellMap.set(key, { x: cell.x, y: cell.y, color: cell.color != null && cell.color !== '' ? cell.color : color, segments: cell.segments });
      } else {
        cellMap.set(key, { x: cell.x, y: cell.y, color: cell.color != null && cell.color !== '' ? cell.color : color });
      }
    } else if (cell.segments && !existing.segments) {
      // Existing is full cell, corridor has segments - keep full cell (room wins)
      // No change needed
    } else if (!cell.segments && existing.segments) {
      // Corridor is full cell, existing has segments - upgrade to full cell
      cellMap.set(key, { x: cell.x, y: cell.y, color: existing.color });
    }
    // If both have segments or both are full, existing wins (first write wins)
  }

  return Array.from(cellMap.values());
}

// =============================================================================
// MAIN GENERATION FUNCTION
// =============================================================================

function generateDungeon(presetName = 'medium', color = DEFAULT_FLOOR_COLOR, configOverrides: Partial<DungeonConfig> & Record<string, unknown> = {}): DungeonResult {
  const baseConfig = DUNGEON_PRESETS[presetName] ?? DUNGEON_PRESETS.medium;
  
  // Apply style overrides if a style is specified
  let styleOverrides = {};
  if (configOverrides.style != null && configOverrides.style !== '' && DUNGEON_STYLES[configOverrides.style] != null) {
    styleOverrides = DUNGEON_STYLES[configOverrides.style].overrides;
  }
  
  // Merge: base preset <- style overrides <- user overrides
  // This allows user to tweak a style's defaults
  const config = { ...baseConfig, ...styleOverrides, ...configOverrides };

  // Generation colors: config overrides win over the positional color arg
  const floorColor = config.floorColor ?? color;
  const wallColor = config.wallColor ?? DEFAULT_WALL_COLOR;

  // Phase 1: Generate rooms
  const rooms = generateRooms(config);
  
  // Phase 2: Build connection graph (MST with optional loops)
  const connections = buildConnectionGraph(rooms, config.loopChance || 0);
  
  // Phase 3: Carve corridors
  const useWideCorridors = Math.random() < (config.wideCorridorChance || 0);
  const corridorWidth = useWideCorridors ? 2 : (config.corridorWidth || 1);
  const corridorStyle = config.corridorStyle || 'straight';
  const diagonalChance = config.diagonalCorridorChance ?? 0;

  // Use diagonal-aware carving if diagonal corridors are enabled
  let corridorResult;
  if (diagonalChance > 0 || corridorStyle === 'diagonal') {
    corridorResult = carveCorridorsWithDiagonals(connections, corridorWidth, rooms, corridorStyle, diagonalChance, floorColor);
  } else {
    corridorResult = carveCorridors(connections, corridorWidth, rooms, corridorStyle);
  }
  const corridorCells = corridorResult.cells;
  const corridorsByConnection = corridorResult.byConnection;

  // Build cell sets for door validation and opening width calculation
  const corridorCellSet = new Set(corridorCells.map(c => `${c.x},${c.y}`));

  // Track segment cells (diagonal corridor cells) - doors shouldn't be placed on these
  const segmentCellSet = new Set(
    corridorCells.filter(c => c.segments).map(c => `${c.x},${c.y}`)
  );

  // Build carved cell set (rooms + corridors) for opening width calculation
  const carvedCellSet = new Set(corridorCellSet);
  for (const room of rooms) {
    for (let x = room.x; x < room.x + room.width; x++) {
      for (let y = room.y; y < room.y + room.height; y++) {
        if (isCellInRoom(x, y, room)) {
          carvedCellSet.add(`${x},${y}`);
        }
      }
    }
  }

  // Phase 3a: Find door positions and wall edges
  const doorResult = findDoorPositions(
    corridorsByConnection,
    rooms,
    config.doorChance ?? 0.7,
    config.secretDoorChance ?? 0,
    carvedCellSet,
    corridorCellSet,
    segmentCellSet,
    wallColor
  );
  const doorPositions = doorResult.doorPositions;
  let doorObjects = generateDoorObjects(doorPositions);

  // Generate wall edges for ALL corridor cells adjacent to rooms (except where doors are)
  let wallEdges = generateAllRoomBoundaryEdges(rooms, corridorCellSet, doorPositions, wallColor);

  // Add secret doors to any rooms that ended up with no doors (emergent generation)
  // Calculate remaining secret door quota based on user's secretDoorChance
  const existingSecretDoorCount = doorObjects.filter(o => o.type === 'secret-door').length;
  const isolatedRoomCount = getIsolatedRooms(rooms, doorPositions).length;
  const totalDoorCount = doorObjects.length + isolatedRoomCount;
  const targetSecretDoorCount = Math.round(totalDoorCount * (config.secretDoorChance ?? 0));
  const remainingSecretQuota = Math.max(0, targetSecretDoorCount - existingSecretDoorCount);

  const isolatedRoomResult = addSecretDoorsToIsolatedRooms(
    rooms, doorPositions, wallEdges, corridorCellSet, remainingSecretQuota
  );
  wallEdges = isolatedRoomResult.updatedEdges;
  if (isolatedRoomResult.secretDoorObjects.length > 0) {
    doorObjects = [...doorObjects, ...isolatedRoomResult.secretDoorObjects];
  }

  // Phase 3b: Generate entry/exit stairs
  const { entry, exit } = findEntryExitRooms(rooms);
  const stairObjects = generateStairObjects(entry, exit);

  // Phase 3c: Generate water features
  const waterChance = config.waterChance ?? 0;
  const waterColor = config.waterColor ?? DEFAULT_WATER_COLOR;
  const waterOpacity = config.waterOpacity ?? DEFAULT_WATER_OPACITY;
  const waterRoomIds = selectWaterRooms(rooms, waterChance, entry?.id, exit?.id);
  const waterCells = generateWaterCells(rooms, waterRoomIds, waterColor, waterOpacity);

  // Combine all objects
  const objects = [...doorObjects, ...stairObjects];

  // Phase 4: Generate cells (floor first, then overlay water)
  const floorCells = generateCells(rooms, corridorCells, floorColor);

  // Merge water cells - water overlays floor cells
  const cellMap = new Map<string, DungeonCell>();
  for (const cell of floorCells) {
    cellMap.set(cellKey(cell.x, cell.y), cell);
  }
  for (const cell of waterCells) {
    cellMap.set(cellKey(cell.x, cell.y), cell);
  }
  const cells = Array.from(cellMap.values());

  // Count secret doors for metadata
  const secretDoorCount = doorObjects.filter(o => o.type === 'secret-door').length;

  return {
    cells,
    objects,
    edges: wallEdges,
    metadata: {
      rooms,
      connections: connections.map(([a, b]) => [a.id, b.id]),
      gridWidth: config.gridWidth,
      gridHeight: config.gridHeight,
      roomCount: rooms.length,
      doorCount: doorObjects.length,
      secretDoorCount,
      hasWideCorridors: useWideCorridors,
      hasDiagonalCorridors: corridorsByConnection.some(c => c.hasDiagonals === true),
      entryRoomId: entry?.id,
      exitRoomId: exit?.id,
      waterRoomIds,
      // Data for objectPlacer (dungeon stocking)
      corridorResult,
      doorPositions,
      style: config.style != null && config.style !== '' ? config.style : 'classic'
    }
  };
}

// =============================================================================
// EXPORTS
// =============================================================================

export { generateDungeon, getRoomCells, isCellInRoom, // Door/edge utilities (for testing)
  isAtCorridorIntersection, isCellAdjacentToRoomForOpening, calculateRoomOpeningWidth, generateWallEdgesForCells, generateAllRoomBoundaryEdges };
