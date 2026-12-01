import { registerTool } from './registry.js';

async function searchCompendium(game, payload = {}) {
  const q = (payload.query || '').toLowerCase();
  const docType = (payload.doc_type || '').toLowerCase();
  const limit = Math.min(50, Math.max(1, Number(payload.limit || 15)));
  const matches = [];

  for (const pack of game.packs) {
    if (docType && pack.documentName.toLowerCase() !== docType) continue;
    const index = await pack.getIndex();
    for (const entry of index) {
      if (!q || entry.name.toLowerCase().includes(q)) {
        matches.push({
          packId: pack.collection,
          packLabel: pack.metadata.label,
          documentType: pack.documentName,
          documentId: entry._id,
          name: entry.name,
        });
        if (matches.length >= limit) break;
      }
    }
    if (matches.length >= limit) break;
  }
  return { results: matches };
}

registerTool('search_compendium', searchCompendium);
