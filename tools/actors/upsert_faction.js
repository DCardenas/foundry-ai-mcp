import {
  findActor,
  getOrCreateFolder,
  slugifyCompendiumName,
} from '../helpers.js';
import { registerTool } from '../registry.js';

function normalizeRanksInput(rawRanks) {
  if (rawRanks === undefined || rawRanks === null) {
    return { ranks: [] };
  }
  let source = rawRanks;
  if (typeof source === 'string') {
    const trimmed = source.trim();
    if (!trimmed) return { ranks: [] };
    try {
      source = JSON.parse(trimmed);
    } catch (err) {
      return {
        error: `Invalid JSON in ranks: ${err.message || String(err)}`,
      };
    }
  }
  if (Array.isArray(source)) {
    return { ranks: source };
  }
  if (source && typeof source === 'object') {
    return { ranks: Object.values(source) };
  }
  return { ranks: [] };
}

function normalizeMemberQueries(rawMemberIds) {
  const queries = [];
  const pushQuery = (val) => {
    const trimmed = String(val ?? '').trim();
    if (trimmed && !queries.includes(trimmed)) {
      queries.push(trimmed);
    }
  };

  if (Array.isArray(rawMemberIds)) {
    for (const entry of rawMemberIds) {
      if (entry && typeof entry === 'object' && entry.uuid) {
        pushQuery(entry.uuid);
      } else {
        pushQuery(entry);
      }
    }
  } else if (typeof rawMemberIds === 'string' && rawMemberIds.trim()) {
    for (const part of rawMemberIds.split(',')) {
      pushQuery(part);
    }
  }

  return queries;
}

function humanizeSlug(slug) {
  return String(slug || '')
    .split('-')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function markKeyDeletion(targetObj, keyToRemove) {
  const ForcedDeletion = foundry.data?.operators?.ForcedDeletion;
  if (ForcedDeletion) {
    targetObj[keyToRemove] = new ForcedDeletion();
  } else {
    targetObj[`-=${keyToRemove}`] = null;
  }
}

async function resolveOrCreateActorCompendium(game, rawPackId, rawPackLabel) {
  const packIdStr = String(rawPackId ?? '').trim();
  const packLabelStr = String(rawPackLabel ?? '').trim();

  const strippedId = packIdStr.replace(/^world\./i, '');
  const slug = slugifyCompendiumName(strippedId || packLabelStr);

  let pack =
    (packIdStr ? game.packs.get(packIdStr) : null) ||
    (strippedId ? game.packs.get(`world.${strippedId}`) : null) ||
    (slug ? game.packs.get(`world.${slug}`) : null) ||
    null;

  if (!pack) {
    const packs = Array.from(game.packs || []);
    const idLower = packIdStr.toLowerCase();
    const worldSlugLower = slug ? `world.${slug}` : '';
    const labelLower = packLabelStr.toLowerCase();

    pack =
      (idLower &&
        packs.find((p) => p.collection?.toLowerCase() === idLower)) ||
      (worldSlugLower &&
        packs.find((p) => p.collection?.toLowerCase() === worldSlugLower)) ||
      (!packIdStr &&
        labelLower &&
        packs.find(
          (p) =>
            (p.metadata?.packageType === 'world' ||
              p.metadata?.package === 'world') &&
            p.documentName === 'Actor' &&
            (p.metadata?.label?.toLowerCase() === labelLower ||
              p.title?.toLowerCase() === labelLower),
        )) ||
      null;
  }

  if (!pack) {
    if (!slug) {
      return {
        error:
          'Could not derive a valid compendium machine slug from pack_id or pack_label.',
      };
    }

    const resolvedLabel = packLabelStr || humanizeSlug(slug);
    const CompendiumCls =
      foundry.documents?.collections?.CompendiumCollection ??
      CompendiumCollection;

    const metadata = {
      label: resolvedLabel,
      name: slug,
      type: 'Actor',
      package: 'world',
      packageType: 'world',
    };
    if (game.system?.id) {
      metadata.system = game.system.id;
    }

    pack = await CompendiumCls.createCompendium(metadata);
  }

  if (pack.documentName && pack.documentName !== 'Actor') {
    return {
      error: `Compendium pack "${pack.collection}" has document type "${pack.documentName}", expected "Actor".`,
    };
  }

  if (pack.locked) {
    await pack.configure({ locked: false });
  }

  return { pack };
}

async function applyFactionUpdate(existingDoc, factionData, systemRanks, flagRanks, trimmedFolder, folder) {
  const cleanedSystemRanks = { ...systemRanks };
  for (const oldId of Object.keys(existingDoc.system?.ranks || {})) {
    if (!Object.prototype.hasOwnProperty.call(systemRanks, oldId)) {
      markKeyDeletion(cleanedSystemRanks, oldId);
    }
  }

  const cleanedFlagRanks = { ...flagRanks };
  for (const oldId of Object.keys(
    existingDoc.flags?.['faction-standing']?.ranks || {},
  )) {
    if (!Object.prototype.hasOwnProperty.call(flagRanks, oldId)) {
      markKeyDeletion(cleanedFlagRanks, oldId);
    }
  }

  const updateData = {
    name: factionData.name,
    img: factionData.img,
    system: {
      ...factionData.system,
      ranks: cleanedSystemRanks,
    },
    flags: {
      'faction-standing': {
        ...factionData.flags['faction-standing'],
        ranks: cleanedFlagRanks,
      },
    },
  };
  if (trimmedFolder) {
    updateData.folder = folder;
  }

  await existingDoc.update(updateData);
  return existingDoc;
}

async function upsertFaction(game, payload = {}) {
  const {
    pack_id = '',
    pack_label = '',
    name,
    identifier = '',
    kind = 'faction',
    summary = '',
    description = '',
    img = 'systems/dnd5e/icons/svg/actors/faction.svg',
    folder_name = '',
    color = '#c7a600',
    cap = null,
    ranks,
    member_ids,
  } = payload;

  const trimmedName = String(name ?? '').trim();
  if (!trimmedName) {
    return { error: 'Faction name is required.' };
  }

  const parsedRanksResult = normalizeRanksInput(ranks);
  if (parsedRanksResult.error) {
    return { error: parsedRanksResult.error };
  }
  const normalizedRanks = parsedRanksResult.ranks.filter(
    (r) => r && typeof r === 'object',
  );

  const hasPackTarget = Boolean(
    String(pack_id || '').trim() || String(pack_label || '').trim(),
  );
  let pack = null;
  if (hasPackTarget) {
    const packRes = await resolveOrCreateActorCompendium(
      game,
      pack_id,
      pack_label,
    );
    if (packRes.error) return { error: packRes.error };
    pack = packRes.pack;
  }

  const systemRanks = {};
  const flagRanks = {};

  for (const r of normalizedRanks) {
    const rankId = foundry.utils.randomID();
    const rawRenown = r.minScore ?? r.renown ?? 1;
    const parsedRenown =
      typeof rawRenown === 'string' && rawRenown.trim() === ''
        ? NaN
        : Number(rawRenown);

    systemRanks[rankId] = {
      name: String(r.name ?? ''),
      renown: Number.isFinite(parsedRenown) ? parsedRenown : 1,
    };
    flagRanks[rankId] = {
      description: r.description ?? '',
      icon: r.icon ?? '',
    };
  }

  let folder = null;
  const trimmedFolder = String(folder_name ?? '').trim();
  if (trimmedFolder) {
    folder = await getOrCreateFolder(
      game,
      trimmedFolder,
      'Actor',
      pack ? pack.collection : '',
    );
  }

  const memberQueries = normalizeMemberQueries(member_ids ?? payload.memberIds);
  const members = [];
  const seenUuids = new Set();

  for (const q of memberQueries) {
    const actor = findActor(game, q);
    let resolvedUuid = actor?.uuid || '';
    if (!resolvedUuid && /^(Actor|Compendium)\./.test(q)) {
      const fromUuidFn = foundry.utils?.fromUuid ?? globalThis.fromUuid;
      if (typeof fromUuidFn === 'function') {
        try {
          const doc = await fromUuidFn(q);
          resolvedUuid = doc?.uuid || q;
        } catch (_) {
          resolvedUuid = q;
        }
      } else {
        resolvedUuid = q;
      }
    }
    if (resolvedUuid && !seenUuids.has(resolvedUuid)) {
      seenUuids.add(resolvedUuid);
      members.push({ uuid: resolvedUuid });
    }
  }

  const resolvedIdentifier =
    String(identifier ?? '').trim() ||
    (typeof trimmedName.slugify === 'function'
      ? trimmedName.slugify({ strict: true })
      : slugifyCompendiumName(trimmedName));

  const rawProgressMax = payload.progress_max ?? payload.progressMax ?? 50;
  const parsedProgressMax = Number(rawProgressMax);
  const resolvedProgressMax = Number.isFinite(parsedProgressMax)
    ? parsedProgressMax
    : 50;

  let resolvedCap = null;
  if (cap !== null && cap !== undefined && cap !== '') {
    const parsedCap = Number(cap);
    if (Number.isFinite(parsedCap) && parsedCap > 0) {
      resolvedCap = parsedCap;
    }
  }

  const resolvedImg =
    String(img ?? '').trim() || 'systems/dnd5e/icons/svg/actors/faction.svg';
  const resolvedKind = String(kind ?? '').trim() || 'faction';
  const resolvedColor = String(color ?? '').trim() || '#c7a600';

  const factionData = {
    name: trimmedName,
    type: 'faction',
    img: resolvedImg,
    folder,
    system: {
      identifier: resolvedIdentifier,
      type: { value: resolvedKind },
      description: {
        full: String(description ?? ''),
        summary: String(summary ?? ''),
      },
      ranks: systemRanks,
      members,
    },
    flags: {
      'faction-standing': {
        color: resolvedColor,
        progressMax: resolvedProgressMax,
        cap: resolvedCap,
        ranks: flagRanks,
      },
    },
  };

  const targetIdfLower = resolvedIdentifier.toLowerCase();
  const targetNameLower = trimmedName.toLowerCase();

  let doc = null;
  if (pack) {
    const index = await pack.getIndex({ fields: ['system.identifier'] });
    const entries = Array.from(index || []);
    const matchingEntry =
      (targetIdfLower &&
        entries.find((entry) => {
          const entryIdf = String(
            entry?.system?.identifier ?? entry?.['system.identifier'] ?? '',
          ).toLowerCase();
          return entryIdf === targetIdfLower;
        })) ||
      entries.find(
        (entry) => String(entry?.name ?? '').toLowerCase() === targetNameLower,
      ) ||
      null;

    if (matchingEntry) {
      const existingDoc = await pack.getDocument(matchingEntry._id);
      if (existingDoc && existingDoc.type === 'faction') {
        doc = await applyFactionUpdate(
          existingDoc,
          factionData,
          systemRanks,
          flagRanks,
          trimmedFolder,
          folder,
        );
      } else if (existingDoc) {
        const ActorCls =
          pack.documentClass ??
          foundry.utils?.getDocumentClass?.('Actor') ??
          Actor;
        await ActorCls.deleteDocuments([existingDoc.id], {
          pack: pack.collection,
        });
      }
    }

    if (!doc) {
      doc = await Actor.implementation.create(factionData, {
        pack: pack.collection,
        renderSheet: false,
      });
    }
  } else {
    const existingWorldFaction =
      game.actors.find(
        (a) =>
          a.type === 'faction' &&
          String(a.system?.identifier ?? '').toLowerCase() === targetIdfLower,
      ) ||
      game.actors.find(
        (a) =>
          a.type === 'faction' &&
          String(a.name ?? '').toLowerCase() === targetNameLower,
      ) ||
      null;

    if (existingWorldFaction) {
      doc = await applyFactionUpdate(
        existingWorldFaction,
        factionData,
        systemRanks,
        flagRanks,
        trimmedFolder,
        folder,
      );
    } else {
      doc = await Actor.implementation.create(factionData, {
        renderSheet: false,
      });
    }
  }

  return {
    createdOrUpdated: true,
    packId: pack?.collection ?? null,
    id: doc.id,
    name: doc.name,
    identifier: resolvedIdentifier,
    ranksCount: normalizedRanks.length,
    membersCount: members.length,
  };
}

registerTool('upsert_faction', upsertFaction);
