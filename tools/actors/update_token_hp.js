import { registerTool } from '../registry.js';

async function updateTokenHp(game, payload = {}) {
  console.log(
    'ai-companion update_token_hp keys:',
    Object.keys(payload),
    payload,
  );
  const rawTarget =
    payload.query ?? payload.token_name_or_id ?? payload.actor_name_or_id;
  const query = String(rawTarget ?? '').trim();
  const clampedHp = Math.max(0, Number(payload.new_hp ?? payload.hp));

  // 1. Check tokens on the currently viewed scene first (handles both unlinked synthetic actors and linked tokens)
  const sceneTokens =
    (globalThis.canvas?.scene ?? game.scenes?.viewed)?.tokens?.contents ?? [];
  const tokenDoc =
    sceneTokens.find((t) => t.id === query) ||
    sceneTokens.find((t) => t.name.toLowerCase() === query.toLowerCase()) ||
    sceneTokens.find((t) => t.actor?.id === query) ||
    sceneTokens.find(
      (t) => t.actor?.name?.toLowerCase() === query.toLowerCase(),
    );

  if (tokenDoc?.actor) {
    const prevHp = tokenDoc.actor.system.attributes.hp.value;
    await tokenDoc.actor.update({
      'system.attributes.hp.value': clampedHp,
    });
    return {
      updated: true,
      targetType: tokenDoc.actorLink ? 'linked_token' : 'unlinked_token',
      tokenId: tokenDoc.id,
      tokenName: tokenDoc.name,
      actorId: tokenDoc.actor.id,
      previousHp: prevHp,
      currentHp: tokenDoc.actor.system.attributes.hp.value,
      maxHp: tokenDoc.actor.system.attributes.hp.max,
    };
  }

  // 2. Fallback to sidebar world actors if no matching token is on the active canvas
  const actor =
    game.actors.get(query) ||
    game.actors.find((a) => a.name.toLowerCase() === query.toLowerCase());

  if (!actor) {
    throw new Error(
      `No scene token or world actor found matching "${rawTarget}".`,
    );
  }

  const prevHp = actor.system.attributes.hp.value;
  await actor.update({ 'system.attributes.hp.value': clampedHp });
  return {
    updated: true,
    targetType: 'world_actor',
    actorId: actor.id,
    actorName: actor.name,
    previousHp: prevHp,
    currentHp: actor.system.attributes.hp.value,
    maxHp: actor.system.attributes.hp.max,
  };
}

registerTool('update_token_hp', updateTokenHp);
