import {
  ensureItemActivities,
  findCompendiumPack,
  getOrCreateFolder,
  prepareItemDocumentData,
} from '../helpers.js';
import { registerTool } from '../registry.js';

function getWorldCollectionForType(game, docType) {
  if (game.collections?.get) {
    const col = game.collections.get(docType);
    if (col) return col;
  }
  const map = {
    Actor: game.actors,
    Cards: game.cards,
    Item: game.items,
    JournalEntry: game.journal,
    Macro: game.macros,
    Playlist: game.playlists,
    RollTable: game.tables,
    Scene: game.scenes,
  };
  return map[docType] || null;
}

function findWorldDocument(collection, rawQuery) {
  const q = String(rawQuery ?? '').trim();
  if (!q || !collection) return null;
  const qLower = q.toLowerCase();
  return (
    collection.get(q) ||
    collection.find((d) => d.name?.toLowerCase() === qLower) ||
    collection.find((d) => d.name?.toLowerCase().includes(qLower)) ||
    null
  );
}

function findIndexMatches(index, rawQuery, excludedIds = new Set()) {
  const q = String(rawQuery ?? '').trim();
  if (!q) return [];

  const entries = Array.from(index);
  const byId = entries.find((e) => e._id === q && !excludedIds.has(e._id));
  if (byId) return [byId];

  const qLower = q.toLowerCase();
  const exactName = entries.filter(
    (e) => !excludedIds.has(e._id) && (e.name || '').toLowerCase() === qLower,
  );
  if (exactName.length > 0) return exactName;

  return entries.filter(
    (e) =>
      !excludedIds.has(e._id) && (e.name || '').toLowerCase().includes(qLower),
  );
}

async function createPackDocument(game, pack, rawSpec) {
  const docType = pack.documentName;
  const DocCls =
    pack.documentClass ??
    foundry.utils?.getDocumentClass?.(docType) ??
    getDocumentClass(docType);

  const spec = foundry.utils.deepClone(rawSpec || {});
  const inPackFolderName =
    typeof spec.folder_name === 'string'
      ? spec.folder_name
      : typeof spec.folder === 'string' &&
          !pack.folders?.get?.(spec.folder)
        ? spec.folder
        : '';
  delete spec.folder_name;

  let folderId = null;
  if (inPackFolderName.trim()) {
    folderId = await getOrCreateFolder(
      game,
      inPackFolderName.trim(),
      docType,
      pack.collection,
    );
  }

  if (docType === 'Item') {
    const itemData = prepareItemDocumentData({
      ...spec,
      type: spec.type || 'equipment',
      system: spec.system || {},
    });
    if (folderId) itemData.folder = folderId;
    const created = await DocCls.create(itemData, {
      pack: pack.collection,
      renderSheet: false,
    });
    await ensureItemActivities(created, rawSpec);
    return created;
  }

  if (docType === 'Actor') {
    const rawItems = Array.isArray(spec.items) ? spec.items : [];
    const actorData = {
      ...spec,
      type: spec.type || 'npc',
      system: spec.system || {},
      items: rawItems.map(prepareItemDocumentData),
    };
    if (folderId) actorData.folder = folderId;
    const created = await DocCls.create(actorData, {
      pack: pack.collection,
      renderSheet: false,
    });
    const createdItems = Array.from(created.items || []);
    for (let idx = 0; idx < createdItems.length; idx++) {
      await ensureItemActivities(createdItems[idx], rawItems[idx] || {});
    }
    return created;
  }

  if (docType === 'JournalEntry') {
    const htmlContent = spec.html_content ?? spec.content;
    const pageTitle = spec.page_title || spec.name || 'Entry';
    delete spec.html_content;
    delete spec.content;
    delete spec.page_title;

    if (!Array.isArray(spec.pages) && typeof htmlContent === 'string') {
      spec.pages = [
        {
          name: pageTitle,
          type: 'text',
          text: { content: htmlContent, format: 1 },
        },
      ];
    }
    if (folderId) spec.folder = folderId;
    return await DocCls.create(spec, {
      pack: pack.collection,
      renderSheet: false,
    });
  }

  if (docType === 'RollTable') {
    if (!Array.isArray(spec.results) && Array.isArray(spec.entries)) {
      const entries = spec.entries;
      delete spec.entries;
      spec.results = entries.map((text, idx) => ({
        type: CONST.TABLE_RESULT_TYPES?.TEXT ?? 'text',
        text: String(text),
        weight: 1,
        range: [idx + 1, idx + 1],
      }));
      if (!spec.formula && entries.length > 0) {
        spec.formula = `1d${entries.length}`;
      }
    }
    if (folderId) spec.folder = folderId;
    return await DocCls.create(spec, {
      pack: pack.collection,
      renderSheet: false,
    });
  }

  if (folderId) spec.folder = folderId;
  return await DocCls.create(spec, {
    pack: pack.collection,
    renderSheet: false,
  });
}

async function updateCompendiumEntries(game, payload = {}) {
  const {
    pack_id,
    documents_to_add = [],
    world_documents_to_export = [],
    documents_to_update = [],
    documents_to_remove = [],
    delete_all_matches = false,
  } = payload;

  const pack = findCompendiumPack(game, pack_id);
  if (!pack) {
    return { error: `Compendium pack not found: ${pack_id}` };
  }

  if (pack.locked) {
    return {
      error: `Compendium pack "${pack.metadata?.label ?? pack.collection}" (${pack.collection}) is locked. Unlock it first using manage_compendium_pack(action="update", pack_id_or_label="${pack.collection}", locked=false).`,
    };
  }

  const docType = pack.documentName;
  const DocCls =
    pack.documentClass ??
    foundry.utils?.getDocumentClass?.(docType) ??
    getDocumentClass(docType);

  let index = await pack.getIndex();
  const idsToDelete = new Set();
  const removedDocuments = [];
  const notFound = [];

  // 1. Remove matching documents from pack
  if (Array.isArray(documents_to_remove) && documents_to_remove.length > 0) {
    for (const entry of documents_to_remove) {
      const query =
        entry && typeof entry === 'object'
          ? (entry.query ?? entry.id ?? entry._id ?? entry.name)
          : entry;
      const q = String(query ?? '').trim();
      if (!q) continue;

      const removeAll =
        entry && typeof entry === 'object' && entry.delete_all !== undefined
          ? Boolean(entry.delete_all)
          : Boolean(delete_all_matches);

      const matches = findIndexMatches(index, q, idsToDelete);
      if (matches.length === 0) {
        notFound.push(q);
        continue;
      }

      const targets = removeAll ? matches : [matches[0]];
      for (const m of targets) {
        idsToDelete.add(m._id);
        removedDocuments.push({ id: m._id, name: m.name });
      }
    }

    if (idsToDelete.size > 0) {
      await DocCls.deleteDocuments(Array.from(idsToDelete), {
        pack: pack.collection,
      });
      index = await pack.getIndex();
    }
  }

  // 2. Update existing documents inside the pack
  const updatedDocuments = [];
  if (Array.isArray(documents_to_update) && documents_to_update.length > 0) {
    for (const patch of documents_to_update) {
      if (!patch || typeof patch !== 'object') continue;
      const hasExplicitQuery =
        patch.query !== undefined ||
        patch.id !== undefined ||
        patch._id !== undefined;
      const lookup = patch.query ?? patch.id ?? patch._id ?? patch.name;
      const q = String(lookup ?? '').trim();
      if (!q) continue;

      const matches = findIndexMatches(index, q, idsToDelete);
      if (matches.length === 0) {
        notFound.push(q);
        continue;
      }

      const doc = await pack.getDocument(matches[0]._id);
      if (!doc) {
        notFound.push(q);
        continue;
      }

      const docUpdate = {};
      if (patch.updates && typeof patch.updates === 'object') {
        Object.assign(docUpdate, foundry.utils.flattenObject(patch.updates));
      }
      if (patch.system && typeof patch.system === 'object') {
        Object.assign(
          docUpdate,
          foundry.utils.flattenObject({ system: patch.system }),
        );
      }
      if (typeof patch.new_name === 'string' && patch.new_name.trim()) {
        docUpdate.name = patch.new_name.trim();
      } else if (
        hasExplicitQuery &&
        typeof patch.name === 'string' &&
        patch.name.trim()
      ) {
        docUpdate.name = patch.name.trim();
      }
      if (typeof patch.img === 'string' && patch.img.trim()) {
        docUpdate.img = patch.img.trim();
      }

      const folderName = patch.folder_name ?? patch.folder;
      if (typeof folderName === 'string') {
        if (!folderName.trim()) {
          docUpdate.folder = null;
        } else {
          const folderId = await getOrCreateFolder(
            game,
            folderName.trim(),
            docType,
            pack.collection,
          );
          if (folderId) docUpdate.folder = folderId;
        }
      }

      if (Object.keys(docUpdate).length > 0) {
        await doc.update(docUpdate);
      }

      // JournalEntry page update convenience
      const htmlContent = patch.html_content ?? patch.content;
      if (docType === 'JournalEntry' && typeof htmlContent === 'string') {
        const pTitle = patch.page_title || doc.name;
        const existingPage = doc.pages?.find(
          (p) => p.name.toLowerCase() === pTitle.toLowerCase(),
        );
        if (existingPage) {
          await existingPage.update({ 'text.content': htmlContent });
        } else if (typeof doc.createEmbeddedDocuments === 'function') {
          await doc.createEmbeddedDocuments(
            'JournalEntryPage',
            [
              {
                name: pTitle,
                type: 'text',
                text: { content: htmlContent, format: 1 },
              },
            ],
            { renderSheet: false },
          );
        }
      }

      updatedDocuments.push({
        id: doc.id,
        name: doc.name,
        type: doc.type ?? docType,
      });
    }
  }

  // 3. Export existing world documents into the pack
  const exportedDocuments = [];
  if (
    Array.isArray(world_documents_to_export) &&
    world_documents_to_export.length > 0
  ) {
    const worldCollection = getWorldCollectionForType(game, docType);
    if (!worldCollection) {
      return {
        error: `No world collection available to export documents of type "${docType}".`,
      };
    }

    for (const rawEntry of world_documents_to_export) {
      const query =
        rawEntry && typeof rawEntry === 'object'
          ? (rawEntry.query ?? rawEntry.id ?? rawEntry.name)
          : rawEntry;
      const folderName =
        rawEntry && typeof rawEntry === 'object'
          ? (rawEntry.folder_name ?? rawEntry.folder ?? '')
          : '';
      const q = String(query ?? '').trim();
      if (!q) continue;

      const worldDoc = findWorldDocument(worldCollection, q);
      if (!worldDoc) {
        notFound.push(q);
        continue;
      }

      const imported = await pack.importDocument(worldDoc);
      if (folderName && typeof folderName === 'string' && folderName.trim()) {
        const folderId = await getOrCreateFolder(
          game,
          folderName.trim(),
          docType,
          pack.collection,
        );
        if (folderId) {
          await imported.update({ folder: folderId });
        }
      }

      exportedDocuments.push({
        id: imported.id,
        name: imported.name,
        type: imported.type ?? docType,
        sourceWorldId: worldDoc.id,
      });
    }
  }

  // 4. Create new documents directly inside the pack
  const addedDocuments = [];
  if (Array.isArray(documents_to_add) && documents_to_add.length > 0) {
    for (const rawSpec of documents_to_add) {
      if (!rawSpec || typeof rawSpec !== 'object' || !rawSpec.name) continue;
      const created = await createPackDocument(game, pack, rawSpec);
      addedDocuments.push({
        id: created.id,
        name: created.name,
        type: created.type ?? docType,
      });
    }
  }

  const finalIndex = await pack.getIndex();
  const out = {
    packId: pack.collection,
    packLabel: pack.metadata?.label ?? pack.title ?? null,
    documentType: docType,
    totalDocumentsCount: finalIndex?.size ?? finalIndex?.length ?? 0,
  };
  if (addedDocuments.length > 0) out.addedDocuments = addedDocuments;
  if (exportedDocuments.length > 0) out.exportedDocuments = exportedDocuments;
  if (updatedDocuments.length > 0) out.updatedDocuments = updatedDocuments;
  if (removedDocuments.length > 0) out.removedDocuments = removedDocuments;
  if (notFound.length > 0) out.notFound = notFound;
  return out;
}

registerTool('update_compendium_entries', updateCompendiumEntries);
