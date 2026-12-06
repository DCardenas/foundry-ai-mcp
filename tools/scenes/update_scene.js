import {
  detectImageDimensions,
  findScene,
  getOrCreateFolder,
  normalizeGridType,
  refreshSceneThumbnail,
  serializeSceneSummary,
  uploadMapBase64,
} from '../helpers.js';
import { registerTool } from '../registry.js';

async function updateScene(game, payload = {}) {
  const rawQuery = String(payload.query ?? '').trim();
  const scene = findScene(game, rawQuery, true);
  if (!scene) {
    return {
      error: rawQuery
        ? `Scene not found: ${rawQuery}`
        : 'No viewed or active scene found to update.',
    };
  }

  const updateData = foundry.utils.deepClone(payload.updates || {});
  const hasV12Schema = Boolean(Scene.implementation?.schema?.fields?.environment);

  if (payload.new_name) {
    updateData.name = String(payload.new_name).trim();
  }
  if (payload.clear_folder) {
    updateData.folder = null;
  } else if (payload.folder) {
    const folderId = await getOrCreateFolder(game, payload.folder, 'Scene');
    if (folderId) updateData.folder = folderId;
  }

  if (payload.navigation !== undefined && payload.navigation !== null) {
    updateData.navigation = Boolean(payload.navigation);
  }
  if (payload.nav_name !== undefined && payload.nav_name !== null) {
    updateData.navName = String(payload.nav_name);
  }

  let bgChanged = false;
  let newBgSrc = null;
  if (payload.clear_background) {
    updateData['background.src'] = null;
    bgChanged = true;
  } else if (payload.background_base64) {
    const safeSlug = scene.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const filename =
      payload.background_filename || `${safeSlug || scene.id}-${Date.now()}.png`;
    newBgSrc = await uploadMapBase64(payload.background_base64, filename);
    updateData['background.src'] = newBgSrc;
    bgChanged = true;
  } else if (payload.background_path) {
    newBgSrc = String(payload.background_path).trim();
    updateData['background.src'] = newBgSrc;
    bgChanged = true;
  }

  if (payload.width !== undefined && payload.width !== null && Number(payload.width) > 0) {
    updateData.width = Math.round(Number(payload.width));
  }
  if (payload.height !== undefined && payload.height !== null && Number(payload.height) > 0) {
    updateData.height = Math.round(Number(payload.height));
  }

  if (
    payload.auto_fit_image &&
    newBgSrc &&
    updateData.width === undefined &&
    updateData.height === undefined
  ) {
    const detected = await detectImageDimensions(newBgSrc);
    if (detected) {
      updateData.width = detected.width;
      updateData.height = detected.height;
    }
  }

  if (payload.padding !== undefined && payload.padding !== null) {
    updateData.padding = Math.min(0.5, Math.max(0, Number(payload.padding)));
  }
  if (payload.background_color) {
    updateData.backgroundColor = String(payload.background_color);
  }
  if (payload.background_offset_x !== undefined && payload.background_offset_x !== null) {
    updateData['background.offsetX'] = Number(payload.background_offset_x);
  }
  if (payload.background_offset_y !== undefined && payload.background_offset_y !== null) {
    updateData['background.offsetY'] = Number(payload.background_offset_y);
  }

  const grid = payload.grid && typeof payload.grid === 'object' ? payload.grid : {};
  if (grid.type !== undefined) {
    const normalizedType = normalizeGridType(grid.type);
    if (normalizedType === null) {
      return {
        error: `Invalid grid.type "${grid.type}". Expected 'square', 'gridless', 'hex_odd_r', 'hex_even_r', 'hex_odd_q', 'hex_even_q', or 0..5.`,
      };
    }
    updateData['grid.type'] = normalizedType;
  }
  if (grid.size !== undefined) {
    updateData['grid.size'] = Math.max(20, Math.round(Number(grid.size)));
  }
  if (grid.distance !== undefined) {
    updateData['grid.distance'] = Number(grid.distance);
  }
  if (grid.units !== undefined) {
    updateData['grid.units'] = String(grid.units);
  }
  if (grid.color !== undefined) {
    updateData['grid.color'] = String(grid.color);
  }
  if (grid.alpha !== undefined) {
    updateData['grid.alpha'] = Math.min(1, Math.max(0, Number(grid.alpha)));
  }
  if (grid.thickness !== undefined) {
    updateData['grid.thickness'] = Number(grid.thickness);
  }
  if (grid.style !== undefined) {
    updateData['grid.style'] = String(grid.style);
  }
  if (grid.offsetX !== undefined && updateData['background.offsetX'] === undefined) {
    updateData['background.offsetX'] = Number(grid.offsetX);
  }
  if (grid.offsetY !== undefined && updateData['background.offsetY'] === undefined) {
    updateData['background.offsetY'] = Number(grid.offsetY);
  }

  if (payload.token_vision !== undefined && payload.token_vision !== null) {
    updateData.tokenVision = Boolean(payload.token_vision);
  }
  if (payload.fog_exploration !== undefined && payload.fog_exploration !== null) {
    if (hasV12Schema) {
      updateData['fog.exploration'] = Boolean(payload.fog_exploration);
    } else {
      updateData.fogExploration = Boolean(payload.fog_exploration);
    }
  }
  if (payload.global_light !== undefined && payload.global_light !== null) {
    if (hasV12Schema) {
      updateData['environment.globalLight.enabled'] = Boolean(payload.global_light);
    } else {
      updateData.globalLight = Boolean(payload.global_light);
    }
  }
  if (payload.darkness !== undefined && payload.darkness !== null) {
    const val = Math.min(1, Math.max(0, Number(payload.darkness)));
    if (hasV12Schema) {
      updateData['environment.darknessLevel'] = val;
    } else {
      updateData.darkness = val;
    }
  }

  if (payload.playlist_name) {
    const pq = String(payload.playlist_name).trim();
    if (pq.toLowerCase() === 'none') {
      updateData.playlist = null;
    } else {
      const pqLower = pq.toLowerCase();
      const pl =
        game.playlists.get(pq) ||
        game.playlists.find((p) => p.name?.toLowerCase() === pqLower) ||
        game.playlists.find((p) => p.name?.toLowerCase().includes(pqLower));
      if (!pl) return { error: `Playlist not found: ${pq}` };
      updateData.playlist = pl.id;
    }
  }

  if (payload.journal_name) {
    const jq = String(payload.journal_name).trim();
    if (jq.toLowerCase() === 'none') {
      updateData.journal = null;
    } else {
      const jqLower = jq.toLowerCase();
      const journal =
        game.journal.get(jq) ||
        game.journal.find((j) => j.name?.toLowerCase() === jqLower) ||
        game.journal.find((j) => j.name?.toLowerCase().includes(jqLower));
      if (!journal) return { error: `Journal not found: ${jq}` };
      updateData.journal = journal.id;
    }
  }

  if (Object.keys(updateData).length > 0) {
    await scene.update(updateData);
  }

  if (bgChanged && scene.background?.src) {
    await refreshSceneThumbnail(scene);
  }

  if (payload.reset_fog && typeof scene.resetFog === 'function') {
    await scene.resetFog();
  }

  let stoppedAllPlaylists = false;
  if (payload.stop_all_playlists) {
    for (const pl of game.playlists) {
      if (pl.playing) await pl.stopAll();
    }
    stoppedAllPlaylists = true;
  }

  let playingPlaylist = null;
  if (payload.play_playlist) {
    const playQ = String(payload.play_playlist).trim();
    const playQLower = playQ.toLowerCase();
    const plToPlay =
      game.playlists.get(playQ) ||
      game.playlists.find((p) => p.name?.toLowerCase() === playQLower) ||
      game.playlists.find((p) => p.name?.toLowerCase().includes(playQLower));
    if (!plToPlay) return { error: `Playlist not found: ${playQ}` };
    await plToPlay.playAll();
    playingPlaylist = plToPlay.name;
  }

  if (payload.activate) {
    await scene.activate();
  } else if (payload.view) {
    await scene.view();
  }

  const out = {
    updated: true,
    resetFog: Boolean(payload.reset_fog),
    activated: Boolean(payload.activate),
    viewed: Boolean(payload.view),
    ...serializeSceneSummary(scene),
  };
  if (stoppedAllPlaylists) out.stoppedAllPlaylists = true;
  if (playingPlaylist) out.playingPlaylist = playingPlaylist;
  return out;
}

registerTool('update_scene', updateScene);
