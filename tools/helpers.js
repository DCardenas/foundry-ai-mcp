export async function getOrCreateFolder(game, name, type) {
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
