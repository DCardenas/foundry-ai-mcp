import { searchFaTokens } from '../fa_helpers.js';
import { registerTool } from '../registry.js';

async function searchFaTokensTool(game, payload = {}) {
  const result = await searchFaTokens(game, {
    query: payload.query ?? '',
    limit: payload.limit ?? 15,
    size: payload.size ?? '',
    folder: payload.folder ?? '',
    refresh: Boolean(payload.refresh),
  });
  delete result._entries;

  if (result.totalIndexed === 0) {
    return {
      ...result,
      hint:
        'No token images were found in FA Nexus cloud catalog or local folders. Check FA Nexus cloud/folder settings or pass an explicit `folder` path.',
    };
  }

  return result;
}

registerTool('search_fa_tokens', searchFaTokensTool);
