/**
 * objectTypes.ts
 *
 * Object type definitions for dungeon mapping.
 * Defines available object symbols and their categories.
 */

// Types defined in #types/objects/object.types.ts
interface ObjectType {
  id: string;
  symbol: string;
  label: string;
  category: string;
}

interface Category {
  id: string;
  label: string;
}

// ===========================================
// Constants
// ===========================================

const OBJECT_TYPES: readonly ObjectType[] = [
  // Navigation
  { id: 'entrance', symbol: '⬤', label: 'Entrance/exit', category: 'navigation' },
  { id: 'stairs-up', symbol: '▲', label: 'Stairs up', category: 'navigation' },
  { id: 'stairs-down', symbol: '▼', label: 'Stairs down', category: 'navigation' },
  { id: 'ladder', symbol: '☍', label: 'Ladder', category: 'navigation' },
  { id: 'door-vertical', symbol: '╏', label: 'Door (vertical)', category: 'navigation' },
  { id: 'door-horizontal', symbol: '╍', label: 'Door (horizontal)', category: 'navigation' },
  { id: 'secret-door', symbol: '≡', label: 'Secret door', category: 'navigation' },
  { id: 'portal', symbol: '⊛', label: 'Portal/teleport', category: 'navigation' },
  
  // Hazards
  { id: 'trap', symbol: '✱', label: 'Trap', category: 'hazards' },
  { id: 'hazard', symbol: '⚠', label: 'Hazard', category: 'hazards' },
  { id: 'pit', symbol: '◊', label: 'Pit', category: 'hazards' },
  { id: 'poison', symbol: '☠', label: 'Poison', category: 'hazards' },
  
  // Features
  { id: 'chest', symbol: '🪎', label: 'Chest/treasure', category: 'features' },
  { id: 'crate', symbol: '📦', label: 'Crate/barrel', category: 'features' },
  { id: 'sack', symbol: '💰', label: 'Sack/bag', category: 'features' },
  { id: 'altar', symbol: '⛧', label: 'Altar', category: 'features' },
  { id: 'coffin', symbol: '⚰', label: 'Coffin', category: 'features' },
  { id: 'statue', symbol: '♜', label: 'Statue', category: 'features' },
  { id: 'cage', symbol: '⛓', label: 'Chains/cage', category: 'features' },
  { id: 'book', symbol: '🕮', label: 'Book/shelf', category: 'features' },
  { id: 'table', symbol: '▭', label: 'Table', category: 'features' },
  { id: 'chair', symbol: '🪑', label: 'Chair', category: 'features' },
  { id: 'bed', symbol: '🛏', label: 'Bed', category: 'features' },
  { id: 'anvil', symbol: '⚒', label: 'Anvil/forge', category: 'features' },
  { id: 'cauldron', symbol: '⚗', label: 'Cauldron', category: 'features' },
  { id: 'fountain', symbol: '⛲', label: 'Fountain', category: 'features' },
  { id: 'lever', symbol: '⚡', label: 'Lever/switch', category: 'features' },
  { id: 'flower', symbol: '⚘', label: 'Flower', category: 'features' },
  { id: 'plant', symbol: '⊕', label: 'Plant', category: 'features' },
  { id: 'tree-dec', symbol: '🌳', label: 'Tree', category: 'features' },
  { id: 'tree-ev', symbol: '🌲', label: 'Tree', category: 'features' },
  { id: 'tree-lfls', symbol: '🪾', label: 'Tree', category: 'features' },
  
  // Encounters
  { id: 'monster', symbol: '♅', label: 'Monster/enemy', category: 'encounters' },
  { id: 'boss', symbol: '♛', label: 'Boss', category: 'encounters' },
  { id: 'boss-alt', symbol: '💀', label: 'Boss (alt)', category: 'encounters' },
  { id: 'npc', symbol: '☺', label: 'NPC', category: 'encounters' },
  { id: 'npc-alt', symbol: '🧝', label: 'NPC', category: 'encounters' },
  { id: 'guard', symbol: '⚔', label: 'Guard', category: 'encounters' },
  
  // Markers
  { id: 'poi', symbol: '◉', label: 'Point of interest', category: 'markers' },
  { id: 'flag', symbol: '⚑', label: 'Note/flag', category: 'markers' }
] as const;

const CATEGORIES: readonly Category[] = [
  { id: 'navigation', label: 'Navigation' },
  { id: 'hazards', label: 'Hazards' },
  { id: 'features', label: 'Features' },
  { id: 'encounters', label: 'Encounters' },
  { id: 'markers', label: 'Markers' }
] as const;

// ===========================================
// Exports
// ===========================================

export { OBJECT_TYPES, CATEGORIES };