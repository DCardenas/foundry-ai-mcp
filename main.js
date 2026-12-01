import { getTool } from './tools/index.js';
import { mountBridgeStatusIndicator, setBridgeStatus } from './ui/badge.js';

const BRIDGE_URL = 'https://foundry.cardenas.family/foundry-bridge';
let isPolling = false;

async function handleBridgeCommand(cmd) {
  const { action, payload = {} } = cmd;
  const tool = getTool(action);
  if (!tool) {
    return { error: `Unknown bridge action: ${action}` };
  }
  return await tool(game, payload);
}

async function pollBridgeLoop() {
  if (isPolling) return;
  isPolling = true;
  console.log(`AI Companion | Polling Python MCP bridge at ${BRIDGE_URL}`);

  while (isPolling) {
    try {
      const res = await fetch(`${BRIDGE_URL}/poll`, { method: 'GET' });
      if (res.ok) {
        setBridgeStatus('connected');

        const data = await res.json();
        if (data.command) {
          let result = null;
          let error = null;
          try {
            result = await handleBridgeCommand(data.command);
          } catch (err) {
            error = err.message || String(err);
          }
          await fetch(`${BRIDGE_URL}/result`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: data.command.id,
              result,
              error,
            }),
          });
        }
      } else {
        setBridgeStatus('disconnected');
      }
    } catch (err) {
      setBridgeStatus('disconnected', err.message);
      await new Promise((r) => setTimeout(r, 5000));
      setBridgeStatus('connecting');
    }
  }
}

Hooks.once('ready', () => {
  if (!game.user?.isGM) return;
  mountBridgeStatusIndicator();
  pollBridgeLoop();
});
