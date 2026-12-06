import { findScene } from '../helpers.js';
import { registerTool } from '../registry.js';

async function manageCombat(game, payload = {}) {
  const rawSceneQuery = String(payload.scene_query ?? '').trim();
  const actionType = payload.combat_action;

  if (actionType === 'create_encounter') {
    const scene = findScene(game, rawSceneQuery, true);
    if (!scene) {
      return {
        error: rawSceneQuery
          ? `Scene not found: ${rawSceneQuery}`
          : 'No viewed or active scene for encounter.',
      };
    }
    const combat = await Combat.implementation.create({
      scene: scene.id,
      active: true,
    });
    const queries = (payload.queries || []).map((q) => q.toLowerCase());
    const tokensToAdd = scene.tokens.filter((t) => {
      if (queries.length === 0) return true;
      return queries.some(
        (q) => t.id.toLowerCase() === q || t.name.toLowerCase().includes(q),
      );
    });

    if (tokensToAdd.length > 0) {
      await combat.createEmbeddedDocuments(
        'Combatant',
        tokensToAdd.map((t) => ({ tokenId: t.id, actorId: t.actorId })),
      );
    }
    if (payload.roll_npc !== false) {
      await combat.rollNPC();
    }
    return {
      combatId: combat.id,
      combatants: combat.combatants.map((c) => ({
        id: c.id,
        name: c.name,
        initiative: c.initiative,
      })),
    };
  }

  const combat = game.combat;
  if (!combat) return { error: 'No active combat encounter.' };

  if (actionType === 'add_combatants') {
    const scene = rawSceneQuery
      ? findScene(game, rawSceneQuery, false)
      : combat.scene || findScene(game, '', true);
    if (!scene) {
      return {
        error: rawSceneQuery
          ? `Scene not found: ${rawSceneQuery}`
          : 'No viewed or active scene.',
      };
    }
    const queries = (payload.queries || []).map((q) => q.toLowerCase());
    const existingTokenIds = new Set(combat.combatants.map((c) => c.tokenId));
    const tokensToAdd = scene.tokens.filter(
      (t) =>
        !existingTokenIds.has(t.id) &&
        queries.some(
          (q) => t.id.toLowerCase() === q || t.name.toLowerCase().includes(q),
        ),
    );
    await combat.createEmbeddedDocuments(
      'Combatant',
      tokensToAdd.map((t) => ({ tokenId: t.id, actorId: t.actorId })),
    );
    if (payload.roll_npc !== false) await combat.rollNPC();
    return {
      added: tokensToAdd.map((t) => t.name),
      totalCombatants: combat.combatants.size,
    };
  }

  if (actionType === 'roll_npc') {
    await combat.rollNPC();
    return {
      combatants: combat.combatants.map((c) => ({
        name: c.name,
        initiative: c.initiative,
      })),
    };
  }

  if (actionType === 'start_combat') {
    await combat.startCombat();
    return { started: true, round: combat.round, turn: combat.turn };
  }

  if (actionType === 'next_turn') {
    await combat.nextTurn();
    return {
      round: combat.round,
      turn: combat.turn,
      activeCombatant: combat.combatant?.name ?? null,
    };
  }

  if (actionType === 'end_combat') {
    await combat.delete();
    return { ended: true };
  }

  return { error: `Unknown combat action: ${actionType}` };
}

registerTool('manage_combat', manageCombat);
