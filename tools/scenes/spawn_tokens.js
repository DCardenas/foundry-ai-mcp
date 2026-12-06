import { resolveFaTokenPaths } from '../fa_helpers.js';
import { findActor, findScene, normalizeTokenDisplayMode } from '../helpers.js';
import { registerTool } from '../registry.js';
import {
  buildOccupiedSet,
  buildSceneSpatialModel,
  findSmartTokenPositions,
} from '../spatial_helpers.js';

async function spawnTokens(game, payload = {}) {
  const rawQuery = String(payload.scene_query ?? '').trim();
  const scene = findScene(game, rawQuery, true);
  if (!scene) {
    return {
      error: rawQuery
        ? `Scene not found: ${rawQuery}`
        : 'No viewed or active scene to spawn tokens onto.',
    };
  }

  const spawns = Array.isArray(payload.spawns) ? payload.spawns : [];
  if (spawns.length === 0) {
    return { error: 'No spawn entries provided in `spawns`.' };
  }

  const model = buildSceneSpatialModel(scene);
  const occupiedSet = buildOccupiedSet(scene, model.bounds);
  const tokenDocs = [];
  const placementMeta = [];
  const allWarnings = [];
  let totalDownloadedFa = 0;

  for (const spec of spawns) {
    const actor = findActor(game, spec.actor);
    if (!actor) return { error: `Actor not found for spawn: ${spec.actor}` };

    const count = Math.max(
      1,
      Number(spec.count || (Array.isArray(spec.cells) && spec.cells.length > 0 ? spec.cells.length : 1)),
    );
    const proto = actor.prototypeToken?.toObject
      ? actor.prototypeToken.toObject()
      : {};
    const tokW = Number(spec.width ?? proto.width ?? 1) || 1;
    const tokH = Number(spec.height ?? proto.height ?? 1) || 1;

    const { positions, warnings } = findSmartTokenPositions(
      scene,
      model,
      spec,
      count,
      tokW,
      tokH,
      occupiedSet,
    );
    if (warnings.length > 0) {
      allWarnings.push(...warnings.map((w) => `${actor.name}: ${w}`));
    }

    let resolvedImgs = [];
    const requestedArt = spec.token_img ?? spec.fa_token ?? '';
    if (requestedArt) {
      const artRes = await resolveFaTokenPaths(game, requestedArt, count, {
        folder: spec.fa_folder,
      });
      resolvedImgs = artRes.paths;
      totalDownloadedFa += Number(artRes.downloadedCount || 0);
      if (artRes.warning) {
        allWarnings.push(`${actor.name}: ${artRes.warning}`);
      }
      if (spec.update_actor_token && resolvedImgs[0]) {
        try {
          await actor.update({ 'prototypeToken.texture.src': resolvedImgs[0] });
        } catch (_) {}
      }
    }

    for (let i = 0; i < count; i++) {
      const pos = positions[i];
      const overrides = {
        actorId: actor.id,
        name: spec.name
          ? count > 1
            ? `${spec.name} ${i + 1}`
            : spec.name
          : proto.name || actor.name,
        x: pos.x,
        y: pos.y,
        hidden: Boolean(spec.hidden),
      };
      if (resolvedImgs[i]) {
        overrides.texture = { ...(proto.texture || {}), src: resolvedImgs[i] };
        // Keep top-down FA art cleanly rendered even if the actor has Dynamic Token Ring enabled
        if (proto.ring?.enabled) {
          overrides.ring = {
            ...proto.ring,
            enabled: false,
          };
        }
      }
      if (spec.width !== undefined) overrides.width = tokW;
      if (spec.height !== undefined) overrides.height = tokH;
      if (spec.elevation !== undefined) overrides.elevation = Number(spec.elevation);
      if (spec.rotation !== undefined) overrides.rotation = Number(spec.rotation);
      if (spec.disposition !== undefined) overrides.disposition = Number(spec.disposition);

      const explicitDisplayName = normalizeTokenDisplayMode(
        spec.display_name ?? spec.displayName,
      );
      if (explicitDisplayName !== null) {
        overrides.displayName = explicitDisplayName;
      } else if (Number(proto.displayName ?? 0) < 30) {
        // Default to HOVER (30 = "Hovered by Anyone") so players can see token names on hover
        overrides.displayName = 30;
      }

      const explicitDisplayBars = normalizeTokenDisplayMode(
        spec.display_bars ?? spec.displayBars,
      );
      if (explicitDisplayBars !== null) {
        overrides.displayBars = explicitDisplayBars;
      }

      const baseToken = foundry.utils.mergeObject(proto, overrides, {
        inplace: false,
      });
      tokenDocs.push(baseToken);
      placementMeta.push({
        cell: pos.cell || '',
        room: pos.room,
        regions: pos.regions || [],
        img: resolvedImgs[i] || '',
      });
    }
  }

  const created = await scene.createEmbeddedDocuments('Token', tokenDocs);
  const out = {
    scene: scene.name,
    spawned: created.map((t, idx) => {
      const entry = {
        id: t.id,
        name: t.name,
        x: t.x,
        y: t.y,
        hidden: t.hidden,
      };
      if (placementMeta[idx]?.cell) entry.cell = placementMeta[idx].cell;
      if (placementMeta[idx]?.room) entry.room = placementMeta[idx].room;
      if (placementMeta[idx]?.regions?.length > 0) {
        entry.regions = placementMeta[idx].regions;
      }
      if (placementMeta[idx]?.img) entry.img = placementMeta[idx].img;
      return entry;
    }),
  };
  if (totalDownloadedFa > 0) {
    out.downloadedFaTokens = totalDownloadedFa;
  }
  if (allWarnings.length > 0) {
    out.warnings = allWarnings;
  }
  return out;
}

registerTool('spawn_tokens', spawnTokens);
