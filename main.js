import './tools/index.js';
import { getTool } from './tools/registry.js';

const BRIDGE_URL = 'https://foundry.cardenas.family/foundry-bridge';
let isPolling = false;
let lastPollOkAt = null;

function mountBridgeStatusIndicator() {
  if (!game.user?.isGM) return;
  if (document.getElementById('ai-companion-bridge-status')) return;

  const badge = document.createElement('div');
  badge.id = 'ai-companion-bridge-status';
  badge.className = 'ai-bridge-badge is-connecting';
  badge.innerHTML = `
    <span class="ai-bridge-dot"></span>
    <span class="ai-bridge-label">MCP Bridge: Connecting...</span>
  `;
  badge.title = 'Click to test MCP bridge health';

  badge.addEventListener('click', async () => {
    try {
      const res = await fetch(`${BRIDGE_URL}/health`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setBridgeStatus('connected');
      ui.notifications.info(
        `AI Companion Bridge OK (queued: ${data.queued ?? 0}, pending: ${data.pending ?? 0})`,
      );
    } catch (err) {
      setBridgeStatus('disconnected', err.message);
      ui.notifications.error(`AI Companion Bridge unreachable: ${err.message}`);
    }
  });

  const playersEl = document.getElementById('players');
  if (playersEl?.parentElement) {
    playersEl.parentElement.insertBefore(badge, playersEl);
  } else {
    document.body.appendChild(badge);
  }
}

function setBridgeStatus(state, detail = '') {
  const badge = document.getElementById('ai-companion-bridge-status');
  if (!badge) return;

  badge.classList.remove('is-connected', 'is-connecting', 'is-disconnected');
  badge.classList.add(`is-${state}`);

  const label = badge.querySelector('.ai-bridge-label');
  if (state === 'connected') {
    lastPollOkAt = new Date();
    label.textContent = 'MCP Bridge: Online';
    badge.title = `Connected to ${BRIDGE_URL}\nLast poll: ${lastPollOkAt.toLocaleTimeString()}\nClick to ping /health`;
  } else if (state === 'connecting') {
    label.textContent = 'MCP Bridge: Reconnecting...';
    badge.title = `Reconnecting to ${BRIDGE_URL}...`;
  } else {
    label.textContent = 'MCP Bridge: Offline';
    badge.title = `Bridge error: ${detail || 'Unreachable'}\nClick to retry /health`;
  }
}

async function getOrCreateFolder(name, type) {
  if (!name) return null;
  const existing = game.folders.find(
    (f) => f.type === type && f.name.toLowerCase() === name.toLowerCase(),
  );
  if (existing) return existing.id;
  const created = await Folder.implementation.create(
    { name, type },
    { renderSheet: false },
  );
  return created?.id ?? null;
}

function findActor(query) {
  if (!query) return null;
  const q = query.toLowerCase();
  return (
    game.actors.get(query) ||
    game.actors.find((a) => a.name.toLowerCase() === q) ||
    game.actors.find((a) => a.name.toLowerCase().includes(q))
  );
}

function parseDamageString(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const m = raw.trim().match(/^(\d+)d(\d+)(?:\s*([+-]\s*\d+))?/i);
  if (!m) return null;
  return {
    number: Number(m[1]),
    denomination: Number(m[2]),
    bonus: m[3] ? m[3].replace(/\s+/g, '') : '',
    types: ['piercing'],
  };
}

function prepareItemDocumentData(rawItem) {
  const item = foundry.utils.deepClone(rawItem || {});
  item.system = item.system || {};

  if (typeof item.system.properties === 'string') {
    item.system.properties = item.system.properties
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
  }

  if (typeof item.system.damage === 'string') {
    const parsed = parseDamageString(item.system.damage);
    if (parsed) {
      item.system.damage = {
        base: {
          number: parsed.number,
          denomination: parsed.denomination,
          bonus: parsed.bonus,
          types: parsed.types,
        },
      };
    } else {
      delete item.system.damage;
    }
  }

  return item;
}

async function ensureItemActivities(itemDoc, rawSpec = {}) {
  if (!itemDoc || typeof itemDoc.createActivity !== 'function') return;
  const existingCount =
    itemDoc.system?.activities?.size ??
    Object.keys(itemDoc.system?.activities || {}).length;
  if (existingCount > 0) return;

  const sys = rawSpec.system || {};
  const actType = sys.activation?.type || 'action';
  const actValue = sys.activation?.cost ?? sys.activation?.value ?? 1;

  if (itemDoc.type === 'weapon') {
    const isRanged =
      sys.actionType === 'rwak' ||
      sys.type?.value === 'simpleR' ||
      sys.type?.value === 'martialR';
    await itemDoc.createActivity(
      'attack',
      {
        activation: { type: actType, value: actValue },
        attack: {
          type: {
            value: isRanged ? 'ranged' : 'melee',
            classification: 'weapon',
          },
        },
        damage: { includeBase: true },
      },
      { renderSheet: false },
    );
  } else if (itemDoc.type === 'consumable' && sys.type?.value === 'potion') {
    await itemDoc.createActivity(
      'heal',
      {
        name: 'Drink Potion',
        activation: { type: 'bonus', value: 1 },
        healing: {
          number: 2,
          denomination: 4,
          bonus: '2',
          types: ['healing'],
        },
      },
      { renderSheet: false },
    );
  } else if (itemDoc.type === 'feat' || itemDoc.type === 'consumable') {
    await itemDoc.createActivity(
      'utility',
      {
        name: itemDoc.name,
        activation: { type: actType, value: actValue },
      },
      { renderSheet: false },
    );
  }
}

async function uploadPortraitBase64(base64Data, filename) {
  const cleanB64 = base64Data.includes(',')
    ? base64Data.split(',', 2)[1]
    : base64Data;
  const byteChars = atob(cleanB64);
  const byteNumbers = new Array(byteChars.length);
  for (let i = 0; i < byteChars.length; i++) {
    byteNumbers[i] = byteChars.charCodeAt(i);
  }
  const byteArray = new Uint8Array(byteNumbers);
  const ext = (filename.split('.').pop() || 'png').toLowerCase();
  const mime =
    ext === 'jpg' || ext === 'jpeg'
      ? 'image/jpeg'
      : ext === 'webp'
        ? 'image/webp'
        : 'image/png';
  const file = new File([byteArray], filename, { type: mime });

  const FP =
    foundry.applications?.apps?.FilePicker?.implementation ?? FilePicker;
  const targetDir = 'ai-portraits';
  try {
    await FP.createDirectory('data', targetDir);
  } catch (_) {}
  const uploadRes = await FP.upload(
    'data',
    targetDir,
    file,
    {},
    { notify: false },
  );
  return uploadRes.path;
}

async function handleBridgeCommand(cmd) {
  const { action, payload = {} } = cmd;

  switch (action) {
    case 'get_active_scene': {
      return getTool('get_active_scene')?.(game);
    }

    case 'get_combat_tracker': {
      const combat = game.combat;
      if (!combat)
        return { active: false, message: 'No active combat encounter.' };
      return {
        active: true,
        round: combat.round,
        turn: combat.turn,
        combatants: combat.combatants.map((c) => ({
          id: c.id,
          name: c.name,
          initiative: c.initiative,
          defeated: c.isDefeated,
          hidden: c.hidden,
          hp: c.actor?.system?.attributes?.hp ?? null,
        })),
      };
    }

    case 'list_actors': {
      const filterType = (payload.type || '').toLowerCase();
      return {
        actors: game.actors
          .filter((a) => !filterType || a.type.toLowerCase() === filterType)
          .map((a) => ({
            id: a.id,
            name: a.name,
            type: a.type,
            hp: a.system?.attributes?.hp ?? null,
          })),
      };
    }

    case 'get_actor_details': {
      const actor = findActor(payload.query);
      if (!actor) return { error: `Actor not found: ${payload.query}` };
      return {
        id: actor.id,
        name: actor.name,
        type: actor.type,
        img: actor.img,
        system: actor.system,
        items: actor.items.map((i) => ({
          id: i.id,
          name: i.name,
          type: i.type,
          activitiesCount:
            i.system?.activities?.size ??
            Object.keys(i.system?.activities || {}).length,
        })),
      };
    }

    case 'create_actor': {
      const folderId = await getOrCreateFolder(payload.folder, 'Actor');
      const rawItems = Array.isArray(payload.items) ? payload.items : [];
      const actorData = {
        name: payload.name,
        type: payload.type || 'npc',
        system: payload.system || {},
        items: rawItems.map(prepareItemDocumentData),
      };
      if (folderId) actorData.folder = folderId;

      const actor = await Actor.implementation.create(actorData, {
        renderSheet: false,
      });
      const createdDocs = Array.from(actor.items);
      for (let idx = 0; idx < createdDocs.length; idx++) {
        await ensureItemActivities(createdDocs[idx], rawItems[idx] || {});
      }
      return {
        id: actor.id,
        name: actor.name,
        type: actor.type,
        hp: actor.system?.attributes?.hp ?? null,
        ac: actor.system?.attributes?.ac ?? null,
        itemsCount: actor.items.size,
      };
    }

    case 'update_actor': {
      const actor = findActor(payload.query);
      if (!actor) return { error: `Actor not found: ${payload.query}` };

      const updateData = foundry.utils.deepClone(payload.updates || {});
      const deleteQueries = [
        ...(Array.isArray(payload.items_to_delete)
          ? payload.items_to_delete
          : []),
        ...(Array.isArray(updateData.items_to_delete)
          ? updateData.items_to_delete
          : []),
      ];
      delete updateData.items_to_delete;

      let uploadedPath = null;

      if (payload.image_base64) {
        const safeSlug = actor.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)/g, '');
        const filename =
          payload.image_filename || `${safeSlug || actor.id}-${Date.now()}.png`;
        uploadedPath = await uploadPortraitBase64(
          payload.image_base64,
          filename,
        );
        updateData.img = uploadedPath;
        if (payload.update_token_image !== false) {
          updateData['prototypeToken.texture.src'] = uploadedPath;
        }
      }

      if (Object.keys(updateData).length > 0) {
        await actor.update(updateData);
      }

      if (
        uploadedPath &&
        payload.update_token_image !== false &&
        canvas.scene
      ) {
        const sceneTokens = canvas.scene.tokens.filter(
          (t) => t.actorId === actor.id,
        );
        for (const tok of sceneTokens) {
          await tok.update({ 'texture.src': uploadedPath });
        }
      }

      if (deleteQueries.length > 0) {
        const idsToDelete = actor.items
          .filter((i) =>
            deleteQueries.some(
              (q) =>
                i.id === q || i.name.toLowerCase() === String(q).toLowerCase(),
            ),
          )
          .map((i) => i.id);
        if (idsToDelete.length > 0) {
          await actor.deleteEmbeddedDocuments('Item', idsToDelete);
        }
      }

      let createdItems = [];
      if (
        Array.isArray(payload.items_to_create) &&
        payload.items_to_create.length > 0
      ) {
        const rawSpecs = payload.items_to_create;
        const prepared = rawSpecs.map(prepareItemDocumentData);
        const created = await actor.createEmbeddedDocuments('Item', prepared, {
          renderSheet: false,
        });
        for (let idx = 0; idx < created.length; idx++) {
          await ensureItemActivities(created[idx], rawSpecs[idx] || {});
        }
        createdItems = created.map((i) => ({
          id: i.id,
          name: i.name,
          type: i.type,
          activitiesCount:
            i.system?.activities?.size ??
            Object.keys(i.system?.activities || {}).length,
        }));
      }

      return {
        id: actor.id,
        name: actor.name,
        img: actor.img,
        uploadedPath,
        createdItems,
        hp: actor.system?.attributes?.hp ?? null,
        ac: actor.system?.attributes?.ac ?? null,
      };
    }

    case 'create_item': {
      const rawSpec = {
        name: payload.name,
        type: payload.type || 'equipment',
        system: payload.system || {},
      };
      const itemData = prepareItemDocumentData(rawSpec);

      if (payload.actor_query) {
        const actor = findActor(payload.actor_query);
        if (!actor)
          return { error: `Target actor not found: ${payload.actor_query}` };
        const [created] = await actor.createEmbeddedDocuments(
          'Item',
          [itemData],
          { renderSheet: false },
        );
        await ensureItemActivities(created, rawSpec);
        return {
          location: 'actor',
          actorName: actor.name,
          id: created.id,
          name: created.name,
          type: created.type,
          activitiesCount:
            created.system?.activities?.size ??
            Object.keys(created.system?.activities || {}).length,
        };
      }

      const folderId = await getOrCreateFolder(payload.folder, 'Item');
      if (folderId) itemData.folder = folderId;
      const created = await Item.implementation.create(itemData, {
        renderSheet: false,
      });
      await ensureItemActivities(created, rawSpec);
      return {
        location: 'world',
        id: created.id,
        name: created.name,
        type: created.type,
        activitiesCount:
          created.system?.activities?.size ??
          Object.keys(created.system?.activities || {}).length,
      };
    }

    case 'spawn_tokens': {
      const scene = game.scenes.active;
      if (!scene) return { error: 'No active scene to spawn tokens onto.' };

      const gridSize = scene.grid?.size || 100;
      const defaultX = Math.floor((scene.width || 2000) / 2);
      const defaultY = Math.floor((scene.height || 2000) / 2);
      const tokenDocs = [];

      for (const spec of payload.spawns || []) {
        const actor = findActor(spec.actor);
        if (!actor)
          return { error: `Actor not found for spawn: ${spec.actor}` };
        const count = Math.max(1, Number(spec.count || 1));
        const baseX = spec.x !== undefined ? Number(spec.x) : defaultX;
        const baseY = spec.y !== undefined ? Number(spec.y) : defaultY;

        for (let i = 0; i < count; i++) {
          const offsetX = (i % 5) * gridSize;
          const offsetY = Math.floor(i / 5) * gridSize;
          const overrides = {
            x: baseX + offsetX,
            y: baseY + offsetY,
            hidden: Boolean(spec.hidden),
          };
          if (spec.name) {
            overrides.name = count > 1 ? `${spec.name} ${i + 1}` : spec.name;
          }
          const baseToken = foundry.utils.mergeObject(
            actor.prototypeToken.toObject(),
            {
              actorId: actor.id,
              name: overrides.name || actor.prototypeToken.name || actor.name,
              x: overrides.x,
              y: overrides.y,
              hidden: overrides.hidden,
            },
            { inplace: false },
          );
          tokenDocs.push(baseToken);
        }
      }

      const created = await scene.createEmbeddedDocuments('Token', tokenDocs);
      return {
        scene: scene.name,
        spawned: created.map((t) => ({
          id: t.id,
          name: t.name,
          x: t.x,
          y: t.y,
          hidden: t.hidden,
        })),
      };
    }

    case 'manage_combat': {
      const scene = game.scenes.active;
      const actionType = payload.combat_action;

      if (actionType === 'create_encounter') {
        if (!scene) return { error: 'No active scene for encounter.' };
        const combat = await Combat.implementation.create({
          scene: scene.id,
          active: true,
        });
        const queries = (payload.queries || []).map((q) => q.toLowerCase());
        const tokensToAdd = scene.tokens.filter((t) => {
          if (queries.length === 0) return true;
          return queries.some(
            (q) => t.id.toLowerCase() === q || t.name.toLowerCase().includes(q),
          );
        });

        if (tokensToAdd.length > 0) {
          await combat.createEmbeddedDocuments(
            'Combatant',
            tokensToAdd.map((t) => ({ tokenId: t.id, actorId: t.actorId })),
          );
        }
        if (payload.roll_npc !== false) {
          await combat.rollNPC();
        }
        return {
          combatId: combat.id,
          combatants: combat.combatants.map((c) => ({
            id: c.id,
            name: c.name,
            initiative: c.initiative,
          })),
        };
      }

      const combat = game.combat;
      if (!combat) return { error: 'No active combat encounter.' };

      if (actionType === 'add_combatants') {
        if (!scene) return { error: 'No active scene.' };
        const queries = (payload.queries || []).map((q) => q.toLowerCase());
        const existingTokenIds = new Set(
          combat.combatants.map((c) => c.tokenId),
        );
        const tokensToAdd = scene.tokens.filter(
          (t) =>
            !existingTokenIds.has(t.id) &&
            queries.some(
              (q) =>
                t.id.toLowerCase() === q || t.name.toLowerCase().includes(q),
            ),
        );
        await combat.createEmbeddedDocuments(
          'Combatant',
          tokensToAdd.map((t) => ({ tokenId: t.id, actorId: t.actorId })),
        );
        if (payload.roll_npc !== false) await combat.rollNPC();
        return {
          added: tokensToAdd.map((t) => t.name),
          totalCombatants: combat.combatants.size,
        };
      }

      if (actionType === 'roll_npc') {
        await combat.rollNPC();
        return {
          combatants: combat.combatants.map((c) => ({
            name: c.name,
            initiative: c.initiative,
          })),
        };
      }

      if (actionType === 'start_combat') {
        await combat.startCombat();
        return { started: true, round: combat.round, turn: combat.turn };
      }

      if (actionType === 'next_turn') {
        await combat.nextTurn();
        return {
          round: combat.round,
          turn: combat.turn,
          activeCombatant: combat.combatant?.name ?? null,
        };
      }

      if (actionType === 'end_combat') {
        await combat.delete();
        return { ended: true };
      }

      return { error: `Unknown combat action: ${actionType}` };
    }

    case 'search_compendium': {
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

    case 'import_from_compendium': {
      const pack = game.packs.get(payload.pack_id);
      if (!pack)
        return { error: `Compendium pack not found: ${payload.pack_id}` };
      const doc = await pack.getDocument(payload.document_id);
      if (!doc)
        return { error: `Document not found in pack: ${payload.document_id}` };

      if (payload.actor_query) {
        const actor = findActor(payload.actor_query);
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

    case 'create_or_update_journal': {
      const jName = payload.journal_name;
      const pTitle = payload.page_title || jName;
      let journal = game.journal.find(
        (j) => j.name.toLowerCase() === jName.toLowerCase(),
      );

      if (!journal) {
        const folderId = await getOrCreateFolder(
          payload.folder,
          'JournalEntry',
        );
        const jData = {
          name: jName,
          pages: [
            {
              name: pTitle,
              type: 'text',
              text: { content: payload.content, format: 1 },
            },
          ],
        };
        if (folderId) jData.folder = folderId;
        journal = await JournalEntry.implementation.create(jData, {
          renderSheet: false,
        });
        return {
          created: true,
          journalId: journal.id,
          journalName: journal.name,
          pageTitle: pTitle,
        };
      }

      const page = journal.pages.find(
        (p) => p.name.toLowerCase() === pTitle.toLowerCase(),
      );
      if (page) {
        await page.update({ 'text.content': payload.content });
        return {
          updated: true,
          journalId: journal.id,
          journalName: journal.name,
          pageId: page.id,
          pageTitle: page.name,
        };
      }

      const [newPage] = await journal.createEmbeddedDocuments(
        'JournalEntryPage',
        [
          {
            name: pTitle,
            type: 'text',
            text: { content: payload.content, format: 1 },
          },
        ],
        { renderSheet: false },
      );
      return {
        addedPage: true,
        journalId: journal.id,
        journalName: journal.name,
        pageId: newPage.id,
        pageTitle: newPage.name,
      };
    }

    case 'set_scene_atmosphere': {
      const scene = game.scenes.active;
      const result = {};

      if (
        payload.darkness !== null &&
        payload.darkness !== undefined &&
        scene
      ) {
        const val = Math.min(1, Math.max(0, Number(payload.darkness)));
        await scene.update({ 'environment.darknessLevel': val });
        result.scene = scene.name;
        result.darkness = val;
      }

      if (payload.stop_all) {
        for (const pl of game.playlists) {
          if (pl.playing) await pl.stopAll();
        }
        result.stoppedAllPlaylists = true;
      }

      if (payload.playlist_name) {
        const q = payload.playlist_name.toLowerCase();
        const pl =
          game.playlists.find((p) => p.name.toLowerCase() === q) ||
          game.playlists.find((p) => p.name.toLowerCase().includes(q));
        if (!pl)
          return { error: `Playlist not found: ${payload.playlist_name}` };
        await pl.playAll();
        result.playingPlaylist = pl.name;
      }

      return result;
    }

    case 'create_and_roll_table': {
      const items = payload.entries || [];
      if (items.length === 0)
        return { error: 'At least one table entry is required.' };

      const results = items.map((text, idx) => ({
        type: CONST.TABLE_RESULT_TYPES?.TEXT ?? 'text',
        text,
        weight: 1,
        range: [idx + 1, idx + 1],
      }));

      const table = await RollTable.implementation.create(
        {
          name: payload.name,
          description: payload.description || '',
          formula: payload.formula || `1d${items.length}`,
          results,
        },
        { renderSheet: false },
      );

      let drawn = null;
      if (payload.roll_now !== false) {
        const draw = await table.draw();
        drawn = draw.results.map((r) => r.text);
      }

      return {
        tableId: table.id,
        name: table.name,
        formula: table.formula,
        drawnResults: drawn,
      };
    }

    case 'roll_dice': {
      const roll = await new Roll(payload.formula).evaluate();
      const whisper = payload.whisper_gm
        ? ChatMessage.getWhisperRecipients('GM').map((u) => u.id)
        : [];
      await roll.toMessage({
        flavor: payload.flavor || '',
        whisper,
      });
      return {
        formula: roll.formula,
        total: roll.total,
        result: roll.result,
      };
    }

    case 'send_chat_message': {
      const whisper = payload.whisper_gm
        ? ChatMessage.getWhisperRecipients('GM').map((u) => u.id)
        : [];
      const msg = await ChatMessage.create({
        content: payload.content,
        speaker: { alias: payload.speaker || 'Game Master' },
        whisper,
      });
      return { messageId: msg.id, status: 'sent' };
    }

    case 'update_token_hp': {
      console.log(
        'ai-companion update_token_hp keys:',
        Object.keys(payload),
        payload,
      );
      const rawTarget =
        payload.query ?? payload.token_name_or_id ?? payload.actor_name_or_id;
      const query = String(rawTarget ?? '').trim();
      const clampedHp = Math.max(0, Number(payload.new_hp ?? payload.hp));

      // 1. Check tokens on the active scene first (handles both unlinked synthetic actors and linked tokens)
      const sceneTokens = canvas.scene?.tokens?.contents ?? [];
      const tokenDoc =
        sceneTokens.find((t) => t.id === query) ||
        sceneTokens.find((t) => t.name.toLowerCase() === query.toLowerCase()) ||
        sceneTokens.find((t) => t.actor?.id === query) ||
        sceneTokens.find(
          (t) => t.actor?.name?.toLowerCase() === query.toLowerCase(),
        );

      if (tokenDoc?.actor) {
        const prevHp = tokenDoc.actor.system.attributes.hp.value;
        await tokenDoc.actor.update({
          'system.attributes.hp.value': clampedHp,
        });
        return {
          updated: true,
          targetType: tokenDoc.actorLink ? 'linked_token' : 'unlinked_token',
          tokenId: tokenDoc.id,
          tokenName: tokenDoc.name,
          actorId: tokenDoc.actor.id,
          previousHp: prevHp,
          currentHp: tokenDoc.actor.system.attributes.hp.value,
          maxHp: tokenDoc.actor.system.attributes.hp.max,
        };
      }

      // 2. Fallback to sidebar world actors if no matching token is on the active canvas
      const actor =
        game.actors.get(query) ||
        game.actors.find((a) => a.name.toLowerCase() === query.toLowerCase());

      if (!actor) {
        throw new Error(
          `No scene token or world actor found matching "${rawTarget}".`,
        );
      }

      const prevHp = actor.system.attributes.hp.value;
      await actor.update({ 'system.attributes.hp.value': clampedHp });
      return {
        updated: true,
        targetType: 'world_actor',
        actorId: actor.id,
        actorName: actor.name,
        previousHp: prevHp,
        currentHp: actor.system.attributes.hp.value,
        maxHp: actor.system.attributes.hp.max,
      };
    }

    case 'list_journals': {
      return {
        journals: game.journal.map((j) => ({
          id: j.id,
          name: j.name,
          pages: j.pages.map((p) => ({ id: p.id, name: p.name, type: p.type })),
        })),
      };
    }

    case 'read_journal': {
      const q = (payload.query || '').toLowerCase();
      const journal =
        game.journal.get(payload.query) ||
        game.journal.find((j) => j.name.toLowerCase().includes(q));
      if (!journal) return { error: `Journal not found: ${payload.query}` };
      return {
        id: journal.id,
        name: journal.name,
        pages: journal.pages.map((p) => ({
          id: p.id,
          name: p.name,
          text: p.text?.content ?? '',
        })),
      };
    }

    case 'create_faction': {
      const {
        name,
        identifier,
        kind = 'faction',
        description = '',
        img = 'systems/dnd5e/icons/svg/actors/faction.svg',
        color = '#c7a600',
        progressMax = 50,
        cap = null,
        ranks = [], // [{ name, minScore, description, icon }]
        memberIds = [],
        folder_name = '',
      } = payload;

      const systemRanks = {};
      const flagRanks = {};

      for (const r of ranks) {
        const rankId = foundry.utils.randomID();
        systemRanks[rankId] = {
          name: r.name,
          renown: Number(r.minScore ?? 1),
        };
        flagRanks[rankId] = {
          description: r.description || '',
          icon: r.icon || '',
        };
      }

      let folder = null;
      if (folder_name) {
        folder =
          game.folders.find((f) => f.type === 'Actor' && f.name === folder_name)
            ?.id ||
          (
            await Folder.create(
              { name: folder_name, type: 'Actor' },
              { renderSheet: false },
            )
          )?.id;
      }

      const members = memberIds
        .map((q) => findActor(q))
        .filter(Boolean)
        .map((a) => ({ uuid: a.uuid }));

      const actor = await Actor.create(
        {
          name,
          type: 'faction',
          img,
          folder,
          system: {
            identifier: identifier || name.slugify({ strict: true }),
            type: { value: kind },
            description: { full: description, summary: '' },
            ranks: systemRanks,
            members,
          },
          flags: {
            'faction-standing': {
              color,
              progressMax,
              cap,
              ranks: flagRanks,
            },
          },
        },
        { renderSheet: false },
      );

      return {
        created: true,
        id: actor.id,
        name: actor.name,
        ranksCount: ranks.length,
        membersCount: members.length,
      };
    }

    default:
      return { error: `Unknown bridge action: ${action}` };
  }
}

async function pollBridgeLoop() {
  if (isPolling) return;
  isPolling = true;
  console.log(`AI Companion | Polling Python MCP bridge at ${BRIDGE_URL}`);

  while (isPolling) {
    try {
      const res = await fetch(`${BRIDGE_URL}/poll`, { method: 'GET' });
      if (res.ok) {
        setBridgeStatus('connected');

        const data = await res.json();
        if (data.command) {
          let result = null;
          let error = null;
          try {
            result = await handleBridgeCommand(data.command);
          } catch (err) {
            error = err.message || String(err);
          }
          await fetch(`${BRIDGE_URL}/result`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: data.command.id,
              result,
              error,
            }),
          });
        }
      } else {
        setBridgeStatus('disconnected');
      }
    } catch (err) {
      setBridgeStatus('disconnected', err.message);
      await new Promise((r) => setTimeout(r, 5000));
      setBridgeStatus('connecting');
    }
  }
}

Hooks.once('ready', () => {
  if (!game.user?.isGM) return;
  mountBridgeStatusIndicator();
  pollBridgeLoop();
});
