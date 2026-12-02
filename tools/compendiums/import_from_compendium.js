import { findActor } from '../helpers.js';
import { registerTool } from '../registry.js';

async function importFromCompendium(game, payload = {}) {
  const pack = game.packs.get(payload.pack_id);
  if (!pack)
    return { error: `Compendium pack not found: ${payload.pack_id}` };
  const doc = await pack.getDocument(payload.document_id);
  if (!doc)
    return { error: `Document not found in pack: ${payload.document_id}` };

  if (payload.actor_query) {
    const actor = findActor(game, payload.actor_query);
    if (!actor)
      return { error: `Target actor not found: ${payload.actor_query}` };
    const [created] = await actor.createEmbeddedDocuments(
      'Item',
      [doc.toObject()],
      { renderSheet: false },
    );
    return {
      importedTo: actor.name,
      id: created.id,
      name: created.name,
      type: created.type,
    };
  }

  const cls = getDocumentClass(pack.documentName);
  const created = await cls.create(doc.toObject(), { renderSheet: false });
  return {
    importedTo: 'world',
    documentType: pack.documentName,
    id: created.id,
    name: created.name,
  };
}

registerTool('import_from_compendium', importFromCompendium);
