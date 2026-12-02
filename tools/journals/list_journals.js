import { registerTool } from '../registry.js';

function listJournals(game) {
  return {
    journals: game.journal.map((j) => ({
      id: j.id,
      name: j.name,
      pages: j.pages.map((p) => ({ id: p.id, name: p.name, type: p.type })),
    })),
  };
}

registerTool('list_journals', listJournals);
