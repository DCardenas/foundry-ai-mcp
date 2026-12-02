import { registerTool } from '../registry.js';

async function setSceneAtmosphere(game, payload = {}) {
  const scene = game.scenes.active;
  const result = {};

  if (
    payload.darkness !== null &&
    payload.darkness !== undefined &&
    scene
  ) {
    const val = Math.min(1, Math.max(0, Number(payload.darkness)));
    await scene.update({ 'environment.darknessLevel': val });
    result.scene = scene.name;
    result.darkness = val;
  }

  if (payload.stop_all) {
    for (const pl of game.playlists) {
      if (pl.playing) await pl.stopAll();
    }
    result.stoppedAllPlaylists = true;
  }

  if (payload.playlist_name) {
    const q = payload.playlist_name.toLowerCase();
    const pl =
      game.playlists.find((p) => p.name.toLowerCase() === q) ||
      game.playlists.find((p) => p.name.toLowerCase().includes(q));
    if (!pl)
      return { error: `Playlist not found: ${payload.playlist_name}` };
    await pl.playAll();
    result.playingPlaylist = pl.name;
  }

  return result;
}

registerTool('set_scene_atmosphere', setSceneAtmosphere);
