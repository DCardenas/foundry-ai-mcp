import { serializeAc, serializeHp } from '../helpers.js';
import { registerTool } from '../registry.js';

function listActors(game, payload = {}) {
  const filterType = String(payload.type || '').trim().toLowerCase();
  const query = String(payload.query || '').trim().toLowerCase();
  const folderQuery = String(payload.folder || '').trim().toLowerCase();
  const limit = Math.min(200, Math.max(1, Number(payload.limit || 50)));

  const matched = game.actors.filter((a) => {
    if (filterType && a.type.toLowerCase() !== filterType) return false;
    if (folderQuery) {
      const fName = a.folder?.name?.toLowerCase() || '';
      if (fName !== folderQuery && !fName.includes(folderQuery)) return false;
    }
    if (query) {
      if (a.id.toLowerCase() !== query && !a.name.toLowerCase().includes(query)) {
        return false;
      }
    }
    return true;
  });

  const sliced = matched.slice(0, limit);
  const out = {
    count: sliced.length,
    actors: sliced.map((a) => {
      const entry = {
        id: a.id,
        name: a.name,
        type: a.type,
      };
      if (a.folder?.name) entry.folder = a.folder.name;
      const hp = serializeHp(a.system?.attributes?.hp);
      if (hp) entry.hp = hp;
      const ac = serializeAc(a.system?.attributes?.ac);
      if (ac !== null) entry.ac = ac;
      return entry;
    }),
  };
  if (matched.length > sliced.length) {
    out.totalMatches = matched.length;
    out.truncated = true;
  }
  return out;
}

registerTool('list_actors', listActors);
