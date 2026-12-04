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

  if (result.totalIndexed === 0) {
    return {
      ...result,
      hint:
        'No token images were found in the scanned folders. Configure a local token folder in FA Nexus settings or pass an explicit `folder` path (e.g. "fa-nexus-tokens" or "tokens").',
    };
  }

  return result;
}

registerTool('search_fa_tokens', searchFaTokensTool);
