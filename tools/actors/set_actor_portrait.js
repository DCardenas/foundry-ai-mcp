import { resolveFaTokenPaths } from '../fa_helpers.js';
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

  // If imagePath matches an FA Nexus cloud token path, download it locally first
  let downloadedFa = false;
  if (!payload.image_base64) {
    const faRes = await resolveFaTokenPaths(game, imagePath, 1);
    if (faRes.paths?.[0]) {
      imagePath = faRes.paths[0];
      downloadedFa = faRes.downloadedCount > 0;
    } else if (faRes.warning) {
      return { error: faRes.warning };
    }
  }

  const updateTokenImage = payload.update_token_image !== false;
  const updateData = { img: imagePath };
  if (updateTokenImage) {
    updateData['prototypeToken.texture.src'] = imagePath;
    if (actor.prototypeToken?.ring?.enabled) {
      updateData['prototypeToken.ring.subject.texture'] = imagePath;
    }
  }

  await actor.update(updateData);

  let updatedSceneTokens = 0;
  const viewedScene = globalThis.canvas?.scene ?? game.scenes?.viewed;
  if (updateTokenImage && viewedScene) {
    const sceneTokens = viewedScene.tokens.filter(
      (t) => t.actorId === actor.id,
    );
    for (const tok of sceneTokens) {
      const tokUpdate = { 'texture.src': imagePath };
      if (tok.ring?.enabled) {
        tokUpdate['ring.subject.texture'] = imagePath;
      }
      await tok.update(tokUpdate);
      updatedSceneTokens++;
    }
  }

  return {
    id: actor.id,
    name: actor.name,
    img: actor.img,
    imagePath,
    ...(downloadedFa ? { downloadedFromFaNexus: true } : {}),
    updatedPrototypeToken: updateTokenImage,
    updatedSceneTokens,
  };
}

registerTool('set_actor_portrait', setActorPortrait);
