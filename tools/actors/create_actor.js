import {
  ensureItemActivities,
  getOrCreateFolder,
  prepareItemDocumentData,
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
  return {
    id: actor.id,
    name: actor.name,
    type: actor.type,
    hp: actor.system?.attributes?.hp ?? null,
    ac: actor.system?.attributes?.ac ?? null,
    itemsCount: actor.items.size,
  };
}

registerTool('create_actor', createActor);
