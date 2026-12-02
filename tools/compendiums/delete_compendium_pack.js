import { findCompendiumPack } from '../helpers.js';
import { registerTool } from '../registry.js';

async function deleteCompendiumPack(game, payload = {}) {
  const pack = findCompendiumPack(game, payload.pack_id);
  if (!pack) {
    return { error: `Compendium pack not found: ${payload.pack_id}` };
  }

  if (pack.metadata?.packageType !== 'world') {
    return {
      error: `Cannot delete compendium pack "${pack.collection}" because it belongs to ${pack.metadata?.packageType || 'a non-world package'} ("${pack.metadata?.packageName || ''}"). Only world-level compendium packs can be deleted.`,
    };
  }

  if (pack.locked) {
    return {
      error: `Compendium pack "${pack.metadata?.label ?? pack.collection}" (${pack.collection}) is locked. Unlock it first using update_compendium_pack with locked=false before deleting.`,
    };
  }

  const info = {
    deleted: true,
    packId: pack.collection,
    label: pack.metadata?.label ?? pack.title ?? null,
    documentType: pack.documentName,
  };

  await pack.deleteCompendium();
  return info;
}

registerTool('delete_compendium_pack', deleteCompendiumPack);
