import { findActor } from '../helpers.js';
import { registerTool } from '../registry.js';

async function createFaction(game, payload = {}) {
  const {
    name,
    identifier,
    kind = 'faction',
    description = '',
    img = 'systems/dnd5e/icons/svg/actors/faction.svg',
    color = '#c7a600',
    progressMax = 50,
    cap = null,
    ranks = [], // [{ name, minScore, renown, description, icon }]
    memberIds = [],
    folder_name = '',
  } = payload;

  const normalizedRanks = Array.isArray(ranks)
    ? ranks
    : ranks && typeof ranks === 'object'
      ? Object.values(ranks)
      : [];

  const systemRanks = {};
  const flagRanks = {};

  for (const r of normalizedRanks) {
    const rankId = foundry.utils.randomID();
    const rawRenown = r?.minScore ?? r?.renown ?? 1;
    const parsedRenown = Number(rawRenown);

    systemRanks[rankId] = {
      name: r.name,
      renown: Number.isFinite(parsedRenown) ? parsedRenown : 1,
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
    .map((q) => findActor(game, q))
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
    ranksCount: normalizedRanks.length,
    membersCount: members.length,
  };
}

registerTool('create_faction', createFaction);
