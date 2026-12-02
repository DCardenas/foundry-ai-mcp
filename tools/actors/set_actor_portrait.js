import { findActor, uploadPortraitBase64 } from '../helpers.js';
import { registerTool } from '../registry.js';

async function setActorPortrait(game, payload = {}) {
  const actor = findActor(game, payload.query);
  if (!actor) return { error: `Actor not found: ${payload.query}` };

  let imagePath = payload.image_path || '';

  if (payload.image_base64) {
    const safeSlug = actor.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const filename =
      payload.image_filename || `${safeSlug || actor.id}-${Date.now()}.png`;
    imagePath = await uploadPortraitBase64(payload.image_base64, filename);
  }

  if (!imagePath) {
    return { error: 'No portrait image data or path provided.' };
  }

  const updateTokenImage = payload.update_token_image !== false;
  const updateData = { img: imagePath };
  if (updateTokenImage) {
    updateData['prototypeToken.texture.src'] = imagePath;
  }

  await actor.update(updateData);

  let updatedSceneTokens = 0;
  if (updateTokenImage && globalThis.canvas?.scene) {
    const sceneTokens = canvas.scene.tokens.filter(
      (t) => t.actorId === actor.id,
    );
    for (const tok of sceneTokens) {
      await tok.update({ 'texture.src': imagePath });
      updatedSceneTokens++;
    }
  }

  return {
    id: actor.id,
    name: actor.name,
    img: actor.img,
    imagePath,
    updatedPrototypeToken: updateTokenImage,
    updatedSceneTokens,
  };
}

registerTool('set_actor_portrait', setActorPortrait);
