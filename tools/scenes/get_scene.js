import {
  findScene,
  serializeSceneDetails,
  serializeSceneNote,
  serializeSceneRegion,
  serializeSceneSummary,
  serializeSceneToken,
} from '../helpers.js';
import { registerTool } from '../registry.js';

function getScene(game, payload = {}) {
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

  const rawInclude = Array.isArray(payload.include) ? payload.include : null;
  if (payload.include_elements) {
    return serializeSceneDetails(scene, null);
  }
  if (rawInclude && rawInclude.length > 0) {
    const includeSet = new Set(rawInclude.map((v) => String(v).trim().toLowerCase()));
    return serializeSceneDetails(scene, includeSet);
  }

  const out = {
    ...serializeSceneSummary(scene),
    tokens: (scene.tokens ?? []).map(serializeSceneToken),
  };
  if ((scene.notes?.size ?? 0) > 0) {
    out.notes = (scene.notes ?? []).map(serializeSceneNote);
  }
  if ((scene.regions?.size ?? 0) > 0) {
    out.regions = (scene.regions ?? []).map((r) => serializeSceneRegion(r, false));
  }
  return out;
}

registerTool('get_scene', getScene);
