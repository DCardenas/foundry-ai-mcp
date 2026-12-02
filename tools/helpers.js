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

export async function detectImageDimensions(imagePath) {
  if (!imagePath) return null;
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

export function serializeSceneSummary(scene) {
  const gridTypeNum = scene.grid?.type ?? 1;
  return {
    id: scene.id,
    name: scene.name,
    active: Boolean(scene.active),
    navigation: Boolean(scene.navigation),
    navName: scene.navName || null,
    folder: scene.folder?.name ?? null,
    folderId: scene.folder?.id ?? null,
    width: scene.width,
    height: scene.height,
    padding: scene.padding ?? 0,
    backgroundSrc: scene.background?.src ?? null,
    backgroundColor: scene.backgroundColor ?? null,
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
    counts: {
      tokens: scene.tokens?.size ?? 0,
      walls: scene.walls?.size ?? 0,
      lights: scene.lights?.size ?? 0,
      notes: scene.notes?.size ?? 0,
      drawings: scene.drawings?.size ?? 0,
      tiles: scene.tiles?.size ?? 0,
      sounds: scene.sounds?.size ?? 0,
    },
  };
}

export function serializeSceneDetails(scene) {
  const summary = serializeSceneSummary(scene);
  return {
    ...summary,
    background: {
      src: scene.background?.src ?? null,
      offsetX: scene.background?.offsetX ?? 0,
      offsetY: scene.background?.offsetY ?? 0,
      scaleX: scene.background?.scaleX ?? 1,
      scaleY: scene.background?.scaleY ?? 1,
      rotation: scene.background?.rotation ?? 0,
    },
    foreground: scene.foreground ?? null,
    foregroundElevation: scene.foregroundElevation ?? null,
    initial: scene.initial
      ? {
          x: scene.initial.x ?? null,
          y: scene.initial.y ?? null,
          scale: scene.initial.scale ?? null,
        }
      : null,
    grid: {
      type: scene.grid?.type ?? 1,
      typeName: summary.gridType,
      size: scene.grid?.size ?? 100,
      distance: scene.grid?.distance ?? 5,
      units: scene.grid?.units ?? 'ft',
      color: scene.grid?.color ?? '#000000',
      alpha: scene.grid?.alpha ?? 0.2,
      thickness: scene.grid?.thickness ?? 1,
      style: scene.grid?.style ?? 'solidLines',
    },
    environment: {
      darknessLevel: scene.environment?.darknessLevel ?? scene.darkness ?? 0,
      darknessLock: Boolean(scene.environment?.darknessLock ?? scene.darknessLock),
      globalLight: {
        enabled: Boolean(
          scene.environment?.globalLight?.enabled ?? scene.globalLight,
        ),
        alpha: scene.environment?.globalLight?.alpha ?? 0.5,
        bright: Boolean(scene.environment?.globalLight?.bright),
        darknessMin: scene.environment?.globalLight?.darkness?.min ?? 0,
        darknessMax: scene.environment?.globalLight?.darkness?.max ?? 1,
      },
      cycle: Boolean(scene.environment?.cycle ?? true),
    },
    playlistId: scene.playlist?.id ?? scene.playlist ?? null,
    playlistName: scene.playlist?.name ?? null,
    journalId: scene.journal?.id ?? scene.journal ?? null,
    journalName: scene.journal?.name ?? null,
    weather: scene.weather || null,
    tokens: (scene.tokens ?? []).map((t) => ({
      id: t.id,
      name: t.name,
      actorId: t.actorId ?? null,
      x: t.x,
      y: t.y,
      elevation: t.elevation ?? 0,
      width: t.width ?? 1,
      height: t.height ?? 1,
      rotation: t.rotation ?? 0,
      hidden: Boolean(t.hidden),
      disposition: t.disposition ?? 0,
    })),
    walls: (scene.walls ?? []).map((w) => ({
      id: w.id,
      c: Array.from(w.c || []),
      move: w.move,
      light: w.light,
      sight: w.sight,
      sound: w.sound,
      dir: w.dir,
      door: w.door,
      ds: w.ds,
    })),
    lights: (scene.lights ?? []).map((l) => ({
      id: l.id,
      x: l.x,
      y: l.y,
      elevation: l.elevation ?? 0,
      rotation: l.rotation ?? 0,
      walls: Boolean(l.walls),
      vision: Boolean(l.vision),
      hidden: Boolean(l.hidden),
      config: {
        dim: l.config?.dim ?? 0,
        bright: l.config?.bright ?? 0,
        angle: l.config?.angle ?? 360,
        color: l.config?.color ?? null,
        alpha: l.config?.alpha ?? 0.5,
        negative: Boolean(l.config?.negative),
        animation: l.config?.animation
          ? {
              type: l.config.animation.type ?? null,
              speed: l.config.animation.speed ?? 5,
              intensity: l.config.animation.intensity ?? 5,
            }
          : null,
      },
    })),
    notes: (scene.notes ?? []).map((n) => ({
      id: n.id,
      entryId: n.entryId ?? null,
      journalName: n.entry?.name ?? null,
      pageId: n.pageId ?? null,
      x: n.x,
      y: n.y,
      text: n.text || n.label || '',
      iconSize: n.iconSize ?? 40,
      icon: n.texture?.src ?? null,
      global: Boolean(n.global),
    })),
    drawings: (scene.drawings ?? []).map((d) => ({
      id: d.id,
      x: d.x,
      y: d.y,
      shapeType: d.shape?.type ?? 'r',
      width: d.shape?.width ?? 0,
      height: d.shape?.height ?? 0,
      text: d.text || '',
      strokeColor: d.strokeColor ?? null,
      fillColor: d.fillColor ?? null,
      hidden: Boolean(d.hidden),
    })),
    tiles: (scene.tiles ?? []).map((t) => ({
      id: t.id,
      x: t.x,
      y: t.y,
      width: t.width,
      height: t.height,
      elevation: t.elevation ?? 0,
      rotation: t.rotation ?? 0,
      hidden: Boolean(t.hidden),
      src: t.texture?.src ?? null,
    })),
  };
}
