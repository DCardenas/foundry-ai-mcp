import { findActor } from './helpers.js';
import { registerTool } from './registry.js';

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
    ranksCount: ranks.length,
    membersCount: members.length,
  };
}

registerTool('create_faction', createFaction);
