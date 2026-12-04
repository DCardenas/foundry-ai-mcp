import { findScene } from '../helpers.js';
import { registerTool } from '../registry.js';
import {
  buildSceneSpatialModel,
  cellToLabel,
  renderAsciiMap,
  worldToCellLabel,
} from '../spatial_helpers.js';

function analyzeSceneLayout(game, payload = {}) {
  const rawQuery = String(payload.query ?? '').trim();
  let scene = findScene(game, rawQuery, true);
  if (!scene && !rawQuery) {
    scene = Array.from(game.scenes || [])[0] || null;
  }
  if (!scene) {
    return {
      error: rawQuery
        ? `Scene not found: ${rawQuery}`
        : 'No scenes exist in this Foundry VTT world.',
    };
  }

  const maxRooms = Math.max(1, Math.min(40, Number(payload.max_rooms || 20)));
  const includeAscii = payload.include_ascii_map !== false;

  const model = buildSceneSpatialModel(scene);
  const { bounds } = model;

  const projectedRooms = model.rooms.slice(0, maxRooms).map((r) => {
    const entry = {
      id: r.id,
      cells: r.cellsCount,
      bounds: r.bounds,
      center: r.center,
      centerCell: worldToCellLabel(bounds, r.center.x + bounds.gridSize / 2, r.center.y + bounds.gridSize / 2),
      lit: r.lit,
      openSpots: r.sampleOpenSpots,
    };
    if (r.label) entry.label = r.label;
    if (r.tokens.length > 0) entry.tokens = r.tokens;
    if (r.regions?.length > 0) entry.regions = r.regions;
    if (r.notes.length > 0) entry.notes = r.notes;
    if (r.drawings.length > 0) entry.drawings = r.drawings;
    if (r.doors.length > 0) entry.doors = r.doors;
    return entry;
  });

  const projectedRegions = (model.regions || []).map((reg) => {
    const entry = {
      id: reg.id,
      name: reg.name,
      cells: reg.cellsCount,
      bounds: reg.bounds,
      center: reg.center,
      centerCell: worldToCellLabel(bounds, reg.center.x + bounds.gridSize / 2, reg.center.y + bounds.gridSize / 2),
      openSpots: reg.sampleOpenSpots,
    };
    if (reg.elevation) entry.elevation = reg.elevation;
    if (reg.color) entry.color = reg.color;
    if (reg.tokens.length > 0) entry.tokens = reg.tokens;
    if (reg.rooms.length > 0) entry.rooms = reg.rooms;
    if (reg.behaviors.length > 0) entry.behaviors = reg.behaviors;
    return entry;
  });

  const tokens = Array.from(scene.tokens || []).map((t) => {
    const cx = Number(t.x) + (Number(t.width || 1) * bounds.gridSize) / 2;
    const cy = Number(t.y) + (Number(t.height || 1) * bounds.gridSize) / 2;
    const hitRegions = model.regionsAtPoint ? model.regionsAtPoint(cx, cy).map((r) => r.name) : [];
    const entry = {
      id: t.id,
      name: t.name,
      x: Math.round(Number(t.x)),
      y: Math.round(Number(t.y)),
      cell: worldToCellLabel(bounds, cx, cy),
      room: model.roomAtPoint(cx, cy),
    };
    if (hitRegions.length > 0) entry.regions = hitRegions;
    if (t.width && t.width !== 1) entry.width = t.width;
    if (t.height && t.height !== 1) entry.height = t.height;
    if (t.hidden) entry.hidden = true;
    if (t.disposition !== undefined && t.disposition !== 0) {
      entry.disposition = t.disposition;
    }
    return entry;
  });

  const out = {
    sceneId: scene.id,
    sceneName: scene.name,
    playableBounds: {
      x: bounds.sceneX,
      y: bounds.sceneY,
      width: bounds.sceneWidth,
      height: bounds.sceneHeight,
      cols: bounds.cols,
      rows: bounds.rows,
      gridRange: `A1:${cellToLabel(bounds.cols - 1, bounds.rows - 1)}`,
    },
    grid: {
      size: bounds.gridSize,
      distance: bounds.gridDistance,
      units: bounds.gridUnits,
    },
    darkness: scene.environment?.darknessLevel ?? scene.darkness ?? 0,
    globalLight: Boolean(
      scene.environment?.globalLight?.enabled ?? scene.globalLight,
    ),
    wallCount: model.walls.length,
    totalRooms: model.rooms.length,
    rooms: projectedRooms,
    tokens,
  };

  if (projectedRegions.length > 0) {
    out.regions = projectedRegions;
  }

  const namedTiles = (model.tiles || []).filter((t) => t.hasReadableLabel).slice(0, 40);
  if (namedTiles.length > 0) {
    out.tiles = namedTiles.map((t) => {
      const entry = {
        id: t.id,
        label: t.label,
        cell: t.cell,
        bounds: t.bounds,
        center: t.center,
      };
      if (t.overhead) entry.overhead = true;
      if (t.elevation) entry.elevation = t.elevation;
      return entry;
    });
  }

  if (model.rooms.length <= 1) {
    // On open / wall-less maps, expose named quadrant anchor coordinates for convenience
    const { sceneX, sceneY, sceneWidth, sceneHeight, gridSize } = bounds;
    const snap = (v, origin) =>
      origin + Math.floor((v - origin) / gridSize) * gridSize;
    out.quadrants = {
      nw: { x: snap(sceneX + sceneWidth * 0.2, sceneX), y: snap(sceneY + sceneHeight * 0.2, sceneY) },
      n: { x: snap(sceneX + sceneWidth * 0.5, sceneX), y: snap(sceneY + sceneHeight * 0.2, sceneY) },
      ne: { x: snap(sceneX + sceneWidth * 0.8, sceneX), y: snap(sceneY + sceneHeight * 0.2, sceneY) },
      w: { x: snap(sceneX + sceneWidth * 0.2, sceneX), y: snap(sceneY + sceneHeight * 0.5, sceneY) },
      center: { x: snap(sceneX + sceneWidth * 0.5, sceneX), y: snap(sceneY + sceneHeight * 0.5, sceneY) },
      e: { x: snap(sceneX + sceneWidth * 0.8, sceneX), y: snap(sceneY + sceneHeight * 0.5, sceneY) },
      sw: { x: snap(sceneX + sceneWidth * 0.2, sceneX), y: snap(sceneY + sceneHeight * 0.8, sceneY) },
      s: { x: snap(sceneX + sceneWidth * 0.5, sceneX), y: snap(sceneY + sceneHeight * 0.8, sceneY) },
      se: { x: snap(sceneX + sceneWidth * 0.8, sceneX), y: snap(sceneY + sceneHeight * 0.8, sceneY) },
    };
  }

  if (includeAscii) {
    out.asciiMap = renderAsciiMap(scene, model);
  }

  return out;
}

registerTool('analyze_scene_layout', analyzeSceneLayout);
