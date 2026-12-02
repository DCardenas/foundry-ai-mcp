import { findActor, findScene } from '../helpers.js';
import { registerTool } from '../registry.js';

async function spawnTokens(game, payload = {}) {
  const rawQuery = String(payload.scene_query ?? '').trim();
  const scene = findScene(game, rawQuery, true);
  if (!scene) {
    return {
      error: rawQuery
        ? `Scene not found: ${rawQuery}`
        : 'No active scene to spawn tokens onto.',
    };
  }

  const gridSize = scene.grid?.size || 100;
  const defaultX = Math.floor((scene.width || 2000) / 2);
  const defaultY = Math.floor((scene.height || 2000) / 2);
  const tokenDocs = [];

  for (const spec of payload.spawns || []) {
    const actor = findActor(game, spec.actor);
    if (!actor) return { error: `Actor not found for spawn: ${spec.actor}` };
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

registerTool('spawn_tokens', spawnTokens);
