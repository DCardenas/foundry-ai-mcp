import { registerTool } from '../registry.js';

function listJournals(game, payload = {}) {
  const query = String(payload.query || '').trim().toLowerCase();
  const folderQuery = String(payload.folder || '').trim().toLowerCase();
  const includePages = Boolean(payload.include_pages || query);

  const matched = game.journal.filter((j) => {
    if (folderQuery) {
      const fName = j.folder?.name?.toLowerCase() || '';
      if (fName !== folderQuery && !fName.includes(folderQuery)) return false;
    }
    if (query) {
      const matchJournal =
        j.id.toLowerCase() === query || j.name.toLowerCase().includes(query);
      const matchPage = j.pages.some(
        (p) => p.id.toLowerCase() === query || p.name.toLowerCase().includes(query),
      );
      if (!matchJournal && !matchPage) return false;
    }
    return true;
  });

  return {
    count: matched.length,
    journals: matched.map((j) => {
      const entry = {
        id: j.id,
        name: j.name,
        pageCount: j.pages.size ?? j.pages.length ?? 0,
      };
      if (j.folder?.name) entry.folder = j.folder.name;
      if (includePages) {
        entry.pages = j.pages.map((p) => {
          const pe = { id: p.id, name: p.name };
          if (p.type && p.type !== 'text') pe.type = p.type;
          return pe;
        });
      }
      return entry;
    }),
  };
}

registerTool('list_journals', listJournals);
