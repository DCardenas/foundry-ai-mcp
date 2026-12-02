import {
  detectImageDimensions,
  getOrCreateFolder,
  normalizeGridType,
  prepareLightDocumentData,
  prepareNoteDocumentData,
  prepareWallDocumentData,
  refreshSceneThumbnail,
  serializeSceneSummary,
  uploadMapBase64,
} from '../helpers.js';
import { registerTool } from '../registry.js';

async function createScene(game, payload = {}) {
  const name = String(payload.name ?? '').trim();
  if (!name) return { error: 'Scene name cannot be empty.' };

  let bgSrc = String(payload.background_path || '').trim() || null;
  if (payload.background_base64) {
    const safeSlug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const filename =
      payload.background_filename || `${safeSlug || 'scene'}-${Date.now()}.png`;
    bgSrc = await uploadMapBase64(payload.background_base64, filename);
  }

  let width = Number(payload.width || 0);
  let height = Number(payload.height || 0);
  if ((width <= 0 || height <= 0) && bgSrc) {
    const detected = await detectImageDimensions(bgSrc);
    if (detected) {
      if (width <= 0) width = detected.width;
      if (height <= 0) height = detected.height;
    }
  }
  if (width <= 0) width = 4000;
  if (height <= 0) height = 3000;

  const padding =
    payload.padding !== undefined && payload.padding !== null
      ? Math.min(0.5, Math.max(0, Number(payload.padding)))
      : 0.25;

  const gridType = normalizeGridType(payload.grid_type) ?? 1;
  const gridSize = Math.max(20, Math.round(Number(payload.grid_size || 100)));
  const gridDistance = Number(payload.grid_distance || 5);
  const gridUnits = String(payload.grid_units || 'ft');
  const gridColor = String(payload.grid_color || '#000000');
  const gridAlpha =
    payload.grid_alpha !== undefined && payload.grid_alpha !== null
      ? Math.min(1, Math.max(0, Number(payload.grid_alpha)))
      : 0.2;

  const darkness =
    payload.darkness !== undefined && payload.darkness !== null
      ? Math.min(1, Math.max(0, Number(payload.darkness)))
      : 0;
  const tokenVision = payload.token_vision !== false;
  const fogExploration = payload.fog_exploration !== false;
  const globalLight = Boolean(payload.global_light);

  const hasV12Schema = Boolean(Scene.implementation?.schema?.fields?.environment);
  const folderId = await getOrCreateFolder(game, payload.folder, 'Scene');

  let walls = [];
  let lights = [];
  let notes = [];
  try {
    if (Array.isArray(payload.walls) && payload.walls.length > 0) {
      walls = payload.walls.map((w) => prepareWallDocumentData(w, false));
    }
    if (Array.isArray(payload.lights) && payload.lights.length > 0) {
      lights = payload.lights.map((l) => prepareLightDocumentData(l, false));
    }
    if (Array.isArray(payload.notes) && payload.notes.length > 0) {
      notes = payload.notes.map((n) => prepareNoteDocumentData(game, n, false));
    }
  } catch (err) {
    return { error: err.message || String(err) };
  }

  const sceneData = {
    name,
    navigation: payload.navigation !== false,
    width: Math.round(width),
    height: Math.round(height),
    padding,
    backgroundColor: payload.background_color || '#000000',
    background: {
      src: bgSrc,
      offsetX: Number(payload.background_offset_x || 0),
      offsetY: Number(payload.background_offset_y || 0),
    },
    grid: {
      type: gridType,
      size: gridSize,
      distance: gridDistance,
      units: gridUnits,
      color: gridColor,
      alpha: gridAlpha,
    },
    tokenVision,
    walls,
    lights,
    notes,
  };

  if (folderId) sceneData.folder = folderId;

  if (hasV12Schema) {
    sceneData.fog = { exploration: fogExploration };
    sceneData.environment = {
      darknessLevel: darkness,
      globalLight: { enabled: globalLight },
    };
  } else {
    sceneData.fogExploration = fogExploration;
    sceneData.darkness = darkness;
    sceneData.globalLight = globalLight;
  }

  if (payload.playlist_name) {
    const pq = String(payload.playlist_name).trim().toLowerCase();
    const pl =
      game.playlists.get(payload.playlist_name) ||
      game.playlists.find((p) => p.name?.toLowerCase() === pq) ||
      game.playlists.find((p) => p.name?.toLowerCase().includes(pq));
    if (pl) sceneData.playlist = pl.id;
  }

  if (payload.journal_name) {
    const jq = String(payload.journal_name).trim().toLowerCase();
    const journal =
      game.journal.get(payload.journal_name) ||
      game.journal.find((j) => j.name?.toLowerCase() === jq) ||
      game.journal.find((j) => j.name?.toLowerCase().includes(jq));
    if (journal) sceneData.journal = journal.id;
  }

  const scene = await Scene.implementation.create(sceneData, {
    renderSheet: false,
  });

  if (bgSrc) {
    await refreshSceneThumbnail(scene);
  }

  if (payload.activate) {
    await scene.activate();
  } else if (payload.view) {
    await scene.view();
  }

  return {
    created: true,
    ...serializeSceneSummary(scene),
  };
}

registerTool('create_scene', createScene);
