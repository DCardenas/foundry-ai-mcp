import { findScene, serializeSceneDetails } from '../helpers.js';
import { registerTool } from '../registry.js';

function getSceneDetails(game, payload = {}) {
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
  return serializeSceneDetails(scene);
}

registerTool('get_scene_details', getSceneDetails);
