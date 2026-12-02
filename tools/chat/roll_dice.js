import { registerTool } from '../registry.js';

async function rollDice(game, payload = {}) {
  const roll = await new Roll(payload.formula).evaluate();
  const whisper = payload.whisper_gm
    ? ChatMessage.getWhisperRecipients('GM').map((u) => u.id)
    : [];
  await roll.toMessage({
    flavor: payload.flavor || '',
    whisper,
  });
  return {
    formula: roll.formula,
    total: roll.total,
    result: roll.result,
  };
}

registerTool('roll_dice', rollDice);
