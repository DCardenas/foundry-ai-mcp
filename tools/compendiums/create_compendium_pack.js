import {
  getOrCreateFolder,
  normalizeCompendiumDocType,
  normalizeCompendiumOwnership,
  serializeCompendiumPack,
  slugifyCompendiumName,
} from '../helpers.js';
import { registerTool } from '../registry.js';

async function createCompendiumPack(game, payload = {}) {
  const label = String(payload.label || '').trim();
  if (!label) {
    return { error: 'Compendium label is required.' };
  }

  const rawType = payload.doc_type || 'Item';
  const docType = normalizeCompendiumDocType(rawType);
  if (!docType) {
    return {
      error: `Unsupported compendium document_type "${rawType}". Supported types: Actor, Item, JournalEntry, RollTable, Scene, Macro, Playlist, Cards, Adventure.`,
    };
  }

  const slug = slugifyCompendiumName(payload.name || label);
  if (!slug) {
    return {
      error:
        'Could not derive a valid machine slug for compendium name. Provide an alphanumeric name or label.',
    };
  }

  const existing = game.packs.get(`world.${slug}`);
  if (existing) {
    return {
      error: `A world compendium pack with ID "world.${slug}" already exists ("${existing.metadata?.label ?? slug}").`,
    };
  }

  let normalizedOwnership = null;
  if (payload.ownership && Object.keys(payload.ownership).length > 0) {
    try {
      normalizedOwnership = normalizeCompendiumOwnership(payload.ownership);
    } catch (err) {
      return { error: err.message || String(err) };
    }
  }

  const CompendiumCls =
    foundry.documents?.collections?.CompendiumCollection ??
    CompendiumCollection;

  const metadata = {
    name: slug,
    label,
    type: docType,
    packageType: 'world',
  };

  if (
    payload.system_specific !== false &&
    (docType === 'Actor' || docType === 'Item') &&
    game.system?.id
  ) {
    metadata.system = game.system.id;
  }

  const pack = await CompendiumCls.createCompendium(metadata);

  if (Boolean(pack.locked)) {
    await pack.configure({ locked: false });
  }

  if (payload.folder) {
    const folderId = await getOrCreateFolder(
      game,
      payload.folder,
      'Compendium',
    );
    if (folderId && typeof pack.setFolder === 'function') {
      await pack.setFolder(folderId);
    }
  }

  if (normalizedOwnership) {
    const mergedOwnership = normalizeCompendiumOwnership(
      normalizedOwnership,
      pack.ownership || {},
    );
    await pack.configure({ ownership: mergedOwnership });
  }

  const targetLocked = Boolean(payload.locked);
  if (Boolean(pack.locked) !== targetLocked) {
    await pack.configure({ locked: targetLocked });
  }

  return {
    created: true,
    ...serializeCompendiumPack(pack),
  };
}

registerTool('create_compendium_pack', createCompendiumPack);
