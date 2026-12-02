import {
  findActor,
  serializeAc,
  serializeCurrency,
  serializeHp,
} from '../helpers.js';
import { registerTool } from '../registry.js';

async function updateActor(game, payload = {}) {
  const actor = findActor(game, payload.query);
  if (!actor) return { error: `Actor not found: ${payload.query}` };

  const updateData = foundry.utils.deepClone(payload.updates || {});
  if (typeof updateData !== 'object' || Object.keys(updateData).length === 0) {
    return { error: 'No fields provided in updates.' };
  }

  await actor.update(updateData);

  const out = {
    id: actor.id,
    name: actor.name,
    type: actor.type,
  };
  const hp = serializeHp(actor.system?.attributes?.hp);
  if (hp) out.hp = hp;
  const ac = serializeAc(actor.system?.attributes?.ac);
  if (ac !== null) out.ac = ac;
  const currency = serializeCurrency(actor.system?.currency);
  if (currency) out.currency = currency;
  return out;
}

registerTool('update_actor', updateActor);
