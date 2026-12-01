import {
  ensureItemActivities,
  findActor,
  prepareItemDocumentData,
  uploadPortraitBase64,
} from './helpers.js';
import { registerTool } from './registry.js';

async function updateActor(game, payload = {}) {
  const actor = findActor(game, payload.query);
  if (!actor) return { error: `Actor not found: ${payload.query}` };

  const updateData = foundry.utils.deepClone(payload.updates || {});
  const deleteQueries = [
    ...(Array.isArray(payload.items_to_delete) ? payload.items_to_delete : []),
    ...(Array.isArray(updateData.items_to_delete)
      ? updateData.items_to_delete
      : []),
  ];
  delete updateData.items_to_delete;

  let uploadedPath = null;

  if (payload.image_base64) {
    const safeSlug = actor.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const filename =
      payload.image_filename || `${safeSlug || actor.id}-${Date.now()}.png`;
    uploadedPath = await uploadPortraitBase64(payload.image_base64, filename);
    updateData.img = uploadedPath;
    if (payload.update_token_image !== false) {
      updateData['prototypeToken.texture.src'] = uploadedPath;
    }
  }

  if (Object.keys(updateData).length > 0) {
    await actor.update(updateData);
  }

  if (uploadedPath && payload.update_token_image !== false && canvas.scene) {
    const sceneTokens = canvas.scene.tokens.filter(
      (t) => t.actorId === actor.id,
    );
    for (const tok of sceneTokens) {
      await tok.update({ 'texture.src': uploadedPath });
    }
  }

  if (deleteQueries.length > 0) {
    const idsToDelete = actor.items
      .filter((i) =>
        deleteQueries.some(
          (q) => i.id === q || i.name.toLowerCase() === String(q).toLowerCase(),
        ),
      )
      .map((i) => i.id);
    if (idsToDelete.length > 0) {
      await actor.deleteEmbeddedDocuments('Item', idsToDelete);
    }
  }

  let createdItems = [];
  if (
    Array.isArray(payload.items_to_create) &&
    payload.items_to_create.length > 0
  ) {
    const rawSpecs = payload.items_to_create;
    const prepared = rawSpecs.map(prepareItemDocumentData);
    const created = await actor.createEmbeddedDocuments('Item', prepared, {
      renderSheet: false,
    });
    for (let idx = 0; idx < created.length; idx++) {
      await ensureItemActivities(created[idx], rawSpecs[idx] || {});
    }
    createdItems = created.map((i) => ({
      id: i.id,
      name: i.name,
      type: i.type,
      activitiesCount:
        i.system?.activities?.size ??
        Object.keys(i.system?.activities || {}).length,
    }));
  }

  return {
    id: actor.id,
    name: actor.name,
    img: actor.img,
    uploadedPath,
    createdItems,
    hp: actor.system?.attributes?.hp ?? null,
    ac: actor.system?.attributes?.ac ?? null,
  };
}

registerTool('update_actor', updateActor);
