import { findActor } from '../helpers.js';
import { registerTool } from '../registry.js';

async function updateActor(game, payload = {}) {
  const actor = findActor(game, payload.query);
  if (!actor) return { error: `Actor not found: ${payload.query}` };

  const updateData = foundry.utils.deepClone(payload.updates || {});
  if (typeof updateData !== 'object' || Object.keys(updateData).length === 0) {
    return { error: 'No fields provided in updates.' };
  }

  await actor.update(updateData);

  return {
    id: actor.id,
    name: actor.name,
    type: actor.type,
    hp: actor.system?.attributes?.hp ?? null,
    ac: actor.system?.attributes?.ac ?? null,
    currency: actor.system?.currency ?? null,
  };
}

registerTool('update_actor', updateActor);
