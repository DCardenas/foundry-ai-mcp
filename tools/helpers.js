export async function getOrCreateFolder(game, name, type, packCollection = '') {
  if (!name) return null;
  if (packCollection) {
    const pack = game.packs.get(packCollection);
    const existingInPack = pack?.folders?.find(
      (f) => f.name.toLowerCase() === name.toLowerCase(),
    );
    if (existingInPack) return existingInPack.id;
    const createdInPack = await Folder.implementation.create(
      { name, type },
      { pack: packCollection, renderSheet: false },
    );
    return createdInPack?.id ?? null;
  }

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

const COMPENDIUM_DOC_TYPE_MAP = {
  actor: 'Actor',
  actors: 'Actor',
  adventure: 'Adventure',
  adventures: 'Adventure',
  card: 'Cards',
  cards: 'Cards',
  item: 'Item',
  items: 'Item',
  journal: 'JournalEntry',
  journalentries: 'JournalEntry',
  journalentry: 'JournalEntry',
  journals: 'JournalEntry',
  macro: 'Macro',
  macros: 'Macro',
  playlist: 'Playlist',
  playlists: 'Playlist',
  rolltable: 'RollTable',
  rolltables: 'RollTable',
  scene: 'Scene',
  scenes: 'Scene',
  table: 'RollTable',
  tables: 'RollTable',
};

export function normalizeCompendiumDocType(rawType) {
  const key = String(rawType ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
  return COMPENDIUM_DOC_TYPE_MAP[key] || null;
}

export function slugifyCompendiumName(raw) {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function findCompendiumPack(game, query) {
  const q = String(query ?? '').trim();
  if (!q) return null;

  const direct = game.packs.get(q) || game.packs.get(`world.${q}`);
  if (direct) return direct;

  const qLower = q.toLowerCase();
  const packs = Array.from(game.packs);

  return (
    packs.find((p) => p.collection.toLowerCase() === qLower) ||
    packs.find(
      (p) =>
        p.metadata?.packageType === 'world' &&
        (p.metadata?.name?.toLowerCase() === qLower ||
          p.metadata?.label?.toLowerCase() === qLower ||
          p.title?.toLowerCase() === qLower),
    ) ||
    packs.find(
      (p) =>
        p.metadata?.name?.toLowerCase() === qLower ||
        p.metadata?.label?.toLowerCase() === qLower ||
        p.title?.toLowerCase() === qLower,
    ) ||
    packs.find(
      (p) =>
        p.metadata?.packageType === 'world' &&
        (p.metadata?.label?.toLowerCase().includes(qLower) ||
          p.collection.toLowerCase().includes(qLower)),
    ) ||
    packs.find(
      (p) =>
        p.metadata?.label?.toLowerCase().includes(qLower) ||
        p.collection.toLowerCase().includes(qLower),
    ) ||
    null
  );
}

const VALID_OWNERSHIP_ROLES = new Set([
  'PLAYER',
  'TRUSTED',
  'ASSISTANT',
  'GAMEMASTER',
]);

const NUMERIC_OWNERSHIP_MAP = {
  0: 'NONE',
  1: 'LIMITED',
  2: 'OBSERVER',
  3: 'OWNER',
};

const VALID_OWNERSHIP_LEVELS = new Set([
  'NONE',
  'LIMITED',
  'OBSERVER',
  'OWNER',
  'INHERIT',
]);

export function normalizeCompendiumOwnership(rawOwnership, baseOwnership = {}) {
  if (!rawOwnership || typeof rawOwnership !== 'object') return null;

  const merged = { ...(baseOwnership || {}) };
  for (const [rawRole, rawLevel] of Object.entries(rawOwnership)) {
    const roleUpper = String(rawRole).trim().toUpperCase();
    let levelStr =
      typeof rawLevel === 'number'
        ? NUMERIC_OWNERSHIP_MAP[rawLevel]
        : String(rawLevel ?? '')
            .trim()
            .toUpperCase();
    if (NUMERIC_OWNERSHIP_MAP[levelStr]) {
      levelStr = NUMERIC_OWNERSHIP_MAP[levelStr];
    }
    if (!VALID_OWNERSHIP_LEVELS.has(levelStr)) {
      throw new Error(
        `Invalid compendium ownership level "${rawLevel}". Expected NONE, LIMITED, OBSERVER, or OWNER.`,
      );
    }

    if (roleUpper === 'DEFAULT' || roleUpper === 'ALL') {
      if (rawOwnership.PLAYER === undefined && rawOwnership.player === undefined) {
        merged.PLAYER = levelStr;
      }
      if (rawOwnership.TRUSTED === undefined && rawOwnership.trusted === undefined) {
        merged.TRUSTED = levelStr;
      }
      continue;
    }

    if (!VALID_OWNERSHIP_ROLES.has(roleUpper)) {
      throw new Error(
        `Invalid compendium ownership role "${rawRole}". Expected PLAYER, TRUSTED, ASSISTANT, or GAMEMASTER.`,
      );
    }
    merged[roleUpper] = levelStr;
  }

  return merged;
}

export function serializeCompendiumPack(pack) {
  return {
    packId: pack.collection,
    name: pack.metadata?.name ?? null,
    label: pack.metadata?.label ?? pack.title ?? null,
    documentType: pack.documentName,
    packageType: pack.metadata?.packageType ?? null,
    packageName: pack.metadata?.packageName ?? null,
    system: pack.metadata?.system ?? null,
    locked: Boolean(pack.locked),
    folder: pack.folder?.name ?? null,
    folderId: pack.folder?.id ?? null,
    ownership: pack.ownership ?? pack.metadata?.ownership ?? null,
  };
}

export function findActor(game, query) {
  if (!query) return null;
  const q = query.toLowerCase();
  return (
    game.actors.get(query) ||
    game.actors.find((a) => a.name.toLowerCase() === q) ||
    game.actors.find((a) => a.name.toLowerCase().includes(q))
  );
}

export function parseDamageString(raw) {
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

export function prepareItemDocumentData(rawItem) {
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

export async function ensureItemActivities(itemDoc, rawSpec = {}) {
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

export async function uploadPortraitBase64(base64Data, filename) {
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
