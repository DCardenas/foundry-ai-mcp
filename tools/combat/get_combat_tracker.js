import { registerTool } from '../registry.js';

function getCombatTracker(game) {
  const combat = game.combat;
  if (!combat) return { active: false, message: 'No active combat encounter.' };
  return {
    active: true,
    round: combat.round,
    turn: combat.turn,
    combatants: combat.combatants.map((c) => ({
      id: c.id,
      name: c.name,
      initiative: c.initiative,
      defeated: c.isDefeated,
      hidden: c.hidden,
      hp: c.actor?.system?.attributes?.hp ?? null,
    })),
  };
}

registerTool('get_combat_tracker', getCombatTracker);
