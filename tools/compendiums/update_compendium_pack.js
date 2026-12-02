import {
  findCompendiumPack,
  getOrCreateFolder,
  normalizeCompendiumOwnership,
  serializeCompendiumPack,
} from '../helpers.js';
import { registerTool } from '../registry.js';

async function updateCompendiumPack(game, payload = {}) {
  const pack = findCompendiumPack(game, payload.pack_id);
  if (!pack) {
    return { error: `Compendium pack not found: ${payload.pack_id}` };
  }

  const hasLockedChange = typeof payload.locked === 'boolean';
  const hasFolderSet =
    typeof payload.folder === 'string' && payload.folder.trim().length > 0;
  const hasFolderClear = Boolean(payload.clear_folder);
  const hasOwnership =
    payload.ownership &&
    typeof payload.ownership === 'object' &&
    Object.keys(payload.ownership).length > 0;

  if (!hasLockedChange && !hasFolderSet && !hasFolderClear && !hasOwnership) {
    return {
      error:
        'No pack configuration changes provided. Specify at least one of: locked, folder_name, clear_folder, or ownership.',
    };
  }

  let normalizedOwnership = null;
  if (hasOwnership) {
    try {
      normalizedOwnership = normalizeCompendiumOwnership(
        payload.ownership,
        pack.ownership || {},
      );
    } catch (err) {
      return { error: err.message || String(err) };
    }
  }

  if (hasLockedChange && payload.locked === false && pack.locked) {
    await pack.configure({ locked: false });
  }

  if (hasFolderClear) {
    if (typeof pack.setFolder === 'function') {
      await pack.setFolder(null);
    }
  } else if (hasFolderSet) {
    const folderId = await getOrCreateFolder(
      game,
      payload.folder.trim(),
      'Compendium',
    );
    if (folderId && typeof pack.setFolder === 'function') {
      await pack.setFolder(folderId);
    }
  }

  if (normalizedOwnership) {
    await pack.configure({ ownership: normalizedOwnership });
  }

  if (hasLockedChange && payload.locked === true && !pack.locked) {
    await pack.configure({ locked: true });
  }

  return {
    updated: true,
    ...serializeCompendiumPack(pack),
  };
}

registerTool('update_compendium_pack', updateCompendiumPack);
