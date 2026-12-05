# MapCanvas Components

## Purpose

The main map component and its layer/overlay components. `MapCanvas` provides the contexts, owns the main canvas, and hosts the layers passed in as `children` (exposed as `MapCanvas.ObjectLayer`, `MapCanvas.DrawingLayer`, ...). `DungeonMapTracker.tsx` (root component) composes them.

## Files

```
MapCanvas.tsx               # Providers (MapSelection, ObjectLinking, EventHandler, MapState, MapOperations),
│                           #   main canvas + fog canvas, Coordinators (usePanZoomCoordinator + useEventCoordinator)
├── DrawingLayer.tsx          # Cell painting, erasing
├── ObjectLayer.tsx           # Placed objects (doors, traps, etc.); multi-select, linking, right-click menu, drag measure in hooks/objects
├── ObjectHoverTooltip.tsx    # Hovered-object label; sole useHoverState() subscriber (rendered by ObjectLayer)
├── TextLayer.tsx             # Text labels
├── FogOfWarLayer.tsx         # Fog tools
├── FreehandLayer.tsx         # Freehand curves (overlay canvas)
├── TerrainBrushLayer.tsx     # Terrain stroke brush (overlay canvas, hard-edge preview)
├── WallLayer.tsx             # Wall/path tool: composes hooks/walls (useWallTools, useWallOverlay, useWallToolSurface); geometry in drawing/wallEditGeometry.ts
├── OutlineLayer.tsx          # Polygon outlines, hex (overlay canvas)
├── RegionLayer.tsx           # Named regions, hex (overlay canvas)
├── TilePlacementLayer.tsx    # Tile placement tool
├── ShapeOverlayLayer.tsx     # Shape overlays: rectangles/circles, rotate
├── NotePinLayer.tsx          # Note link pins
├── PartyPinLayer.tsx         # Beacon: resolves shared settings once, one PartyPinInstance per pin
├── PartyPinInstance.tsx      # One Beacon: range query, ring overlay, controls card when selected
├── MeasurementLayer.tsx      # Measure tool, terrain picker, auto segment terrain (useTerrainSampling); travel times,
│                             #   weather, itinerary, departure window and day stretches from hooks/interactions/useRouteWeather;
│                             #   renders overlays/MeasurementDayRibbon (per-day route band) under MeasurementOverlay
├── RouteLayer.tsx            # Saved measurement routes (SVG, always visible)
├── WeatherLayer.tsx          # Weather tint, ground sheen and region badges per weather area (SVG, overlays/WeatherOverlay)
├── WeatherSkyLayer.tsx       # Animated weather Sky (overlay canvas, own rAF loop; engine in weather/sky, clips in weather/skyClip.ts)
├── MoodLayer.tsx             # Mood: hidden SVG <filter> (feColorMatrix) + screen-space vignette div; useMoodFilterStyle()
├── AreaSelectLayer.tsx       # Multi-select rectangle
├── HexCoordinateLayer.tsx    # Hex coordinates (hex only)
├── DiagonalFillOverlay.tsx   # Diagonal fill preview/handlers
├── ShapePreviewOverlay.tsx   # Shape tool preview
├── SegmentHoverOverlay.tsx   # Segment hover feedback
├── SegmentPickerOverlay.tsx  # Segment picker UI
├── LadderLevelOverlay.tsx    # Ladder level chips (L0..Lmax, click zooms to a rung), edit-level padlock, level readout
├── (components/overlays/LevelPickerPopup.tsx)  # Not in this folder: per-object Visible levels picker, opened from the selection toolbar
├── CardinalIndicators.tsx    # N/S/E/W indicators
├── RerollDungeonButton.tsx   # Dungeon generation reroll
└── viewportTransform.ts      # Pure world/screen viewport math shared by overlays (not a component)
```

"Beacon" in the UI is `PartyPin` in code.

## Key Patterns

### Layers

Each layer reads shared state from context (`useMapState()`, `useMapSelection()`, ...), uses the geometry abstraction (never assume grid vs hex), and registers its pointer handlers with `useLayerHandlers(name, handlers, { enabled })` (see `hooks/CLAUDE.md`). Layers do not attach their own canvas pointer listeners; `useEventCoordinator` routes events.

Layers do NOT read `MapSettingsContext`: that provider exists only inside the per-map settings modal. Per-map data comes from `mapData`/`useMapState()`; global preferences from `getSetting()` (`core/settingsAccessor`).

### Overlay vs Layer

- **Layers**: tool behavior plus content.
- **Overlays**: interaction feedback (hover, previews).

### Canvas Rendering

- Committed content is drawn by `useCanvasRenderer` onto the main canvas; do not draw map content to it from layers.
- Layers that need live feedback own a private overlay `<canvas>` through `useOverlayCanvas` (hooks/canvas): Freehand, TerrainBrush, Wall, Outline, Region, WeatherSky. WeatherSky is the only layer with a continuous animation loop: it pauses when hidden, offscreen (IntersectionObserver) or in a hidden document, draws one still frame under reduced motion, and re-projects its clips only on view/fog/area changes. Do not hand-roll the create/size/remove lifecycle. `MapCanvas` also owns the fog blur canvas.
- Pan/zoom goes through `useViewController` (live state off the Preact path; commit at gesture end), driven by `usePanZoomCoordinator`. Anything positioned in screen space must follow live ticks: `useLiveOverlayRedraw` for overlay canvases, `useLiveOverlayTransform` for SVG groups (RouteLayer, MeasurementOverlay, MeasurementDayRibbon, PartyPinOverlay, WeatherOverlay). See "Live Pan/Zoom" in `hooks/CLAUDE.md`.

### Weather layers

- `WeatherLayer` (static SVG: tint, ground sheen, badges, textures when the Sky is off) and `WeatherSkyLayer` (animated canvas) share ONE set of area outlines from `hooks/canvas/useWeatherShapes` (cached per geometry instance; painted cells keyed by count + bounding box, and only when the whole-map area follows them). The Sky filters to the areas it animates; never trace outlines in a layer.
- Gates come from the store: `store.hasWeather`, `store.animate` (the map's "Animate weather", inherited by sub-hex levels), `store.ground(zone, day)`. Do not read `mapData.weatherAnimate` directly.
- Hour rule: with no view hour the Sky shows the DAY (daily report; precipitation animates whenever the day has any). Only a chosen hour reads the hourly report and its `precipitation.active` window.
- Fog: shapes drop fogged cells; badges need the anchor unfogged and >= 50% revealed; the compass and the measure tool ask `useWeatherFog()` (fogged cells are unknown weather). Nothing weather-related may reveal a fogged cell.
- Region name plates are drawn on the main canvas UNDER both weather surfaces: `WeatherOverlay` masks them out of the tint/sheen, `WeatherSkyLayer` clears them out of every frame (`regionLabelSpots`/`regionLabelPlateSize` in `weather/skyCells.ts` mirror the region renderer's label rule and plate size).
- Export does not include weather: `exportOperations` re-renders the map into a fresh canvas with `renderCanvas`, which never sees the Sky canvas or the SVG overlay. Picture-frame mode is a live view, so weather shows there under the same visibility toggle as on the canvas.

### Mood layer

- The store is `useMoodStore()` (`context/MoodContext.tsx`, mounted in `DungeonMapTracker.tsx` beside `WeatherProvider`). Never read `mapData.mood` directly: sub-hex levels inherit, and the panel previews through the live mood.
- `MoodLayer` owns the one `<filter id={store.filterId}>` per map. Anything that shows map content outside MapCanvas's filtered content group takes the filter itself with `style.filter = useMoodFilterStyle()` (the weather SVG's tint group does; its badges stay unfiltered); the hook returns undefined while the mood is None or switched off, so an idle map has no filter. Interaction feedback (selection, handles, hover, measure, routes, Beacons) must stay unfiltered.
- Live values (`subscribeLive`) are written into the matrix `values` and the vignette background imperatively; do not turn them into Preact state, or every slider tick re-renders. The on/off crossfade is a 200ms rAF lerp to the identity matrix plus a CSS opacity transition (`scss/_mood-canvas.scss`), instant under reduced motion.
- The vignette is screen-space: it spans the viewport element, outside the panned/zoomed content.
- Export does not see the live filter: `exportOperations` applies the same matrix per pixel and draws the vignette itself (`mood/moodMatrix.ts`, `mood/moodVignette.ts`).

## Context Dependencies

Layers consume `MapContext` (state + operations), `MapSelectionContext`, `ObjectLinkingContext`, `EventHandlerContext`. `MapCanvas.tsx` is the provider for all of them (`MapSelectionProvider` and `ObjectLinkingProvider` wrap `MapCanvasContent`).

## Adding a New Layer

1. Create `NewLayer.tsx` following an existing layer of similar kind.
2. Use `useMapState()` for geometry and map data; handle grid and hex via `geometry.*`.
3. Register handlers with `useLayerHandlers`; add the layer name/handler type in `types/hooks/eventCoordinator.types.ts` and routing in `useEventCoordinator` if it owns a tool.
4. If it draws on screen-space overlays, subscribe to the ViewController (above).
5. Add to the layer composition (`MapCanvas.NewLayer` attachment in `MapCanvas.tsx`, rendered by `DungeonMapTracker.tsx`).
6. Mind z-order (fog on top, drawing on the bottom).

## Gotchas

- **DOM**: prefer refs from context; overlay canvases are created and removed by `useOverlayCanvas` (`activeWindow.createEl`, removed on unmount).
- **Don't store derived state**; compute from context values.
- **Don't assume pixel coordinates**; use `geometry.cellToPixel`/`pixelToCell` and `viewController.getLive()`.
- **Touch**: all interactions must work on iPad.
- **Size**: `ObjectLayer`, `RegionLayer`, `OutlineLayer` are large; extract sub-hooks rather than growing them.
