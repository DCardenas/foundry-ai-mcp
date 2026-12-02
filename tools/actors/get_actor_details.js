import { findActor, serializeActorStatblock } from '../helpers.js';
import { registerTool } from '../registry.js';

function getActorDetails(game, payload = {}) {
  const actor = findActor(game, payload.query);
  if (!actor) return { error: `Actor not found: ${payload.query}` };
  const includeArr = Array.isArray(payload.include) ? payload.include : [];
  const includeSet = new Set(includeArr.map((v) => String(v).trim().toLowerCase()));
  return serializeActorStatblock(actor, includeSet);
}

registerTool('get_actor_details', getActorDetails);
