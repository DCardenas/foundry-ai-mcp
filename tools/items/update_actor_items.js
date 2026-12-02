import {
  ensureItemActivities,
  findActor,
  prepareItemDocumentData,
} from '../helpers.js';
import { registerTool } from '../registry.js';

function findActorItem(actor, rawQuery, excludedIds = new Set()) {
  const q = String(rawQuery ?? '').trim();
  if (!q) return [];
  const byId = actor.items.get(q);
  if (byId && !excludedIds.has(byId.id)) return [byId];

  const qLower = q.toLowerCase();
  return actor.items.filter(
    (i) => !excludedIds.has(i.id) && i.name.toLowerCase() === qLower,
  );
}

async function updateActorItems(game, payload = {}) {
  const {
    actor_query,
    items_to_add = [],
    items_to_update = [],
    items_to_remove = [],
    delete_all_matches = false,
    auto_remove_empty = false,
  } = payload;

  const actor = findActor(game, actor_query);
  if (!actor) return { error: `Actor not found: ${actor_query}` };

  const idsToDelete = new Set();
  const removedItems = [];
  const notFound = [];

  // 1. Collect explicit item removals
  if (Array.isArray(items_to_remove)) {
    for (const entry of items_to_remove) {
      const query =
        entry && typeof entry === 'object'
          ? (entry.query ?? entry.id ?? entry.name)
          : entry;
      const q = String(query ?? '').trim();
      if (!q) continue;

      const removeAll =
        entry && typeof entry === 'object' && entry.delete_all !== undefined
          ? Boolean(entry.delete_all)
          : Boolean(delete_all_matches);

      const matches = findActorItem(actor, q, idsToDelete);
      if (matches.length === 0) {
        notFound.push(q);
        continue;
      }

      const targets = removeAll ? matches : [matches[0]];
      for (const item of targets) {
        idsToDelete.add(item.id);
        removedItems.push({
          id: item.id,
          name: item.name,
          type: item.type,
        });
      }
    }
  }

  // 2. Build embedded item updates (or auto-delete depleted items)
  const mergedUpdates = new Map();
  const updatedItemIds = [];

  if (Array.isArray(items_to_update)) {
    for (const patch of items_to_update) {
      if (!patch || typeof patch !== 'object') continue;

      const hasExplicitQuery =
        patch.query !== undefined || patch.id !== undefined;
      const lookup = patch.query ?? patch.id ?? patch.name;
      const q = String(lookup ?? '').trim();
      if (!q) continue;

      const matches = findActorItem(actor, q, idsToDelete);
      if (matches.length === 0) {
        notFound.push(q);
        continue;
      }

      const item = matches[0];
      const docUpdate = mergedUpdates.get(item.id) || { _id: item.id };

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

      if (typeof patch.equipped === 'boolean') {
        docUpdate['system.equipped'] = patch.equipped;
      }

      if (typeof patch.attuned === 'boolean') {
        if (typeof item.system?.attuned === 'boolean') {
          docUpdate['system.attuned'] = patch.attuned;
        } else {
          docUpdate['system.attunement'] = patch.attuned ? 2 : 1;
        }
      }

      if (typeof patch.prepared === 'boolean') {
        if (
          item.system?.preparation &&
          typeof item.system.preparation === 'object'
        ) {
          docUpdate['system.preparation.prepared'] = patch.prepared;
        } else {
          docUpdate['system.prepared'] = patch.prepared;
        }
      }

      if (
        patch.quantity !== undefined ||
        patch.quantity_delta !== undefined
      ) {
        const currentQty = Number(
          docUpdate['system.quantity'] ?? item.system?.quantity ?? 1,
        );
        const nextQty =
          patch.quantity !== undefined
            ? Number(patch.quantity)
            : currentQty + Number(patch.quantity_delta);

        if (Number.isFinite(nextQty)) {
          const shouldRemove =
            nextQty <= 0 &&
            Boolean(patch.remove_if_zero ?? auto_remove_empty);

          if (shouldRemove) {
            mergedUpdates.delete(item.id);
            idsToDelete.add(item.id);
            removedItems.push({
              id: item.id,
              name: item.name,
              type: item.type,
              reason: 'depleted',
            });
            continue;
          }

          docUpdate['system.quantity'] = Math.max(0, nextQty);
        }
      }

      if (Object.keys(docUpdate).length > 1) {
        mergedUpdates.set(item.id, docUpdate);
        if (!updatedItemIds.includes(item.id)) {
          updatedItemIds.push(item.id);
        }
      }
    }
  }

  if (mergedUpdates.size > 0) {
    await actor.updateEmbeddedDocuments(
      'Item',
      Array.from(mergedUpdates.values()),
    );
  }

  if (idsToDelete.size > 0) {
    await actor.deleteEmbeddedDocuments('Item', Array.from(idsToDelete));
  }

  const updatedItems = updatedItemIds
    .filter((id) => !idsToDelete.has(id))
    .map((id) => actor.items.get(id))
    .filter(Boolean)
    .map((i) => ({
      id: i.id,
      name: i.name,
      type: i.type,
      quantity: i.system?.quantity ?? null,
      equipped: i.system?.equipped ?? null,
      attuned: i.system?.attuned ?? null,
    }));

  // 3. Create new embedded items
  let addedItems = [];
  if (Array.isArray(items_to_add) && items_to_add.length > 0) {
    const rawSpecs = items_to_add;
    const prepared = rawSpecs.map(prepareItemDocumentData);
    const created = await actor.createEmbeddedDocuments('Item', prepared, {
      renderSheet: false,
    });
    for (let idx = 0; idx < created.length; idx++) {
      await ensureItemActivities(created[idx], rawSpecs[idx] || {});
    }
    addedItems = created.map((i) => ({
      id: i.id,
      name: i.name,
      type: i.type,
      quantity: i.system?.quantity ?? null,
      equipped: i.system?.equipped ?? null,
      activitiesCount:
        i.system?.activities?.size ??
        Object.keys(i.system?.activities || {}).length,
    }));
  }

  const out = {
    actorId: actor.id,
    actorName: actor.name,
    totalItemsCount: actor.items.size ?? actor.items.length ?? 0,
  };
  if (addedItems.length > 0) out.addedItems = addedItems;
  if (updatedItems.length > 0) out.updatedItems = updatedItems;
  if (removedItems.length > 0) out.removedItems = removedItems;
  if (notFound.length > 0) out.notFound = notFound;
  return out;
}

registerTool('update_actor_items', updateActorItems);
