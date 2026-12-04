import { ensureStatusStack } from './badge.js';

let elapsedTimer = null;
let latestState = null;

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

async function confirmStopRecording() {
  const title = 'Stop OBS Recording?';
  const content = '<p>Are you sure you want to stop the active OBS recording?</p>';

  if (foundry?.applications?.api?.DialogV2?.confirm) {
    return Boolean(
      await foundry.applications.api.DialogV2.confirm({
        window: { title },
        content,
        yes: { label: 'Stop Recording', icon: 'fa-solid fa-stop' },
        no: { label: 'Keep Recording', default: true },
        rejectClose: false,
      }),
    );
  }

  if (typeof Dialog?.confirm === 'function') {
    return Boolean(
      await Dialog.confirm({
        title,
        content,
        defaultYes: false,
      }),
    );
  }

  return window.confirm('Stop the active OBS recording?');
}

function updateElapsedDisplay() {
  if (!latestState) return;
  const badge = document.getElementById('ai-companion-obs-status');
  if (!badge) return;
  const label = badge.querySelector('.ai-obs-label');
  if (!label) return;

  if (latestState.connection === 'connected' && latestState.recording && !latestState.recordPaused) {
    const ms = latestState.recordStartedAt
      ? Date.now() - latestState.recordStartedAt
      : latestState.recordElapsedMs || 0;
    label.textContent = `REC ${formatDuration(ms)}`;
  }
}

function syncElapsedTimer(state) {
  const shouldTick = state.connection === 'connected' && state.recording && !state.recordPaused;
  if (shouldTick && elapsedTimer === null) {
    elapsedTimer = setInterval(updateElapsedDisplay, 1000);
  } else if (!shouldTick && elapsedTimer !== null) {
    clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
}

export function mountObsStatusIndicator(obsClient) {
  if (!game.user?.isGM) return;
  if (document.getElementById('ai-companion-obs-status')) return;

  const badge = document.createElement('div');
  badge.id = 'ai-companion-obs-status';
  badge.className = 'ai-status-pill ai-obs-badge is-connecting';
  badge.innerHTML = `
    <div class="ai-obs-main" role="button" tabindex="0">
      <span class="ai-status-dot ai-obs-dot"></span>
      <span class="ai-obs-label">OBS: Connecting...</span>
      <span class="ai-obs-live-pill" hidden>LIVE</span>
    </div>
    <button type="button" class="ai-obs-rec-btn" hidden></button>
  `;

  const mainArea = badge.querySelector('.ai-obs-main');
  const recBtn = badge.querySelector('.ai-obs-rec-btn');

  const handleMainClick = async () => {
    if (!latestState) return;
    if (latestState.connection === 'connected') {
      await obsClient.refreshStatus();
      const parts = [
        latestState.recording
          ? latestState.recordPaused
            ? 'Recording: Paused'
            : 'Recording: Active'
          : 'Recording: Off',
        latestState.streaming ? 'Stream: Live' : 'Stream: Offline',
      ];
      ui.notifications.info(`OBS Connected (${parts.join(' · ')})`);
    } else if (latestState.connection === 'auth_error') {
      ui.notifications.warn(latestState.detail || 'Check OBS WebSocket Password in Module Settings.');
      obsClient.reconnectNow();
    } else {
      obsClient.reconnectNow();
    }
  };

  mainArea.addEventListener('click', handleMainClick);
  mainArea.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      handleMainClick();
    }
  });

  recBtn.addEventListener('click', async (ev) => {
    ev.stopPropagation();
    if (!latestState || latestState.connection !== 'connected' || latestState.busy) return;

    if (latestState.recording) {
      const confirmed = await confirmStopRecording();
      if (!confirmed) return;
      try {
        await obsClient.stopRecording();
        ui.notifications.info('OBS recording stopped.');
      } catch (err) {
        ui.notifications.error(`Failed to stop OBS recording: ${err?.message || err}`);
      }
    } else {
      try {
        await obsClient.startRecording();
        ui.notifications.info('OBS recording started.');
      } catch (err) {
        ui.notifications.error(`Failed to start OBS recording: ${err?.message || err}`);
      }
    }
  });

  const stack = ensureStatusStack();
  stack.prepend(badge);
}

export function setObsStatus(state) {
  latestState = state;
  const badge = document.getElementById('ai-companion-obs-status');
  if (!badge) return;

  if (state.connection === 'disabled') {
    badge.hidden = true;
    syncElapsedTimer(state);
    return;
  }
  badge.hidden = false;

  badge.classList.remove(
    'is-connecting',
    'is-disconnected',
    'is-auth-error',
    'is-idle',
    'is-recording',
    'is-paused',
    'is-live',
  );

  const label = badge.querySelector('.ai-obs-label');
  const livePill = badge.querySelector('.ai-obs-live-pill');
  const recBtn = badge.querySelector('.ai-obs-rec-btn');
  const mainArea = badge.querySelector('.ai-obs-main');

  livePill.hidden = true;
  recBtn.hidden = true;
  recBtn.disabled = Boolean(state.busy);

  if (state.connection === 'connecting') {
    badge.classList.add('is-connecting');
    label.textContent = 'OBS: Connecting...';
    mainArea.title = state.detail || 'Connecting to OBS WebSocket...';
  } else if (state.connection === 'auth_error') {
    badge.classList.add('is-auth-error');
    label.textContent = 'OBS: Auth Error';
    mainArea.title = `${state.detail || 'Authentication failed'}\nClick to retry`;
  } else if (state.connection !== 'connected') {
    badge.classList.add('is-disconnected');
    label.textContent = 'OBS: Offline';
    mainArea.title = `${state.detail || 'OBS WebSocket unreachable'}\nEnable Tools → WebSocket Server Settings in OBS.\nClick to retry`;
  } else {
    // Connected to OBS
    if (state.streaming) {
      badge.classList.add('is-live');
      livePill.hidden = false;
      livePill.textContent = state.streamReconnecting ? 'LIVE…' : 'LIVE';
    }

    if (state.recording && state.recordPaused) {
      badge.classList.add('is-paused');
      label.textContent = `PAUSED ${formatDuration(state.recordElapsedMs || 0)}`;
      recBtn.hidden = false;
      recBtn.textContent = '■ Stop';
      recBtn.className = 'ai-obs-rec-btn is-stop';
      recBtn.title = 'Stop OBS recording';
    } else if (state.recording) {
      badge.classList.add('is-recording');
      const ms = state.recordStartedAt
        ? Date.now() - state.recordStartedAt
        : state.recordElapsedMs || 0;
      label.textContent = `REC ${formatDuration(ms)}`;
      recBtn.hidden = false;
      recBtn.textContent = '■ Stop';
      recBtn.className = 'ai-obs-rec-btn is-stop';
      recBtn.title = 'Stop OBS recording';
    } else {
      badge.classList.add('is-idle');
      label.textContent = state.streaming ? 'Not Recording' : 'OBS: Not Recording';
      recBtn.hidden = false;
      recBtn.textContent = '● Rec';
      recBtn.className = 'ai-obs-rec-btn is-start';
      recBtn.title = 'Start OBS recording';
    }

    const recSummary = state.recording
      ? state.recordPaused
        ? 'Recording: Paused'
        : 'Recording: Active'
      : 'Recording: Off';
    const streamSummary = state.streaming
      ? state.streamReconnecting
        ? 'Stream: Reconnecting'
        : 'Stream: Live'
      : 'Stream: Offline';
    mainArea.title = `OBS Connected\n${recSummary}\n${streamSummary}\nClick to refresh status`;
  }

  syncElapsedTimer(state);
}
