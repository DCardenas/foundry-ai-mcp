import { registerTool } from '../registry.js';

function readJournal(game, payload = {}) {
  const q = (payload.query || '').toLowerCase();
  const journal =
    game.journal.get(payload.query) ||
    game.journal.find((j) => j.name.toLowerCase().includes(q));
  if (!journal) return { error: `Journal not found: ${payload.query}` };
  return {
    id: journal.id,
    name: journal.name,
    pages: journal.pages.map((p) => ({
      id: p.id,
      name: p.name,
      text: p.text?.content ?? '',
    })),
  };
}

registerTool('read_journal', readJournal);
