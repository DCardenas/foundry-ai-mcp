import {
  findCompendiumPack,
  getOrCreateFolder,
  normalizeCompendiumDocType,
  normalizeCompendiumOwnership,
  serializeCompendiumPack,
  slugifyCompendiumName,
} from '../helpers.js';
import { registerTool } from '../registry.js';

async function manageCompendiumPack(game, payload = {}) {
  const action = String(payload.action || '').trim().toLowerCase();
  const target = String(payload.pack_id_or_label || payload.pack_id || payload.label || '').trim();

  if (action === 'create') {
    if (!target) {
      return { error: 'pack_id_or_label (display label) is required to create a pack.' };
    }

    const rawType = payload.doc_type || 'Item';
    const docType = normalizeCompendiumDocType(rawType);
    if (!docType) {
      return {
        error: `Unsupported compendium document_type "${rawType}". Supported types: Actor, Item, JournalEntry, RollTable, Scene, Macro, Playlist, Cards, Adventure.`,
      };
    }

    const strippedTarget = target.replace(/^world\./i, '');
    const slug = slugifyCompendiumName(payload.slug || payload.name || strippedTarget);
    if (!slug) {
      return {
        error:
          'Could not derive a valid machine slug for compendium name. Provide an alphanumeric label or slug.',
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
      label: target,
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
      ...serializeCompendiumPack(pack, { includeOwnership: Boolean(normalizedOwnership) }),
    };
  }

  if (action === 'update') {
    const pack = findCompendiumPack(game, target);
    if (!pack) {
      return { error: `Compendium pack not found: ${target}` };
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
      ...serializeCompendiumPack(pack, { includeOwnership: Boolean(normalizedOwnership) }),
    };
  }

  if (action === 'delete') {
    const pack = findCompendiumPack(game, target);
    if (!pack) {
      return { error: `Compendium pack not found: ${target}` };
    }

    if (pack.metadata?.packageType !== 'world') {
      return {
        error: `Cannot delete compendium pack "${pack.collection}" because it belongs to ${pack.metadata?.packageType || 'a non-world package'} ("${pack.metadata?.packageName || ''}"). Only world-level compendium packs can be deleted.`,
      };
    }

    if (pack.locked) {
      return {
        error: `Compendium pack "${pack.metadata?.label ?? pack.collection}" (${pack.collection}) is locked. Unlock it first using manage_compendium_pack(action="update", pack_id_or_label="${pack.collection}", locked=false).`,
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

  return {
    error: `Unknown compendium pack action "${action}". Expected "create", "update", or "delete".`,
  };
}

registerTool('manage_compendium_pack', manageCompendiumPack);
