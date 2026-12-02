import { registerTool } from '../registry.js';

function getActiveScene(game) {
  const scene = game.scenes.active;
  if (!scene) return { error: 'No active scene found.' };
  return {
    id: scene.id,
    name: scene.name,
    width: scene.width,
    height: scene.height,
    gridSize: scene.grid?.size,
    gridDistance: scene.grid?.distance,
    gridUnits: scene.grid?.units,
    darkness: scene.environment?.darknessLevel ?? scene.darkness ?? 0,
    tokens: scene.tokens.map((t) => ({
      id: t.id,
      name: t.name,
      x: t.x,
      y: t.y,
      hidden: t.hidden,
      disposition: t.disposition,
      actorId: t.actorId,
    })),
  };
}

registerTool('get_active_scene', getActiveScene);
