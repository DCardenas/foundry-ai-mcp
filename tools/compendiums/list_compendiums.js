import {
  normalizeCompendiumDocType,
  serializeCompendiumPack,
} from '../helpers.js';
import { registerTool } from '../registry.js';

async function listCompendiums(game, payload = {}) {
  const rawType = String(payload.doc_type || '').trim();
  const normalizedType = rawType
    ? normalizeCompendiumDocType(rawType) || rawType
    : '';
  const pkgTypeFilter = String(payload.package_type || '')
    .trim()
    .toLowerCase();

  const packs = [];
  for (const pack of game.packs) {
    if (
      normalizedType &&
      pack.documentName.toLowerCase() !== normalizedType.toLowerCase()
    ) {
      continue;
    }
    if (
      pkgTypeFilter &&
      (pack.metadata?.packageType || '').toLowerCase() !== pkgTypeFilter
    ) {
      continue;
    }

    const index = await pack.getIndex();
    packs.push({
      ...serializeCompendiumPack(pack),
      documentCount: index?.size ?? index?.length ?? 0,
    });
  }

  return { count: packs.length, packs };
}

registerTool('list_compendiums', listCompendiums);
