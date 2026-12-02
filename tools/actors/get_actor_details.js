import { findActor } from '../helpers.js';
import { registerTool } from '../registry.js';

function getActorDetails(game, payload = {}) {
  const actor = findActor(game, payload.query);
  if (!actor) return { error: `Actor not found: ${payload.query}` };
  return {
    id: actor.id,
    name: actor.name,
    type: actor.type,
    img: actor.img,
    system: actor.system,
    items: actor.items.map((i) => ({
      id: i.id,
      name: i.name,
      type: i.type,
      activitiesCount:
        i.system?.activities?.size ??
        Object.keys(i.system?.activities || {}).length,
    })),
  };
}

registerTool('get_actor_details', getActorDetails);
