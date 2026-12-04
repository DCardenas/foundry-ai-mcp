import { BRIDGE_URL } from '../bridge_url.js';
import { bridgeFetch } from '../bridge_client.js';

let lastPollOkAt = null;

export function ensureStatusStack() {
  let stack = document.getElementById('ai-companion-status-stack');
  if (stack) return stack;

  stack = document.createElement('div');
  stack.id = 'ai-companion-status-stack';

  const playersEl = document.getElementById('players');
  if (playersEl?.parentElement) {
    playersEl.parentElement.insertBefore(stack, playersEl);
  } else {
    document.body.appendChild(stack);
  }
  return stack;
}

export function mountBridgeStatusIndicator() {
  if (!game.user?.isGM) return;
  if (document.getElementById('ai-companion-bridge-status')) return;

  const badge = document.createElement('div');
  badge.id = 'ai-companion-bridge-status';
  badge.className = 'ai-status-pill ai-bridge-badge is-connecting';
  badge.innerHTML = `
    <span class="ai-status-dot ai-bridge-dot"></span>
    <span class="ai-bridge-label">MCP Bridge: Connecting...</span>
  `;
  badge.title = 'Click to test MCP bridge health';

  badge.addEventListener('click', async () => {
    try {
      const res = await bridgeFetch('/health', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setBridgeStatus('connected');
      ui.notifications.info(
        `AI Companion Bridge OK (queued: ${data.queued ?? 0}, pending: ${data.pending ?? 0})`,
      );
    } catch (err) {
      setBridgeStatus('disconnected', err.message);
      ui.notifications.error(`AI Companion Bridge unreachable: ${err.message}`);
    }
  });

  const stack = ensureStatusStack();
  stack.appendChild(badge);
}

export function setBridgeStatus(state, detail = '') {
  const badge = document.getElementById('ai-companion-bridge-status');
  if (!badge) return;

  badge.classList.remove('is-connected', 'is-connecting', 'is-disconnected');
  badge.classList.add(`is-${state}`);

  const label = badge.querySelector('.ai-bridge-label');
  if (state === 'connected') {
    lastPollOkAt = new Date();
    label.textContent = 'MCP Bridge: Online';
    badge.title = `Connected to ${BRIDGE_URL}\nLast poll: ${lastPollOkAt.toLocaleTimeString()}\nClick to ping /health`;
  } else if (state === 'connecting') {
    label.textContent = 'MCP Bridge: Reconnecting...';
    badge.title = `Reconnecting to ${BRIDGE_URL}...`;
  } else {
    label.textContent = 'MCP Bridge: Offline';
    badge.title = `Bridge error: ${detail || 'Unreachable'}\nClick to retry /health`;
  }
}
