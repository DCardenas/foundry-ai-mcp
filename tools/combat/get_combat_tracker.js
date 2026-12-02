import { serializeHp } from '../helpers.js';
import { registerTool } from '../registry.js';

function getCombatTracker(game) {
  const combat = game.combat;
  if (!combat) return { active: false };
  return {
    active: true,
    round: combat.round,
    turn: combat.turn,
    combatants: combat.combatants.map((c) => {
      const entry = {
        id: c.id,
        name: c.name,
        initiative: c.initiative,
      };
      if (c.isDefeated) entry.defeated = true;
      if (c.hidden) entry.hidden = true;
      const hp = serializeHp(c.actor?.system?.attributes?.hp);
      if (hp) entry.hp = hp;
      return entry;
    }),
  };
}

registerTool('get_combat_tracker', getCombatTracker);
