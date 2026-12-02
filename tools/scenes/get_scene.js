import {
  findScene,
  serializeSceneDetails,
  serializeSceneSummary,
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

  if (payload.include_elements) {
    return serializeSceneDetails(scene);
  }

  return {
    ...serializeSceneSummary(scene),
    tokens: (scene.tokens ?? []).map((t) => ({
      id: t.id,
      name: t.name,
      actorId: t.actorId ?? null,
      x: t.x,
      y: t.y,
      elevation: t.elevation ?? 0,
      hidden: Boolean(t.hidden),
      disposition: t.disposition ?? 0,
    })),
  };
}

registerTool('get_scene', getScene);
