import { BRIDGE_URL } from './bridge_url.js';
import { bridgeFetch, registerBridgeSettings } from './bridge_client.js';
import { ObsClient, registerObsSettings } from './obs_client.js';
import { getTool } from './tools/index.js';
import { mountBridgeStatusIndicator, setBridgeStatus } from './ui/badge.js';
import { mountObsStatusIndicator, setObsStatus } from './ui/obs_badge.js';

let isPolling = false;
// Mutating commands run strictly in arrival order; read-only commands run concurrently.
let writeChain = Promise.resolve();
let obsClient = null;

/** Only one GM client should consume bridge commands, otherwise multiple tabs split the queue. */
function isPrimaryGM() {
  if (!game.user?.isGM) return false;
  const activeGM = game.users?.activeGM;
  return activeGM ? activeGM.id === game.user.id : true;
}

async function handleBridgeCommand(cmd) {
  const { action, payload = {} } = cmd;
  const tool = getTool(action);
  if (!tool) {
    return { error: `Unknown bridge action: ${action}` };
  }
  return await tool(game, payload);
}

async function runAndReport(cmd) {
  let result = null;
  let error = null;
  try {
    result = await handleBridgeCommand(cmd);
  } catch (err) {
    error = err?.message || String(err);
  }
  try {
    await bridgeFetch('/result', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: cmd.id, result, error }),
    });
  } catch (err) {
    console.error(`AI Companion | Failed to post result for ${cmd.action}:`, err);
  }
}

function dispatchCommands(commands) {
  for (const cmd of commands) {
    if (cmd.readOnly) {
      runAndReport(cmd);
    } else {
      writeChain = writeChain.then(() => runAndReport(cmd));
    }
  }
}

async function pollBridgeLoop() {
  if (isPolling) return;
  isPolling = true;
  console.log(`AI Companion | Polling Python MCP bridge at ${BRIDGE_URL}`);

  while (isPolling) {
    if (!isPrimaryGM()) {
      console.log('AI Companion | Another GM is the active bridge client; pausing polling.');
      setBridgeStatus('disconnected', 'Another GM client is handling the bridge');
      break;
    }
    try {
      const res = await bridgeFetch('/poll?batch=1', { method: 'GET' });
      if (res.status === 401) {
        setBridgeStatus('disconnected', 'Unauthorized: check the MCP Bridge Token module setting');
        await new Promise((r) => setTimeout(r, 15000));
        continue;
      }
      if (!res.ok) {
        setBridgeStatus('disconnected', `HTTP ${res.status}`);
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }
      setBridgeStatus('connected');
      const data = await res.json();
      const commands = Array.isArray(data.commands)
        ? data.commands
        : data.command
          ? [data.command]
          : [];
      if (commands.length > 0) dispatchCommands(commands);
    } catch (err) {
      setBridgeStatus('disconnected', err.message);
      await new Promise((r) => setTimeout(r, 5000));
      setBridgeStatus('connecting');
    }
  }
  isPolling = false;
}

Hooks.once('init', () => {
  registerBridgeSettings();
  registerObsSettings(() => {
    if (obsClient) obsClient.start();
  });
});

Hooks.once('ready', () => {
  if (!game.user?.isGM) return;
  mountBridgeStatusIndicator();
  obsClient = new ObsClient((state) => setObsStatus(state));
  mountObsStatusIndicator(obsClient);
  obsClient.start();
  pollBridgeLoop();
});

// Re-evaluate bridge ownership when GMs join or leave.
Hooks.on('userConnected', () => {
  if (game.user?.isGM && isPrimaryGM()) pollBridgeLoop();
});
