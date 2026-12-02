import { registerTool } from '../registry.js';

async function createAndRollTable(game, payload = {}) {
  const items = payload.entries || [];
  if (items.length === 0)
    return { error: 'At least one table entry is required.' };

  const results = items.map((text, idx) => ({
    type: CONST.TABLE_RESULT_TYPES?.TEXT ?? 'text',
    text,
    weight: 1,
    range: [idx + 1, idx + 1],
  }));

  const table = await RollTable.implementation.create(
    {
      name: payload.name,
      description: payload.description || '',
      formula: payload.formula || `1d${items.length}`,
      results,
    },
    { renderSheet: false },
  );

  let drawn = null;
  if (payload.roll_now !== false) {
    const draw = await table.draw();
    drawn = draw.results.map((r) => r.text);
  }

  return {
    tableId: table.id,
    name: table.name,
    formula: table.formula,
    drawnResults: drawn,
  };
}

registerTool('create_and_roll_table', createAndRollTable);
