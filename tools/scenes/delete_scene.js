import { findScene } from '../helpers.js';
import { registerTool } from '../registry.js';

async function deleteScene(game, payload = {}) {
  const rawQuery = String(payload.query ?? '').trim();
  if (!rawQuery) {
    return { error: 'scene_name_or_id is required to delete a scene.' };
  }

  const scene = findScene(game, rawQuery, false);
  if (!scene) {
    return { error: `Scene not found: ${rawQuery}` };
  }

  if (scene.active && !payload.allow_active) {
    return {
      error: `Scene "${scene.name}" is currently active. Activate another scene first with update_scene(..., activate=True) or pass allow_active=True.`,
    };
  }

  const deletedId = scene.id;
  const deletedName = scene.name;
  await scene.delete();

  return {
    deleted: true,
    id: deletedId,
    name: deletedName,
  };
}

registerTool('delete_scene', deleteScene);
