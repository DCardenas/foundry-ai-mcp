import { serializeSceneSummary } from '../helpers.js';
import { registerTool } from '../registry.js';

function listScenes(game, payload = {}) {
  const folderQuery = String(payload.folder || '')
    .trim()
    .toLowerCase();
  const navOnly = Boolean(payload.navigation_only);

  let scenes = Array.from(game.scenes || []);
  if (folderQuery) {
    scenes = scenes.filter((s) => {
      const fName = s.folder?.name?.toLowerCase() || '';
      return fName === folderQuery || fName.includes(folderQuery);
    });
  }
  if (navOnly) {
    scenes = scenes.filter((s) => Boolean(s.navigation));
  }

  return {
    count: scenes.length,
    activeSceneId: game.scenes?.active?.id ?? null,
    viewedSceneId: game.scenes?.viewed?.id ?? null,
    scenes: scenes.map(serializeSceneSummary),
  };
}

registerTool('list_scenes', listScenes);
