import { BRIDGE_URL } from './bridge_url.js';

export const MODULE_ID = 'ai-companion';

export function registerBridgeSettings() {
  game.settings.register(MODULE_ID, 'bridgeToken', {
    name: 'MCP Bridge Token',
    hint: 'Shared secret matching FOUNDRY_BRIDGE_TOKEN on the MCP server. Stored only in this browser.',
    scope: 'client',
    config: true,
    type: String,
    default: '',
  });
}

function getBridgeToken() {
  try {
    return String(game.settings.get(MODULE_ID, 'bridgeToken') || '').trim();
  } catch (_) {
    return '';
  }
}

/** fetch() against the MCP bridge with the shared X-Bridge-Token header attached. */
export function bridgeFetch(path, options = {}) {
  const headers = new Headers(options.headers || {});
  const token = getBridgeToken();
  if (token) headers.set('X-Bridge-Token', token);
  return fetch(`${BRIDGE_URL}${path}`, { ...options, headers });
}
