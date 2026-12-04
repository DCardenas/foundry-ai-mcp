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

export function serializeCompendiumPack(pack, options = {}) {
  const out = {
    packId: pack.collection,
    label: pack.metadata?.label ?? pack.title ?? null,
    documentType: pack.documentName,
    packageType: pack.metadata?.packageType ?? null,
    locked: Boolean(pack.locked),
  };
  if (pack.folder?.name) out.folder = pack.folder.name;
  if (options.includeOwnership) {
    const own = pack.ownership ?? pack.metadata?.ownership;
    if (own) out.ownership = own;
  }
  return out;
}

export function stripHtmlToText(rawHtml) {
  if (!rawHtml || typeof rawHtml !== 'string') return '';
  return rawHtml
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/@UUID\[[^\]]+\]\{([^}]+)\}/g, '$1')
    .replace(/@[A-Za-z]+\[([^\]]+)\](?:\{([^}]+)\})?/g, (_, inner, label) => label || inner)
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|section|article)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function serializeHp(hp) {
  if (!hp || typeof hp !== 'object') return null;
  if (hp.value === undefined && hp.max === undefined) return null;
  const out = {
    value: hp.value ?? 0,
    max: hp.max ?? 0,
  };
  if (hp.temp) out.temp = hp.temp;
  return out;
}

export function serializeAc(ac) {
  if (!ac || typeof ac !== 'object') return null;
  const val = ac.value ?? ac.flat;
  return val !== undefined && val !== null ? val : null;
}

export function serializeCurrency(currency) {
  if (!currency || typeof currency !== 'object') return null;
  const out = {};
  for (const denom of ['pp', 'gp', 'ep', 'sp', 'cp']) {
    const amt = Number(currency[denom] || 0);
    if (amt !== 0) out[denom] = amt;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function setOrArrayValues(val) {
  if (!val) return [];
  if (val instanceof Set || Array.isArray(val)) return Array.from(val).filter(Boolean);
  return [];
}

export function serializeActorStatblock(actor, includeSet = new Set()) {
  const sys = actor.system || {};
  const out = {
    id: actor.id,
    name: actor.name,
    type: actor.type,
  };
  if (actor.folder?.name) out.folder = actor.folder.name;

  if (actor.type === 'faction') {
    if (sys.identifier) out.identifier = sys.identifier;
    if (sys.type?.value) out.kind = sys.type.value;
    if (sys.description?.summary) out.summary = stripHtmlToText(sys.description.summary);
    const flagData = actor.flags?.['faction-standing'] || {};
    const ranksObj = sys.ranks || {};
    const flagRanks = flagData.ranks || {};
    out.ranks = Object.entries(ranksObj).map(([id, r]) => {
      const entry = { name: r.name, minScore: r.renown ?? 0 };
      if (flagRanks[id]?.description) entry.description = stripHtmlToText(flagRanks[id].description);
      return entry;
    });
    out.membersCount = Array.isArray(sys.members) ? sys.members.length : 0;
    if (includeSet.has('biography') && sys.description?.full) {
      out.biography = stripHtmlToText(sys.description.full);
    }
    if (includeSet.has('raw_system')) out.system = actor.system;
    return out;
  }

  const hp = serializeHp(sys.attributes?.hp);
  if (hp) out.hp = hp;
  const ac = serializeAc(sys.attributes?.ac);
  if (ac !== null) out.ac = ac;

  if (sys.details?.cr !== undefined && sys.details?.cr !== null) {
    out.cr = sys.details.cr;
  }
  if (sys.details?.level !== undefined && sys.details?.level !== null) {
    out.level = sys.details.level;
  }
  if (sys.details?.type?.value) out.creatureType = sys.details.type.value;
  if (sys.attributes?.prof !== undefined && sys.attributes?.prof !== null) {
    out.prof = sys.attributes.prof;
  }
  const initVal = sys.attributes?.init?.total ?? sys.attributes?.init?.mod;
  if (initVal !== undefined && initVal !== null) out.init = initVal;

  if (sys.attributes?.movement && typeof sys.attributes.movement === 'object') {
    const mv = {};
    for (const k of ['walk', 'fly', 'swim', 'climb', 'burrow']) {
      const dist = Number(sys.attributes.movement[k] || 0);
      if (dist > 0) mv[k] = dist;
    }
    if (sys.attributes.movement.hover) mv.hover = true;
    if (Object.keys(mv).length > 0) out.movement = mv;
  }

  if (sys.abilities && typeof sys.abilities === 'object') {
    const abilities = {};
    const proficientSaves = [];
    for (const [abKey, abObj] of Object.entries(sys.abilities)) {
      if (abObj && typeof abObj === 'object' && abObj.value !== undefined) {
        abilities[abKey] = abObj.value;
        if (Number(abObj.proficient || 0) > 0) proficientSaves.push(abKey);
      }
    }
    if (Object.keys(abilities).length > 0) out.abilities = abilities;
    if (proficientSaves.length > 0) out.proficientSaves = proficientSaves;
  }

  if (sys.skills && typeof sys.skills === 'object') {
    const skills = {};
    for (const [skKey, skObj] of Object.entries(sys.skills)) {
      if (skObj && Number(skObj.proficient || 0) > 0) {
        skills[skKey] = skObj.total ?? skObj.mod ?? 0;
      }
    }
    if (Object.keys(skills).length > 0) out.proficientSkills = skills;
  }

  if (sys.attributes?.senses && typeof sys.attributes.senses === 'object') {
    const senses = {};
    for (const k of ['darkvision', 'blindsight', 'tremorsense', 'truesight']) {
      const dist = Number(sys.attributes.senses[k] || 0);
      if (dist > 0) senses[k] = dist;
    }
    if (Object.keys(senses).length > 0) out.senses = senses;
  }

  const traits = {};
  const dr = setOrArrayValues(sys.traits?.dr?.value);
  const di = setOrArrayValues(sys.traits?.di?.value);
  const dv = setOrArrayValues(sys.traits?.dv?.value);
  const ci = setOrArrayValues(sys.traits?.ci?.value);
  const langs = setOrArrayValues(sys.traits?.languages?.value);
  if (dr.length > 0) traits.resistances = dr;
  if (di.length > 0) traits.immunities = di;
  if (dv.length > 0) traits.vulnerabilities = dv;
  if (ci.length > 0) traits.conditionImmunities = ci;
  if (langs.length > 0) traits.languages = langs;
  if (Object.keys(traits).length > 0) out.traits = traits;

  if (sys.spells && typeof sys.spells === 'object') {
    const slots = {};
    for (const [spKey, spObj] of Object.entries(sys.spells)) {
      const maxSlots = Number(spObj?.max || 0);
      if (maxSlots > 0) {
        slots[spKey] = `${spObj.value ?? maxSlots}/${maxSlots}`;
      }
    }
    if (Object.keys(slots).length > 0) {
      out.spellcasting = {
        ability: sys.attributes?.spellcasting || null,
        dc: sys.attributes?.spelldc ?? null,
        slots,
      };
    }
  }

  const currency = serializeCurrency(sys.currency);
  if (currency) out.currency = currency;

  const includeItemDetails = includeSet.has('items_detail');
  out.items = (actor.items ?? []).map((i) => {
    const isys = i.system || {};
    const entry = {
      id: i.id,
      name: i.name,
      type: i.type,
    };
    if (isys.quantity !== undefined && isys.quantity !== 1) entry.quantity = isys.quantity;
    if (isys.equipped) entry.equipped = true;
    if (isys.attuned === true || isys.attuned === 2) entry.attuned = true;
    if (isys.preparation?.prepared || isys.prepared) entry.prepared = true;
    if (i.type === 'spell' && isys.level !== undefined) entry.level = isys.level;

    if (includeItemDetails) {
      const baseDmg = isys.damage?.base;
      if (baseDmg && baseDmg.number && baseDmg.denomination) {
        const bonus = baseDmg.bonus ? (String(baseDmg.bonus).startsWith('-') ? baseDmg.bonus : `+${baseDmg.bonus}`) : '';
        entry.damage = `${baseDmg.number}d${baseDmg.denomination}${bonus}`;
      }
      if (isys.range?.value) {
        entry.range = isys.range.long
          ? `${isys.range.value}/${isys.range.long} ${isys.range.units || 'ft'}`
          : `${isys.range.value} ${isys.range.units || 'ft'}`;
      }
      const desc = stripHtmlToText(isys.description?.value || '');
      if (desc) entry.description = desc.length > 240 ? `${desc.slice(0, 240)}...` : desc;
    }
    return entry;
  });

  if (includeSet.has('biography')) {
    const bio = stripHtmlToText(sys.details?.biography?.value || '');
    if (bio) out.biography = bio;
  }
  if (includeSet.has('raw_system')) {
    out.system = actor.system;
  }

  return out;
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

export async function uploadAssetBase64(
  base64Data,
  filename,
  targetDir = 'ai-portraits',
) {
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
        : ext === 'svg'
          ? 'image/svg+xml'
          : ext === 'avif'
            ? 'image/avif'
            : 'image/png';
  const file = new File([byteArray], filename, { type: mime });

  const FP =
    foundry.applications?.apps?.FilePicker?.implementation ?? FilePicker;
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

export async function uploadPortraitBase64(base64Data, filename) {
  return uploadAssetBase64(base64Data, filename, 'ai-portraits');
}

export async function uploadMapBase64(base64Data, filename) {
  return uploadAssetBase64(base64Data, filename, 'ai-maps');
}

export function findScene(game, query, fallbackActive = false) {
  const raw = String(query ?? '').trim();
  if (!raw) {
    return fallbackActive
      ? game.scenes.active || game.scenes.viewed || null
      : null;
  }
  const q = raw.toLowerCase();
  return (
    game.scenes.get(raw) ||
    game.scenes.find((s) => s.name?.toLowerCase() === q) ||
    game.scenes.find((s) => s.navName && s.navName.toLowerCase() === q) ||
    game.scenes.find((s) => s.name?.toLowerCase().includes(q)) ||
    game.scenes.find((s) => s.navName && s.navName.toLowerCase().includes(q)) ||
    null
  );
}

const GRID_TYPE_MAP = {
  0: 0,
  none: 0,
  gridless: 0,
  1: 1,
  square: 1,
  2: 2,
  hex: 2,
  hexoddr: 2,
  hexrowodd: 2,
  3: 3,
  hexevenr: 3,
  hexroweven: 3,
  4: 4,
  hexoddq: 4,
  hexcolodd: 4,
  5: 5,
  hexevenq: 5,
  hexcoleven: 5,
};

export const GRID_TYPE_NAMES = {
  0: 'gridless',
  1: 'square',
  2: 'hex_odd_r',
  3: 'hex_even_r',
  4: 'hex_odd_q',
  5: 'hex_even_q',
};

export function normalizeGridType(rawType) {
  if (rawType === undefined || rawType === null || rawType === '') return null;
  if (typeof rawType === 'number' && Number.isInteger(rawType)) {
    return rawType >= 0 && rawType <= 5 ? rawType : null;
  }
  const key = String(rawType)
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
  return GRID_TYPE_MAP[key] ?? null;
}

const WALL_SENSE_MAP = {
  0: 0,
  none: 0,
  10: 10,
  limited: 10,
  terrain: 10,
  20: 20,
  normal: 20,
  block: 20,
  30: 30,
  proximity: 30,
  40: 40,
  distance: 40,
};

const WALL_MOVE_MAP = {
  0: 0,
  none: 0,
  open: 0,
  20: 20,
  10: 20,
  normal: 20,
  limited: 20,
  block: 20,
};

const WALL_DOOR_MAP = {
  0: 0,
  none: 0,
  wall: 0,
  1: 1,
  door: 1,
  2: 2,
  secret: 2,
  secretdoor: 2,
};

const WALL_DOOR_STATE_MAP = {
  0: 0,
  closed: 0,
  shut: 0,
  1: 1,
  open: 1,
  2: 2,
  locked: 2,
};

const WALL_DIR_MAP = {
  0: 0,
  both: 0,
  1: 1,
  left: 1,
  2: 2,
  right: 2,
};

const WALL_PRESETS = {
  wall: { move: 20, light: 20, sight: 20, sound: 20, door: 0, ds: 0, dir: 0 },
  door: { move: 20, light: 20, sight: 20, sound: 20, door: 1, ds: 0, dir: 0 },
  open_door: { move: 20, light: 20, sight: 20, sound: 20, door: 1, ds: 1, dir: 0 },
  locked_door: { move: 20, light: 20, sight: 20, sound: 20, door: 1, ds: 2, dir: 0 },
  secret_door: { move: 20, light: 20, sight: 20, sound: 20, door: 2, ds: 0, dir: 0 },
  window: { move: 20, light: 0, sight: 0, sound: 20, door: 0, ds: 0, dir: 0 },
  terrain: { move: 20, light: 10, sight: 10, sound: 10, door: 0, ds: 0, dir: 0 },
  invisible: { move: 20, light: 0, sight: 0, sound: 0, door: 0, ds: 0, dir: 0 },
  ethereal: { move: 0, light: 20, sight: 20, sound: 0, door: 0, ds: 0, dir: 0 },
  one_way_left: { move: 20, light: 20, sight: 20, sound: 20, door: 0, ds: 0, dir: 1 },
  one_way_right: { move: 20, light: 20, sight: 20, sound: 20, door: 0, ds: 0, dir: 2 },
};

function normalizeEnum(val, mapObj, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  if (typeof val === 'number' && mapObj[val] !== undefined) return mapObj[val];
  const key = String(val)
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
  return mapObj[key] !== undefined ? mapObj[key] : fallback;
}

export function extractWallCoords(spec = {}) {
  if (Array.isArray(spec.c) && spec.c.length === 4) {
    const coords = spec.c.map((n) => Math.round(Number(n)));
    if (coords.every(Number.isFinite)) return coords;
  }
  if (
    spec.x1 !== undefined &&
    spec.y1 !== undefined &&
    spec.x2 !== undefined &&
    spec.y2 !== undefined
  ) {
    const coords = [spec.x1, spec.y1, spec.x2, spec.y2].map((n) =>
      Math.round(Number(n)),
    );
    if (coords.every(Number.isFinite)) return coords;
  }
  return null;
}

export function prepareWallDocumentData(rawWall = {}, isPatch = false) {
  const presetKey = String(rawWall.preset ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const base = presetKey && WALL_PRESETS[presetKey]
    ? { ...WALL_PRESETS[presetKey] }
    : isPatch
      ? {}
      : { ...WALL_PRESETS.wall };

  const out = { ...base };
  const coords = extractWallCoords(rawWall);
  if (coords) {
    if (coords[0] === coords[2] && coords[1] === coords[3]) {
      throw new Error(
        `Zero-length wall segment [${coords.join(', ')}] is invalid; start and end points must differ.`,
      );
    }
    out.c = coords;
  } else if (!isPatch) {
    throw new Error(
      "Wall spec requires coordinates via 'c': [x1, y1, x2, y2] or {x1, y1, x2, y2}.",
    );
  }

  if (rawWall.sense !== undefined) {
    const senseVal = normalizeEnum(rawWall.sense, WALL_SENSE_MAP, 20);
    out.light = senseVal;
    out.sight = senseVal;
    out.sound = senseVal;
  }
  if (rawWall.move !== undefined) {
    out.move = normalizeEnum(rawWall.move, WALL_MOVE_MAP, out.move ?? 20);
  }
  if (rawWall.light !== undefined) {
    out.light = normalizeEnum(rawWall.light, WALL_SENSE_MAP, out.light ?? 20);
  }
  if (rawWall.sight !== undefined) {
    out.sight = normalizeEnum(rawWall.sight, WALL_SENSE_MAP, out.sight ?? 20);
  }
  if (rawWall.sound !== undefined) {
    out.sound = normalizeEnum(rawWall.sound, WALL_SENSE_MAP, out.sound ?? 20);
  }
  if (rawWall.door !== undefined) {
    out.door = normalizeEnum(rawWall.door, WALL_DOOR_MAP, out.door ?? 0);
  }
  const rawDs = rawWall.ds ?? rawWall.door_state ?? rawWall.state;
  if (rawDs !== undefined) {
    out.ds = normalizeEnum(rawDs, WALL_DOOR_STATE_MAP, out.ds ?? 0);
  }
  if (rawWall.dir !== undefined) {
    out.dir = normalizeEnum(rawWall.dir, WALL_DIR_MAP, out.dir ?? 0);
  }
  if (rawWall.threshold && typeof rawWall.threshold === 'object') {
    out.threshold = foundry.utils.deepClone(rawWall.threshold);
  }

  return out;
}

export function prepareLightDocumentData(rawLight = {}, isPatch = false) {
  const out = {};
  if (rawLight.x !== undefined) out.x = Number(rawLight.x);
  else if (!isPatch) out.x = 0;

  if (rawLight.y !== undefined) out.y = Number(rawLight.y);
  else if (!isPatch) out.y = 0;

  if (rawLight.elevation !== undefined) out.elevation = Number(rawLight.elevation);
  if (rawLight.rotation !== undefined) out.rotation = Number(rawLight.rotation);
  if (rawLight.walls !== undefined) out.walls = Boolean(rawLight.walls);
  if (rawLight.vision !== undefined) out.vision = Boolean(rawLight.vision);
  if (rawLight.hidden !== undefined) out.hidden = Boolean(rawLight.hidden);

  const cfgSrc =
    rawLight.config && typeof rawLight.config === 'object'
      ? foundry.utils.deepClone(rawLight.config)
      : {};

  if (rawLight.dim !== undefined) cfgSrc.dim = Number(rawLight.dim);
  else if (!isPatch && cfgSrc.dim === undefined) cfgSrc.dim = 40;

  if (rawLight.bright !== undefined) cfgSrc.bright = Number(rawLight.bright);
  else if (!isPatch && cfgSrc.bright === undefined) cfgSrc.bright = 20;

  if (rawLight.angle !== undefined) cfgSrc.angle = Number(rawLight.angle);
  if (rawLight.color !== undefined) cfgSrc.color = rawLight.color || null;
  if (rawLight.alpha !== undefined) cfgSrc.alpha = Number(rawLight.alpha);
  if (rawLight.negative !== undefined) cfgSrc.negative = Boolean(rawLight.negative);
  if (rawLight.luminosity !== undefined) cfgSrc.luminosity = Number(rawLight.luminosity);
  if (rawLight.attenuation !== undefined) cfgSrc.attenuation = Number(rawLight.attenuation);

  const animType = rawLight.animation_type ?? rawLight.animation?.type;
  const animSpeed = rawLight.animation_speed ?? rawLight.animation?.speed;
  const animIntensity = rawLight.animation_intensity ?? rawLight.animation?.intensity;
  if (
    animType !== undefined ||
    animSpeed !== undefined ||
    animIntensity !== undefined
  ) {
    cfgSrc.animation = {
      ...(cfgSrc.animation || {}),
      ...(animType !== undefined ? { type: animType || null } : {}),
      ...(animSpeed !== undefined ? { speed: Number(animSpeed) } : {}),
      ...(animIntensity !== undefined ? { intensity: Number(animIntensity) } : {}),
    };
  }
  if (rawLight.darkness && typeof rawLight.darkness === 'object') {
    cfgSrc.darkness = foundry.utils.deepClone(rawLight.darkness);
  }

  if (Object.keys(cfgSrc).length > 0) {
    out.config = cfgSrc;
  }
  return out;
}

export function prepareNoteDocumentData(game, rawNote = {}, isPatch = false) {
  const out = {};
  if (rawNote.x !== undefined) out.x = Number(rawNote.x);
  else if (!isPatch) out.x = 0;

  if (rawNote.y !== undefined) out.y = Number(rawNote.y);
  else if (!isPatch) out.y = 0;

  if (rawNote.elevation !== undefined) out.elevation = Number(rawNote.elevation);

  const journalRef =
    rawNote.entryId ?? rawNote.journal_id ?? rawNote.journal ?? rawNote.journal_name;
  let resolvedJournal = null;
  if (journalRef !== undefined) {
    if (!journalRef) {
      out.entryId = null;
    } else {
      const q = String(journalRef).trim();
      const qLower = q.toLowerCase();
      resolvedJournal =
        game.journal.get(q) ||
        game.journal.find((j) => j.name?.toLowerCase() === qLower) ||
        game.journal.find((j) => j.name?.toLowerCase().includes(qLower)) ||
        null;
      if (!resolvedJournal) {
        throw new Error(`Journal not found for scene note: ${journalRef}`);
      }
      out.entryId = resolvedJournal.id;
    }
  }

  const pageRef = rawNote.pageId ?? rawNote.page_id ?? rawNote.page ?? rawNote.page_title;
  if (pageRef !== undefined) {
    if (!pageRef) {
      out.pageId = null;
    } else if (resolvedJournal) {
      const pq = String(pageRef).trim();
      const pqLower = pq.toLowerCase();
      const pageDoc =
        resolvedJournal.pages.get(pq) ||
        resolvedJournal.pages.find((p) => p.name?.toLowerCase() === pqLower) ||
        resolvedJournal.pages.find((p) => p.name?.toLowerCase().includes(pqLower)) ||
        null;
      if (pageDoc) out.pageId = pageDoc.id;
    } else {
      out.pageId = String(pageRef);
    }
  }

  const textVal = rawNote.text ?? rawNote.label;
  if (textVal !== undefined) out.text = String(textVal);
  if (rawNote.iconSize !== undefined || rawNote.icon_size !== undefined) {
    out.iconSize = Math.max(32, Number(rawNote.iconSize ?? rawNote.icon_size));
  }
  if (rawNote.fontSize !== undefined || rawNote.font_size !== undefined) {
    out.fontSize = Number(rawNote.fontSize ?? rawNote.font_size);
  }
  if (rawNote.textColor !== undefined || rawNote.text_color !== undefined) {
    out.textColor = String(rawNote.textColor ?? rawNote.text_color);
  }
  if (rawNote.global !== undefined) {
    out.global = Boolean(rawNote.global);
  }
  const iconSrc = rawNote.icon ?? rawNote.texture?.src;
  const iconTint = rawNote.tint ?? rawNote.texture?.tint;
  if (iconSrc !== undefined || iconTint !== undefined) {
    out.texture = {
      ...(iconSrc !== undefined ? { src: iconSrc || 'icons/svg/book.svg' } : {}),
      ...(iconTint !== undefined ? { tint: iconTint || null } : {}),
    };
  }

  return out;
}

const REGION_SHAPE_TYPE_MAP = {
  r: 'rectangle',
  rect: 'rectangle',
  rectangle: 'rectangle',
  box: 'rectangle',
  e: 'ellipse',
  ellipse: 'ellipse',
  oval: 'ellipse',
  circle: 'ellipse',
  c: 'ellipse',
  p: 'polygon',
  poly: 'polygon',
  polygon: 'polygon',
};

export function normalizeRegionShape(raw = {}) {
  const rawType = String(raw.type ?? raw.shape_type ?? 'rectangle')
    .trim()
    .toLowerCase();
  const type = REGION_SHAPE_TYPE_MAP[rawType] || 'rectangle';
  const hole = Boolean(raw.hole);

  if (type === 'rectangle') {
    const x = Number(raw.x ?? 0);
    const y = Number(raw.y ?? 0);
    const width = Math.max(1, Number(raw.width ?? 100));
    const height = Math.max(1, Number(raw.height ?? 100));
    const shape = { type: 'rectangle', x, y, width, height, hole };
    if (raw.rotation) shape.rotation = Number(raw.rotation);
    return shape;
  }

  if (type === 'ellipse') {
    const x = Number(raw.x ?? 0);
    const y = Number(raw.y ?? 0);
    const radius = raw.radius !== undefined ? Number(raw.radius) : undefined;
    const radiusX = Math.max(
      1,
      Number(
        raw.radiusX ??
          raw.radius_x ??
          radius ??
          (raw.width !== undefined ? Number(raw.width) / 2 : 100),
      ),
    );
    const radiusY = Math.max(
      1,
      Number(
        raw.radiusY ??
          raw.radius_y ??
          radius ??
          (raw.height !== undefined ? Number(raw.height) / 2 : radiusX),
      ),
    );
    const shape = { type: 'ellipse', x, y, radiusX, radiusY, hole };
    if (raw.rotation) shape.rotation = Number(raw.rotation);
    return shape;
  }

  // polygon
  let pts = [];
  if (Array.isArray(raw.points)) {
    if (raw.points.length > 0 && Array.isArray(raw.points[0])) {
      for (const pair of raw.points) {
        pts.push(Number(pair[0]), Number(pair[1]));
      }
    } else {
      pts = raw.points.map(Number);
    }
  }
  if (pts.length < 6 || pts.length % 2 !== 0 || !pts.every(Number.isFinite)) {
    throw new Error(
      'Polygon region shape requires at least 3 valid [x, y] coordinate pairs in `points`.',
    );
  }
  return { type: 'polygon', points: pts, hole };
}

export function prepareRegionDocumentData(rawRegion = {}, isPatch = false) {
  const out = {};
  if (rawRegion.name !== undefined || rawRegion.new_name !== undefined) {
    out.name = String(rawRegion.new_name ?? rawRegion.name).trim() || 'Region';
  } else if (!isPatch) {
    out.name = 'Region';
  }

  if (rawRegion.color !== undefined) {
    out.color = String(rawRegion.color);
  }
  if (rawRegion.locked !== undefined) {
    out.locked = Boolean(rawRegion.locked);
  }
  if (rawRegion.visibility !== undefined) {
    out.visibility = Number(rawRegion.visibility);
  }

  const elev = rawRegion.elevation;
  if (elev && typeof elev === 'object') {
    out.elevation = {
      bottom:
        elev.bottom === null || elev.bottom === undefined || elev.bottom === ''
          ? null
          : Number(elev.bottom),
      top:
        elev.top === null || elev.top === undefined || elev.top === ''
          ? null
          : Number(elev.top),
    };
  } else if (
    rawRegion.elevation_bottom !== undefined ||
    rawRegion.elevation_top !== undefined
  ) {
    out.elevation = {
      bottom:
        rawRegion.elevation_bottom === null ||
        rawRegion.elevation_bottom === undefined ||
        rawRegion.elevation_bottom === ''
          ? null
          : Number(rawRegion.elevation_bottom),
      top:
        rawRegion.elevation_top === null ||
        rawRegion.elevation_top === undefined ||
        rawRegion.elevation_top === ''
          ? null
          : Number(rawRegion.elevation_top),
    };
  }

  if (Array.isArray(rawRegion.shapes)) {
    out.shapes = rawRegion.shapes.map(normalizeRegionShape);
  } else if (!isPatch) {
    // Allow shorthand single-shape region spec directly at top level
    if (
      rawRegion.points !== undefined ||
      (rawRegion.x !== undefined && rawRegion.y !== undefined)
    ) {
      out.shapes = [normalizeRegionShape(rawRegion)];
    } else {
      throw new Error(
        "Region spec requires `shapes` array (or top-level shape fields like `x`, `y`, `width`, `height` / `points`).",
      );
    }
  }

  return out;
}

export function getRegionShapeBounds(shape) {
  if (!shape || typeof shape !== 'object') return null;
  const type = String(shape.type || '').toLowerCase();

  if (type === 'rectangle') {
    const x = Number(shape.x || 0);
    const y = Number(shape.y || 0);
    const w = Number(shape.width || 0);
    const h = Number(shape.height || 0);
    const rot = Number(shape.rotation || 0);
    if (!rot) {
      return { minX: x, minY: y, maxX: x + w, maxY: y + h };
    }
    const cx = x + w / 2;
    const cy = y + h / 2;
    const rad = (rot * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const hw = w / 2;
    const hh = h / 2;
    const ex = Math.abs(hw * cos) + Math.abs(hh * sin);
    const ey = Math.abs(hw * sin) + Math.abs(hh * cos);
    return { minX: cx - ex, minY: cy - ey, maxX: cx + ex, maxY: cy + ey };
  }

  if (type === 'ellipse') {
    const cx = Number(shape.x || 0);
    const cy = Number(shape.y || 0);
    const rx = Number(shape.radiusX || 0);
    const ry = Number(shape.radiusY || 0);
    const rot = Number(shape.rotation || 0);
    if (!rot) {
      return { minX: cx - rx, minY: cy - ry, maxX: cx + rx, maxY: cy + ry };
    }
    const rad = (rot * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const ex = Math.hypot(rx * cos, ry * sin);
    const ey = Math.hypot(rx * sin, ry * cos);
    return { minX: cx - ex, minY: cy - ey, maxX: cx + ex, maxY: cy + ey };
  }

  if (type === 'circle') {
    const cx = Number(shape.x || 0);
    const cy = Number(shape.y || 0);
    const r = Number(shape.radius || 0);
    return { minX: cx - r, minY: cy - r, maxX: cx + r, maxY: cy + r };
  }

  if (type === 'polygon' && Array.isArray(shape.points) && shape.points.length >= 2) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i + 1 < shape.points.length; i += 2) {
      const px = Number(shape.points[i]);
      const py = Number(shape.points[i + 1]);
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    if (Number.isFinite(minX)) {
      return { minX, minY, maxX, maxY };
    }
  }

  return null;
}

export function computeRegionBounds(region) {
  const shapes = Array.from(region?.shapes || []);
  const solidShapes = shapes.filter((s) => !s?.hole);
  const targetShapes = solidShapes.length > 0 ? solidShapes : shapes;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const s of targetShapes) {
    const b = getRegionShapeBounds(s);
    if (!b) continue;
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }

  if (!Number.isFinite(minX)) return null;
  return {
    x: Math.round(minX),
    y: Math.round(minY),
    width: Math.round(maxX - minX),
    height: Math.round(maxY - minY),
  };
}

export function serializeSceneRegion(r, includeShapes = true) {
  const out = {
    id: r.id,
    name: r.name || 'Region',
  };
  const bounds = computeRegionBounds(r);
  if (bounds) {
    out.bounds = bounds;
    out.center = {
      x: Math.round(bounds.x + bounds.width / 2),
      y: Math.round(bounds.y + bounds.height / 2),
    };
  }
  const colorStr = r.color ? String(r.color) : '';
  if (colorStr) out.color = colorStr;
  if (r.elevation && (r.elevation.bottom !== null || r.elevation.top !== null)) {
    const elev = {};
    if (r.elevation.bottom !== null && r.elevation.bottom !== undefined) {
      elev.bottom = r.elevation.bottom;
    }
    if (r.elevation.top !== null && r.elevation.top !== undefined) {
      elev.top = r.elevation.top;
    }
    if (Object.keys(elev).length > 0) out.elevation = elev;
  }
  if (r.locked) out.locked = true;

  const behaviors = Array.from(r.behaviors || [])
    .filter((b) => !b.disabled)
    .map((b) => b.name || b.type)
    .filter(Boolean);
  if (behaviors.length > 0) out.behaviors = behaviors;

  const shapes = Array.from(r.shapes || []);
  if (includeShapes && shapes.length > 0) {
    out.shapes = shapes.map((s) => {
      const entry = { type: s.type };
      if (s.type === 'rectangle') {
        entry.x = Math.round(Number(s.x || 0));
        entry.y = Math.round(Number(s.y || 0));
        entry.width = Math.round(Number(s.width || 0));
        entry.height = Math.round(Number(s.height || 0));
        if (s.rotation) entry.rotation = Number(s.rotation);
      } else if (s.type === 'ellipse') {
        entry.x = Math.round(Number(s.x || 0));
        entry.y = Math.round(Number(s.y || 0));
        entry.radiusX = Math.round(Number(s.radiusX || 0));
        entry.radiusY = Math.round(Number(s.radiusY || 0));
        if (s.rotation) entry.rotation = Number(s.rotation);
      } else if (s.type === 'circle') {
        entry.x = Math.round(Number(s.x || 0));
        entry.y = Math.round(Number(s.y || 0));
        entry.radius = Math.round(Number(s.radius || 0));
      } else if (s.type === 'polygon' && Array.isArray(s.points)) {
        entry.points = s.points.map((n) => Math.round(Number(n)));
      }
      if (s.hole) entry.hole = true;
      return entry;
    });
  } else if (shapes.length > 0) {
    out.shapeCount = shapes.length;
  }

  return out;
}

export async function detectImageDimensions(imagePath) {
  try {
    const loadTex = foundry.canvas?.loadTexture ?? globalThis.loadTexture;
    if (typeof loadTex === 'function') {
      const tex = await loadTex(imagePath);
      const w = Number(tex?.baseTexture?.realWidth || tex?.baseTexture?.width || tex?.width || 0);
      const h = Number(tex?.baseTexture?.realHeight || tex?.baseTexture?.height || tex?.height || 0);
      if (w > 0 && h > 0) return { width: Math.round(w), height: Math.round(h) };
    }
  } catch (_) {}
  return null;
}

export async function refreshSceneThumbnail(scene) {
  if (!scene || typeof scene.createThumbnail !== 'function') return;
  try {
    const thumbData = await scene.createThumbnail();
    if (thumbData?.thumb) {
      await scene.update({ thumb: thumbData.thumb });
    }
  } catch (_) {}
}

export function serializeSceneToken(t) {
  const out = {
    id: t.id,
    name: t.name,
    x: t.x,
    y: t.y,
  };
  if (t.actorId) out.actorId = t.actorId;
  if (t.elevation) out.elevation = t.elevation;
  if (t.width && t.width !== 1) out.width = t.width;
  if (t.height && t.height !== 1) out.height = t.height;
  if (t.rotation) out.rotation = t.rotation;
  if (t.hidden) out.hidden = true;
  if (t.disposition !== undefined && t.disposition !== 0) {
    out.disposition = t.disposition;
  }
  return out;
}

export function serializeSceneWall(w) {
  const out = {
    id: w.id,
    c: Array.from(w.c || []),
  };
  if (w.door) {
    out.door = w.door;
    if (w.ds) out.ds = w.ds;
  }
  if (w.dir) out.dir = w.dir;
  if (w.move !== undefined && w.move !== 20) out.move = w.move;
  if (w.light !== undefined && w.light !== 20) out.light = w.light;
  if (w.sight !== undefined && w.sight !== 20) out.sight = w.sight;
  if (w.sound !== undefined && w.sound !== 20) out.sound = w.sound;
  return out;
}

export function serializeSceneLight(l) {
  const out = {
    id: l.id,
    x: l.x,
    y: l.y,
    bright: l.config?.bright ?? 0,
    dim: l.config?.dim ?? 0,
  };
  if (l.elevation) out.elevation = l.elevation;
  if (l.rotation) out.rotation = l.rotation;
  if (l.walls === false) out.walls = false;
  if (l.vision) out.vision = true;
  if (l.hidden) out.hidden = true;
  if (l.config?.angle !== undefined && l.config.angle !== 360) {
    out.angle = l.config.angle;
  }
  if (l.config?.color) out.color = l.config.color;
  if (l.config?.negative) out.negative = true;
  if (l.config?.animation?.type) out.animation = l.config.animation.type;
  return out;
}

export function serializeSceneNote(n) {
  const out = {
    id: n.id,
    x: n.x,
    y: n.y,
  };
  if (n.entryId) out.entryId = n.entryId;
  if (n.entry?.name) out.journalName = n.entry.name;
  if (n.pageId) out.pageId = n.pageId;
  const label = n.text || n.label || '';
  if (label) out.text = label;
  if (n.global) out.global = true;
  return out;
}

export function serializeSceneDrawing(d) {
  const out = {
    id: d.id,
    x: d.x,
    y: d.y,
    shapeType: d.shape?.type ?? 'r',
    width: d.shape?.width ?? 0,
    height: d.shape?.height ?? 0,
  };
  if (d.text) out.text = d.text;
  if (d.strokeColor) out.strokeColor = d.strokeColor;
  if (d.fillColor) out.fillColor = d.fillColor;
  if (d.hidden) out.hidden = true;
  return out;
}

export function serializeSceneTile(t) {
  const out = {
    id: t.id,
    x: t.x,
    y: t.y,
    width: t.width,
    height: t.height,
  };
  if (t.texture?.src) out.src = t.texture.src;
  if (t.elevation) out.elevation = t.elevation;
  if (t.rotation) out.rotation = t.rotation;
  if (t.hidden) out.hidden = true;
  return out;
}

export function serializeSceneSummary(scene) {
  const gridTypeNum = scene.grid?.type ?? 1;
  const rawCounts = {
    tokens: scene.tokens?.size ?? 0,
    walls: scene.walls?.size ?? 0,
    lights: scene.lights?.size ?? 0,
    notes: scene.notes?.size ?? 0,
    drawings: scene.drawings?.size ?? 0,
    tiles: scene.tiles?.size ?? 0,
    regions: scene.regions?.size ?? 0,
    sounds: scene.sounds?.size ?? 0,
  };
  const counts = {};
  for (const [k, v] of Object.entries(rawCounts)) {
    if (v > 0) counts[k] = v;
  }

  const out = {
    id: scene.id,
    name: scene.name,
    active: Boolean(scene.active),
    navigation: Boolean(scene.navigation),
    width: scene.width,
    height: scene.height,
    gridType: GRID_TYPE_NAMES[gridTypeNum] ?? String(gridTypeNum),
    gridSize: scene.grid?.size ?? 100,
    gridDistance: scene.grid?.distance ?? 5,
    gridUnits: scene.grid?.units ?? 'ft',
    tokenVision: Boolean(scene.tokenVision),
    fogExploration: Boolean(scene.fog?.exploration ?? scene.fogExploration),
    globalLight: Boolean(
      scene.environment?.globalLight?.enabled ?? scene.globalLight,
    ),
    darkness: scene.environment?.darknessLevel ?? scene.darkness ?? 0,
    counts,
  };
  if (scene.navName) out.navName = scene.navName;
  if (scene.folder?.name) out.folder = scene.folder.name;
  if (scene.padding) out.padding = scene.padding;
  if (scene.background?.src) out.backgroundSrc = scene.background.src;
  return out;
}

export function serializeSceneDetails(scene, includeSet = null) {
  const summary = serializeSceneSummary(scene);
  const wantAll = !includeSet || includeSet.has('all');
  const out = {
    ...summary,
  };

  if (wantAll) {
    const bgOffsetX = scene.background?.offsetX ?? 0;
    const bgOffsetY = scene.background?.offsetY ?? 0;
    if (bgOffsetX || bgOffsetY) {
      out.backgroundOffset = { x: bgOffsetX, y: bgOffsetY };
    }
    if (scene.playlist?.name) out.playlistName = scene.playlist.name;
    if (scene.journal?.name) out.journalName = scene.journal.name;
    if (scene.weather) out.weather = scene.weather;
  }

  if (wantAll || includeSet.has('tokens')) {
    out.tokens = (scene.tokens ?? []).map(serializeSceneToken);
  }
  if (wantAll || includeSet.has('walls')) {
    out.walls = (scene.walls ?? []).map(serializeSceneWall);
  }
  if (wantAll || includeSet.has('lights')) {
    out.lights = (scene.lights ?? []).map(serializeSceneLight);
  }
  if (wantAll || includeSet.has('notes')) {
    out.notes = (scene.notes ?? []).map(serializeSceneNote);
  }
  if (wantAll || includeSet.has('drawings')) {
    out.drawings = (scene.drawings ?? []).map(serializeSceneDrawing);
  }
  if (wantAll || includeSet.has('tiles')) {
    out.tiles = (scene.tiles ?? []).map(serializeSceneTile);
  }
  if (wantAll || includeSet.has('regions')) {
    out.regions = (scene.regions ?? []).map((r) => serializeSceneRegion(r, true));
  }

  return out;
}
