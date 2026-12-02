import { registerTool } from '../registry.js';

function listActors(game, payload = {}) {
  const filterType = (payload.type || '').toLowerCase();
  return {
    actors: game.actors
      .filter((a) => !filterType || a.type.toLowerCase() === filterType)
      .map((a) => ({
        id: a.id,
        name: a.name,
        type: a.type,
        hp: a.system?.attributes?.hp ?? null,
      })),
  };
}

registerTool('list_actors', listActors);
