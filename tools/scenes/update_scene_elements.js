import {
  findScene,
  prepareLightDocumentData,
  prepareNoteDocumentData,
  prepareRegionDocumentData,
  prepareWallDocumentData,
  serializeSceneSummary,
} from '../helpers.js';
import { registerTool } from '../registry.js';
import {
  cellCenter,
  cellRangeToRect,
  cellToWorld,
  getSceneBounds,
  parseCellLabel,
} from '../spatial_helpers.js';

function expandRegionCellSpec(rawSpec, bounds) {
  if (!rawSpec || typeof rawSpec !== 'object') return rawSpec;
  const spec = { ...rawSpec };

  const expandShape = (s) => {
    if (!s || typeof s !== 'object') return s;
    if (s.cell_range) {
      const rect = cellRangeToRect(bounds, s.cell_range);
      if (!rect) throw new Error(`Invalid region cell_range: ${s.cell_range}`);
      return {
        type: 'rectangle',
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        ...(s.rotation ? { rotation: Number(s.rotation) } : {}),
        ...(s.hole ? { hole: true } : {}),
      };
    }
    if (Array.isArray(s.cell_polygon) && s.cell_polygon.length >= 3) {
      const pts = [];
      for (const lbl of s.cell_polygon) {
        const parsed = parseCellLabel(lbl);
        if (!parsed) throw new Error(`Invalid cell in cell_polygon: ${lbl}`);
        const ctr = cellCenter(bounds, parsed.col, parsed.row);
        pts.push(Math.round(ctr.x), Math.round(ctr.y));
      }
      return {
        type: 'polygon',
        points: pts,
        ...(s.hole ? { hole: true } : {}),
      };
    }
    return s;
  };

  if (Array.isArray(spec.shapes)) {
    spec.shapes = spec.shapes.map(expandShape);
  } else if (spec.cell_range || Array.isArray(spec.cell_polygon)) {
    spec.shapes = [expandShape(spec)];
  }

  return spec;
}

const SHAPE_TYPE_MAP = {
  r: 'r',
  rect: 'r',
  rectangle: 'r',
  box: 'r',
  e: 'e',
  ellipse: 'e',
  circle: 'e',
  oval: 'e',
  p: 'p',
  poly: 'p',
  polygon: 'p',
  line: 'p',
};

function prepareDrawingDocumentData(raw = {}) {
  const rawType = String(raw.shape_type ?? raw.shape?.type ?? 'r')
    .trim()
    .toLowerCase();
  const shapeType = SHAPE_TYPE_MAP[rawType] || 'r';
  const width = Number(raw.width ?? raw.shape?.width ?? 200);
  const height = Number(raw.height ?? raw.shape?.height ?? 200);
  const shape = {
    type: shapeType,
    width,
    height,
  };
  if (Array.isArray(raw.points ?? raw.shape?.points)) {
    shape.points = (raw.points ?? raw.shape.points).map(Number);
  }

  const fillColor = raw.fill_color ?? raw.fillColor ?? null;
  const doc = {
    x: Number(raw.x ?? 0),
    y: Number(raw.y ?? 0),
    elevation: Number(raw.elevation ?? 0),
    rotation: Number(raw.rotation ?? 0),
    shape,
    strokeWidth: Number(raw.stroke_width ?? raw.strokeWidth ?? 4),
    strokeColor: String(raw.stroke_color ?? raw.strokeColor ?? '#ffffff'),
    strokeAlpha: Number(raw.stroke_alpha ?? raw.strokeAlpha ?? 1),
    fillType: fillColor ? 1 : 0,
    fillColor: fillColor || '#000000',
    fillAlpha: Number(raw.fill_alpha ?? raw.fillAlpha ?? (fillColor ? 0.25 : 0)),
    text: String(raw.text ?? ''),
    fontSize: Number(raw.font_size ?? raw.fontSize ?? 32),
    textColor: String(raw.text_color ?? raw.textColor ?? '#ffffff'),
    hidden: Boolean(raw.hidden),
    locked: Boolean(raw.locked),
  };
  return doc;
}

function prepareTileDocumentData(raw = {}) {
  const src = String(raw.src ?? raw.texture?.src ?? '').trim();
  if (!src) {
    throw new Error("Tile spec requires an asset path in 'src'.");
  }
  return {
    texture: { src },
    x: Number(raw.x ?? 0),
    y: Number(raw.y ?? 0),
    width: Math.max(10, Number(raw.width ?? 200)),
    height: Math.max(10, Number(raw.height ?? 200)),
    elevation: Number(raw.elevation ?? (raw.overhead ? 20 : 0)),
    rotation: Number(raw.rotation ?? 0),
    alpha: raw.alpha !== undefined ? Math.min(1, Math.max(0, Number(raw.alpha))) : 1,
    hidden: Boolean(raw.hidden),
    locked: Boolean(raw.locked),
  };
}

function findEmbeddedNote(scene, query) {
  const raw = String(query ?? '').trim();
  if (!raw) return null;
  const q = raw.toLowerCase();
  return (
    scene.notes.get(raw) ||
    scene.notes.find(
      (n) =>
        (n.text || n.label || '').toLowerCase() === q ||
        n.entry?.name?.toLowerCase() === q,
    ) ||
    scene.notes.find(
      (n) =>
        (n.text || n.label || '').toLowerCase().includes(q) ||
        n.entry?.name?.toLowerCase().includes(q),
    ) ||
    null
  );
}

function findEmbeddedToken(scene, query) {
  const raw = String(query ?? '').trim();
  if (!raw) return null;
  const q = raw.toLowerCase();
  return (
    scene.tokens.get(raw) ||
    scene.tokens.find((t) => t.name?.toLowerCase() === q) ||
    scene.tokens.find((t) => t.name?.toLowerCase().includes(q)) ||
    null
  );
}

function findEmbeddedRegion(scene, query) {
  const raw = String(query ?? '').trim();
  if (!raw || !scene.regions) return null;
  const q = raw.toLowerCase();
  return (
    scene.regions.get(raw) ||
    scene.regions.find((r) => r.name?.toLowerCase() === q) ||
    scene.regions.find((r) => r.name?.toLowerCase().includes(q)) ||
    null
  );
}

async function updateSceneElements(game, payload = {}) {
  const rawQuery = String(payload.query ?? '').trim();
  const scene = findScene(game, rawQuery, true);
  if (!scene) {
    return {
      error: rawQuery
        ? `Scene not found: ${rawQuery}`
        : 'No active scene found to update elements on.',
    };
  }

  const summary = {
    wallsAdded: 0,
    wallsUpdated: 0,
    wallsRemoved: 0,
    lightsAdded: 0,
    lightsUpdated: 0,
    lightsRemoved: 0,
    notesAdded: 0,
    notesUpdated: 0,
    notesRemoved: 0,
    drawingsAdded: 0,
    drawingsRemoved: 0,
    tilesAdded: 0,
    tilesRemoved: 0,
    regionsAdded: 0,
    regionsUpdated: 0,
    regionsRemoved: 0,
    tokensUpdated: 0,
    tokensRemoved: 0,
  };

  try {
    // --- Walls ---
    if (payload.clear_all_walls && scene.walls.size > 0) {
      const allIds = scene.walls.map((w) => w.id);
      await scene.deleteEmbeddedDocuments('Wall', allIds);
      summary.wallsRemoved += allIds.length;
    } else if (Array.isArray(payload.walls_to_remove) && payload.walls_to_remove.length > 0) {
      const validIds = payload.walls_to_remove
        .map((id) => String(id).trim())
        .filter((id) => scene.walls.has(id));
      if (validIds.length > 0) {
        await scene.deleteEmbeddedDocuments('Wall', validIds);
        summary.wallsRemoved += validIds.length;
      }
    }

    if (Array.isArray(payload.walls_to_update) && payload.walls_to_update.length > 0) {
      const wallPatches = [];
      for (const spec of payload.walls_to_update) {
        const targetId = String(spec.id ?? spec._id ?? '').trim();
        if (!targetId || !scene.walls.has(targetId)) {
          return { error: `Wall ID not found on scene "${scene.name}": ${targetId}` };
        }
        const prepared = prepareWallDocumentData(spec, true);
        wallPatches.push({ _id: targetId, ...prepared });
      }
      if (wallPatches.length > 0) {
        await scene.updateEmbeddedDocuments('Wall', wallPatches);
        summary.wallsUpdated += wallPatches.length;
      }
    }

    if (Array.isArray(payload.walls_to_add) && payload.walls_to_add.length > 0) {
      const wallDocs = payload.walls_to_add.map((w) => prepareWallDocumentData(w, false));
      const created = await scene.createEmbeddedDocuments('Wall', wallDocs);
      summary.wallsAdded += created.length;
    }

    // --- Ambient Lights ---
    if (payload.clear_all_lights && scene.lights.size > 0) {
      const allIds = scene.lights.map((l) => l.id);
      await scene.deleteEmbeddedDocuments('AmbientLight', allIds);
      summary.lightsRemoved += allIds.length;
    } else if (Array.isArray(payload.lights_to_remove) && payload.lights_to_remove.length > 0) {
      const validIds = payload.lights_to_remove
        .map((id) => String(id).trim())
        .filter((id) => scene.lights.has(id));
      if (validIds.length > 0) {
        await scene.deleteEmbeddedDocuments('AmbientLight', validIds);
        summary.lightsRemoved += validIds.length;
      }
    }

    if (Array.isArray(payload.lights_to_update) && payload.lights_to_update.length > 0) {
      const lightPatches = [];
      for (const spec of payload.lights_to_update) {
        const targetId = String(spec.id ?? spec._id ?? '').trim();
        if (!targetId || !scene.lights.has(targetId)) {
          return { error: `Light ID not found on scene "${scene.name}": ${targetId}` };
        }
        const prepared = prepareLightDocumentData(spec, true);
        const flatPatch = { _id: targetId };
        for (const [k, v] of Object.entries(prepared)) {
          if (k === 'config' && v && typeof v === 'object') {
            Object.assign(flatPatch, foundry.utils.flattenObject({ config: v }));
          } else {
            flatPatch[k] = v;
          }
        }
        lightPatches.push(flatPatch);
      }
      if (lightPatches.length > 0) {
        await scene.updateEmbeddedDocuments('AmbientLight', lightPatches);
        summary.lightsUpdated += lightPatches.length;
      }
    }

    if (Array.isArray(payload.lights_to_add) && payload.lights_to_add.length > 0) {
      const lightDocs = payload.lights_to_add.map((l) => prepareLightDocumentData(l, false));
      const created = await scene.createEmbeddedDocuments('AmbientLight', lightDocs);
      summary.lightsAdded += created.length;
    }

    // --- Map Notes / Pins ---
    if (payload.clear_all_notes && scene.notes.size > 0) {
      const allIds = scene.notes.map((n) => n.id);
      await scene.deleteEmbeddedDocuments('Note', allIds);
      summary.notesRemoved += allIds.length;
    } else if (Array.isArray(payload.notes_to_remove) && payload.notes_to_remove.length > 0) {
      const idsToDelete = new Set();
      for (const q of payload.notes_to_remove) {
        const found = findEmbeddedNote(scene, q);
        if (found) idsToDelete.add(found.id);
      }
      if (idsToDelete.size > 0) {
        const arr = Array.from(idsToDelete);
        await scene.deleteEmbeddedDocuments('Note', arr);
        summary.notesRemoved += arr.length;
      }
    }

    if (Array.isArray(payload.notes_to_update) && payload.notes_to_update.length > 0) {
      const notePatches = [];
      for (const spec of payload.notes_to_update) {
        const noteDoc = findEmbeddedNote(scene, spec.id ?? spec._id ?? spec.query);
        if (!noteDoc) {
          return {
            error: `Note not found on scene "${scene.name}": ${spec.id ?? spec.query}`,
          };
        }
        const prepared = prepareNoteDocumentData(game, spec, true);
        const flatPatch = { _id: noteDoc.id };
        for (const [k, v] of Object.entries(prepared)) {
          if (k === 'texture' && v && typeof v === 'object') {
            Object.assign(flatPatch, foundry.utils.flattenObject({ texture: v }));
          } else {
            flatPatch[k] = v;
          }
        }
        notePatches.push(flatPatch);
      }
      if (notePatches.length > 0) {
        await scene.updateEmbeddedDocuments('Note', notePatches);
        summary.notesUpdated += notePatches.length;
      }
    }

    if (Array.isArray(payload.notes_to_add) && payload.notes_to_add.length > 0) {
      const noteDocs = payload.notes_to_add.map((n) =>
        prepareNoteDocumentData(game, n, false),
      );
      const created = await scene.createEmbeddedDocuments('Note', noteDocs);
      summary.notesAdded += created.length;
    }

    // --- Drawings ---
    if (payload.clear_all_drawings && scene.drawings.size > 0) {
      const allIds = scene.drawings.map((d) => d.id);
      await scene.deleteEmbeddedDocuments('Drawing', allIds);
      summary.drawingsRemoved += allIds.length;
    } else if (
      Array.isArray(payload.drawings_to_remove) &&
      payload.drawings_to_remove.length > 0
    ) {
      const idsToDelete = new Set();
      for (const raw of payload.drawings_to_remove) {
        const q = String(raw).trim();
        const qLower = q.toLowerCase();
        const found =
          scene.drawings.get(q) ||
          scene.drawings.find((d) => (d.text || '').toLowerCase() === qLower) ||
          scene.drawings.find((d) => (d.text || '').toLowerCase().includes(qLower));
        if (found) idsToDelete.add(found.id);
      }
      if (idsToDelete.size > 0) {
        const arr = Array.from(idsToDelete);
        await scene.deleteEmbeddedDocuments('Drawing', arr);
        summary.drawingsRemoved += arr.length;
      }
    }

    if (Array.isArray(payload.drawings_to_add) && payload.drawings_to_add.length > 0) {
      const drawingDocs = payload.drawings_to_add.map(prepareDrawingDocumentData);
      const created = await scene.createEmbeddedDocuments('Drawing', drawingDocs);
      summary.drawingsAdded += created.length;
    }

    // --- Tiles ---
    if (payload.clear_all_tiles && scene.tiles.size > 0) {
      const allIds = scene.tiles.map((t) => t.id);
      await scene.deleteEmbeddedDocuments('Tile', allIds);
      summary.tilesRemoved += allIds.length;
    } else if (Array.isArray(payload.tiles_to_remove) && payload.tiles_to_remove.length > 0) {
      const validIds = payload.tiles_to_remove
        .map((id) => String(id).trim())
        .filter((id) => scene.tiles.has(id));
      if (validIds.length > 0) {
        await scene.deleteEmbeddedDocuments('Tile', validIds);
        summary.tilesRemoved += validIds.length;
      }
    }

    if (Array.isArray(payload.tiles_to_add) && payload.tiles_to_add.length > 0) {
      const tileDocs = payload.tiles_to_add.map(prepareTileDocumentData);
      const created = await scene.createEmbeddedDocuments('Tile', tileDocs);
      summary.tilesAdded += created.length;
    }

    // --- Regions ---
    if (scene.regions) {
      const sceneBounds =
        (Array.isArray(payload.regions_to_add) && payload.regions_to_add.length > 0) ||
        (Array.isArray(payload.regions_to_update) && payload.regions_to_update.length > 0)
          ? getSceneBounds(scene)
          : null;

      if (payload.clear_all_regions && scene.regions.size > 0) {
        const allIds = scene.regions.map((r) => r.id);
        await scene.deleteEmbeddedDocuments('Region', allIds);
        summary.regionsRemoved += allIds.length;
      } else if (
        Array.isArray(payload.regions_to_remove) &&
        payload.regions_to_remove.length > 0
      ) {
        const idsToDelete = new Set();
        for (const q of payload.regions_to_remove) {
          const found = findEmbeddedRegion(scene, q);
          if (found) idsToDelete.add(found.id);
        }
        if (idsToDelete.size > 0) {
          const arr = Array.from(idsToDelete);
          await scene.deleteEmbeddedDocuments('Region', arr);
          summary.regionsRemoved += arr.length;
        }
      }

      if (
        Array.isArray(payload.regions_to_update) &&
        payload.regions_to_update.length > 0
      ) {
        const regionPatches = [];
        for (const spec of payload.regions_to_update) {
          const regionDoc = findEmbeddedRegion(
            scene,
            spec.id ?? spec._id ?? spec.query ?? spec.name,
          );
          if (!regionDoc) {
            return {
              error: `Region not found on scene "${scene.name}": ${spec.id ?? spec.query ?? spec.name}`,
            };
          }
          const expanded = expandRegionCellSpec(spec, sceneBounds);
          const prepared = prepareRegionDocumentData(expanded, true);
          regionPatches.push({ _id: regionDoc.id, ...prepared });
        }
        if (regionPatches.length > 0) {
          await scene.updateEmbeddedDocuments('Region', regionPatches);
          summary.regionsUpdated += regionPatches.length;
        }
      }

      if (
        Array.isArray(payload.regions_to_add) &&
        payload.regions_to_add.length > 0
      ) {
        const regionDocs = payload.regions_to_add.map((r) =>
          prepareRegionDocumentData(expandRegionCellSpec(r, sceneBounds), false),
        );
        const created = await scene.createEmbeddedDocuments('Region', regionDocs);
        summary.regionsAdded += created.length;
      }
    }

    // --- Tokens (update / remove existing placed tokens) ---
    if (Array.isArray(payload.tokens_to_update) && payload.tokens_to_update.length > 0) {
      const tokenBounds = getSceneBounds(scene);
      const tokenPatches = [];
      for (const spec of payload.tokens_to_update) {
        const tok = findEmbeddedToken(scene, spec.id ?? spec._id ?? spec.query);
        if (!tok) {
          return {
            error: `Token not found on scene "${scene.name}": ${spec.id ?? spec.query}`,
          };
        }
        const patch = { _id: tok.id };
        if (spec.cell) {
          const parsed = parseCellLabel(spec.cell);
          if (!parsed) {
            return { error: `Invalid cell label for token update: ${spec.cell}` };
          }
          const pos = cellToWorld(tokenBounds, parsed.col, parsed.row);
          patch.x = pos.x;
          patch.y = pos.y;
        }
        if (spec.x !== undefined) patch.x = Number(spec.x);
        if (spec.y !== undefined) patch.y = Number(spec.y);
        if (spec.elevation !== undefined) patch.elevation = Number(spec.elevation);
        if (spec.rotation !== undefined) patch.rotation = Number(spec.rotation);
        if (spec.hidden !== undefined) patch.hidden = Boolean(spec.hidden);
        if (spec.disposition !== undefined) patch.disposition = Number(spec.disposition);
        if (spec.width !== undefined) patch.width = Number(spec.width);
        if (spec.height !== undefined) patch.height = Number(spec.height);
        if (spec.name !== undefined || spec.new_name !== undefined) {
          patch.name = String(spec.new_name ?? spec.name);
        }
        tokenPatches.push(patch);
      }
      if (tokenPatches.length > 0) {
        await scene.updateEmbeddedDocuments('Token', tokenPatches);
        summary.tokensUpdated += tokenPatches.length;
      }
    }

    if (Array.isArray(payload.tokens_to_remove) && payload.tokens_to_remove.length > 0) {
      const idsToDelete = new Set();
      for (const raw of payload.tokens_to_remove) {
        const q = String(raw).trim();
        const qLower = q.toLowerCase();
        if (scene.tokens.has(q)) {
          idsToDelete.add(q);
          continue;
        }
        const matches = scene.tokens.filter(
          (t) =>
            t.name?.toLowerCase() === qLower ||
            t.name?.toLowerCase().includes(qLower),
        );
        if (payload.delete_all_token_matches) {
          for (const m of matches) idsToDelete.add(m.id);
        } else if (matches.length > 0) {
          idsToDelete.add(matches[0].id);
        }
      }
      if (idsToDelete.size > 0) {
        const arr = Array.from(idsToDelete);
        await scene.deleteEmbeddedDocuments('Token', arr);
        summary.tokensRemoved += arr.length;
      }
    }
  } catch (err) {
    return { error: err.message || String(err) };
  }

  const nonZeroChanges = {};
  for (const [k, v] of Object.entries(summary)) {
    if (v > 0) nonZeroChanges[k] = v;
  }

  return {
    sceneId: scene.id,
    sceneName: scene.name,
    changes: nonZeroChanges,
    counts: serializeSceneSummary(scene).counts,
  };
}

registerTool('update_scene_elements', updateSceneElements);
