import {
  ensureItemActivities,
  getOrCreateFolder,
  prepareItemDocumentData,
  serializeAc,
  serializeHp,
} from '../helpers.js';
import { registerTool } from '../registry.js';

async function createActor(game, payload = {}) {
  const folderId = await getOrCreateFolder(game, payload.folder, 'Actor');
  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  const actorData = {
    name: payload.name,
    type: payload.type || 'npc',
    system: payload.system || {},
    items: rawItems.map(prepareItemDocumentData),
  };
  if (folderId) actorData.folder = folderId;

  const actor = await Actor.implementation.create(actorData, {
    renderSheet: false,
  });
  const createdDocs = Array.from(actor.items);
  for (let idx = 0; idx < createdDocs.length; idx++) {
    await ensureItemActivities(createdDocs[idx], rawItems[idx] || {});
  }

  const out = {
    id: actor.id,
    name: actor.name,
    type: actor.type,
    itemsCount: actor.items.size,
  };
  const hp = serializeHp(actor.system?.attributes?.hp);
  if (hp) out.hp = hp;
  const ac = serializeAc(actor.system?.attributes?.ac);
  if (ac !== null) out.ac = ac;
  return out;
}

registerTool('create_actor', createActor);
