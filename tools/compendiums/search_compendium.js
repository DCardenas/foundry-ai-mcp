import { findCompendiumPack, normalizeCompendiumDocType } from '../helpers.js';
import { registerTool } from '../registry.js';

async function searchCompendium(game, payload = {}) {
  const q = (payload.query || '').toLowerCase();
  const rawType = String(payload.doc_type || '').trim();
  const docType = (
    normalizeCompendiumDocType(rawType) || rawType
  ).toLowerCase();
  const limit = Math.min(100, Math.max(1, Number(payload.limit || 15)));
  const matches = [];

  let targetPacks = game.packs;
  if (payload.pack_id) {
    const singlePack = findCompendiumPack(game, payload.pack_id);
    if (!singlePack) {
      return { error: `Compendium pack not found: ${payload.pack_id}` };
    }
    targetPacks = [singlePack];
  }

  for (const pack of targetPacks) {
    if (docType && pack.documentName.toLowerCase() !== docType) continue;
    const index = await pack.getIndex();
    for (const entry of index) {
      if (!q || (entry.name || '').toLowerCase().includes(q)) {
        matches.push({
          packId: pack.collection,
          packLabel: pack.metadata.label,
          documentType: pack.documentName,
          documentId: entry._id,
          name: entry.name,
          type: entry.type ?? null,
        });
        if (matches.length >= limit) break;
      }
    }
    if (matches.length >= limit) break;
  }
  return { results: matches };
}

registerTool('search_compendium', searchCompendium);
