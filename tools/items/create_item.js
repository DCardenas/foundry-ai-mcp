import {
  ensureItemActivities,
  findActor,
  getOrCreateFolder,
  prepareItemDocumentData,
} from '../helpers.js';
import { registerTool } from '../registry.js';

async function createItem(game, payload = {}) {
  const rawSpec = {
    name: payload.name,
    type: payload.type || 'equipment',
    system: payload.system || {},
  };
  const itemData = prepareItemDocumentData(rawSpec);

  if (payload.actor_query) {
    const actor = findActor(game, payload.actor_query);
    if (!actor)
      return { error: `Target actor not found: ${payload.actor_query}` };
    const [created] = await actor.createEmbeddedDocuments('Item', [itemData], {
      renderSheet: false,
    });
    await ensureItemActivities(created, rawSpec);
    return {
      location: 'actor',
      actorName: actor.name,
      id: created.id,
      name: created.name,
      type: created.type,
      activitiesCount:
        created.system?.activities?.size ??
        Object.keys(created.system?.activities || {}).length,
    };
  }

  const folderId = await getOrCreateFolder(game, payload.folder, 'Item');
  if (folderId) itemData.folder = folderId;
  const created = await Item.implementation.create(itemData, {
    renderSheet: false,
  });
  await ensureItemActivities(created, rawSpec);
  return {
    location: 'world',
    id: created.id,
    name: created.name,
    type: created.type,
    activitiesCount:
      created.system?.activities?.size ??
      Object.keys(created.system?.activities || {}).length,
  };
}

registerTool('create_item', createItem);
