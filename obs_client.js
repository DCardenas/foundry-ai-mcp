import { MODULE_ID } from './bridge_client.js';

// obs-websocket v5 opcodes & event subscription bitmasks
const OP_HELLO = 0;
const OP_IDENTIFY = 1;
const OP_IDENTIFIED = 2;
const OP_EVENT = 5;
const OP_REQUEST = 6;
const OP_REQUEST_RESPONSE = 7;

const EVENT_SUBSCRIPTION_OUTPUTS = 1 << 6; // StreamStateChanged & RecordStateChanged
const CLOSE_CODE_AUTH_FAILED = 4009;
const RECONNECT_DELAY_MS = 5000;
const REQUEST_TIMEOUT_MS = 5000;

async function sha256Base64(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const arr = new Uint8Array(digest);
  let binary = '';
  for (let i = 0; i < arr.length; i++) {
    binary += String.fromCharCode(arr[i]);
  }
  return btoa(binary);
}

async function computeObsAuth(password, salt, challenge) {
  const secret = await sha256Base64(password + salt);
  return await sha256Base64(secret + challenge);
}

export function getObsSettings() {
  try {
    return {
      enabled: Boolean(game.settings.get(MODULE_ID, 'obsEnabled')),
      url: String(game.settings.get(MODULE_ID, 'obsUrl') || 'ws://127.0.0.1:4455').trim(),
      password: String(game.settings.get(MODULE_ID, 'obsPassword') || ''),
    };
  } catch (_) {
    return { enabled: false, url: 'ws://127.0.0.1:4455', password: '' };
  }
}

export function registerObsSettings(onChange) {
  const notify = () => {
    if (typeof onChange === 'function') onChange();
  };

  game.settings.register(MODULE_ID, 'obsEnabled', {
    name: 'OBS Status Indicator',
    hint: 'Show OBS recording & streaming status in the bottom-left corner (requires OBS Tools → WebSocket Server Settings enabled).',
    scope: 'client',
    config: true,
    type: Boolean,
    default: true,
    onChange: notify,
  });

  game.settings.register(MODULE_ID, 'obsUrl', {
    name: 'OBS WebSocket URL',
    hint: 'Local obs-websocket v5 URL (default ws://127.0.0.1:4455). Stored only in this browser.',
    scope: 'client',
    config: true,
    type: String,
    default: 'ws://127.0.0.1:4455',
    onChange: notify,
  });

  game.settings.register(MODULE_ID, 'obsPassword', {
    name: 'OBS WebSocket Password',
    hint: 'Password from OBS Tools → WebSocket Server Settings (leave blank if authentication is disabled). Stored only in this browser.',
    scope: 'client',
    config: true,
    type: String,
    default: '',
    onChange: notify,
  });
}

export class ObsClient {
  constructor(onStateChange) {
    this.onStateChange = onStateChange;
    this.ws = null;
    this.reconnectTimer = null;
    this.stopped = true;
    this.nextRequestId = 1;
    this.pendingRequests = new Map();
    this.state = this._initialState();
  }

  _initialState() {
    return {
      connection: 'disconnected', // 'disabled' | 'connecting' | 'connected' | 'disconnected' | 'auth_error'
      detail: '',
      recording: false,
      recordPaused: false,
      recordStartedAt: null, // epoch ms when recording started (adjusted for initial duration)
      recordElapsedMs: 0,
      streaming: false,
      streamReconnecting: false,
      streamStartedAt: null,
      busy: false,
    };
  }

  _emit(patch) {
    this.state = { ...this.state, ...patch };
    if (typeof this.onStateChange === 'function') {
      this.onStateChange(this.state);
    }
  }

  start() {
    const { enabled, url } = getObsSettings();
    if (!enabled) {
      this.stop('disabled');
      return;
    }
    this.stopped = false;
    this._clearReconnect();
    this._closeSocket();

    if (!url || (!url.startsWith('ws://') && !url.startsWith('wss://'))) {
      this._emit({
        ...this._initialState(),
        connection: 'disconnected',
        detail: 'Invalid OBS WebSocket URL (expected ws:// or wss://)',
      });
      return;
    }

    this._connect();
  }

  stop(connectionState = 'disconnected') {
    this.stopped = true;
    this._clearReconnect();
    this._closeSocket();
    this._rejectAllPending('OBS client stopped');
    this._emit({
      ...this._initialState(),
      connection: connectionState,
    });
  }

  reconnectNow() {
    this.start();
  }

  _clearReconnect() {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  _closeSocket() {
    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      try {
        sock.close();
      } catch (_) {
        // ignore close errors
      }
    }
  }

  _rejectAllPending(reason) {
    for (const entry of this.pendingRequests.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    this.pendingRequests.clear();
  }

  _scheduleReconnect() {
    if (this.stopped) return;
    this._clearReconnect();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) this._connect();
    }, RECONNECT_DELAY_MS);
  }

  _connect() {
    if (this.stopped) return;
    const { url } = getObsSettings();
    this._emit({ connection: 'connecting', detail: `Connecting to ${url}...` });

    let ws;
    try {
      ws = new WebSocket(url);
    } catch (err) {
      this._emit({
        ...this._initialState(),
        connection: 'disconnected',
        detail: err?.message || 'Failed to open WebSocket',
      });
      this._scheduleReconnect();
      return;
    }

    this.ws = ws;

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      this._handleMessage(event.data);
    };

    ws.onerror = () => {
      // Browser WebSocket error events don't expose details; onclose handles state & retry.
    };

    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this._rejectAllPending('OBS connection closed');

      if (this.stopped) return;

      if (event.code === CLOSE_CODE_AUTH_FAILED) {
        this._emit({
          ...this._initialState(),
          connection: 'auth_error',
          detail: 'Authentication failed — check OBS WebSocket Password in Module Settings',
        });
        return; // Don't spam reconnects with a bad password
      }

      this._emit({
        ...this._initialState(),
        connection: 'disconnected',
        detail: event.reason || `Cannot reach OBS at ${url}`,
      });
      this._scheduleReconnect();
    };
  }

  async _handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (_) {
      return;
    }

    const { op, d } = msg;
    if (op === OP_HELLO) {
      await this._handleHello(d || {});
    } else if (op === OP_IDENTIFIED) {
      this._emit({ connection: 'connected', detail: '' });
      await this.refreshStatus();
    } else if (op === OP_EVENT) {
      this._handleEvent(d || {});
    } else if (op === OP_REQUEST_RESPONSE) {
      this._handleRequestResponse(d || {});
    }
  }

  async _handleHello(hello) {
    const identify = {
      rpcVersion: 1,
      eventSubscriptions: EVENT_SUBSCRIPTION_OUTPUTS,
    };

    if (hello.authentication) {
      const { password } = getObsSettings();
      if (!password) {
        this._closeSocket();
        this._emit({
          ...this._initialState(),
          connection: 'auth_error',
          detail: 'OBS requires a password — set OBS WebSocket Password in Module Settings',
        });
        return;
      }
      if (!globalThis.crypto?.subtle) {
        this._closeSocket();
        this._emit({
          ...this._initialState(),
          connection: 'auth_error',
          detail: 'Web Crypto unavailable in this browser context; disable OBS auth or use HTTPS/localhost',
        });
        return;
      }
      identify.authentication = await computeObsAuth(
        password,
        hello.authentication.salt,
        hello.authentication.challenge,
      );
    }

    this._send({ op: OP_IDENTIFY, d: identify });
  }

  _handleEvent(evt) {
    const { eventType, eventData = {} } = evt;
    if (eventType === 'RecordStateChanged') {
      const outputState = eventData.outputState || '';
      if (outputState === 'OBS_WEBSOCKET_OUTPUT_PAUSED') {
        const elapsed = this.state.recordStartedAt
          ? Math.max(0, Date.now() - this.state.recordStartedAt)
          : this.state.recordElapsedMs;
        this._emit({
          recording: true,
          recordPaused: true,
          recordStartedAt: null,
          recordElapsedMs: elapsed,
        });
      } else if (outputState === 'OBS_WEBSOCKET_OUTPUT_RESUMED') {
        this._emit({
          recording: true,
          recordPaused: false,
          recordStartedAt: Date.now() - (this.state.recordElapsedMs || 0),
        });
      } else if (
        outputState === 'OBS_WEBSOCKET_OUTPUT_STARTED' ||
        eventData.outputActive === true
      ) {
        this._emit({
          recording: true,
          recordPaused: false,
          recordStartedAt: Date.now(),
          recordElapsedMs: 0,
        });
      } else if (
        outputState === 'OBS_WEBSOCKET_OUTPUT_STOPPED' ||
        eventData.outputActive === false
      ) {
        this._emit({
          recording: false,
          recordPaused: false,
          recordStartedAt: null,
          recordElapsedMs: 0,
        });
      }
    } else if (eventType === 'StreamStateChanged') {
      const outputState = eventData.outputState || '';
      if (outputState === 'OBS_WEBSOCKET_OUTPUT_RECONNECTING') {
        this._emit({ streaming: true, streamReconnecting: true });
      } else if (
        outputState === 'OBS_WEBSOCKET_OUTPUT_STARTED' ||
        outputState === 'OBS_WEBSOCKET_OUTPUT_RECONNECTED' ||
        eventData.outputActive === true
      ) {
        this._emit({
          streaming: true,
          streamReconnecting: false,
          streamStartedAt: this.state.streamStartedAt || Date.now(),
        });
      } else if (
        outputState === 'OBS_WEBSOCKET_OUTPUT_STOPPED' ||
        eventData.outputActive === false
      ) {
        this._emit({
          streaming: false,
          streamReconnecting: false,
          streamStartedAt: null,
        });
      }
    }
  }

  _handleRequestResponse(res) {
    const entry = this.pendingRequests.get(res.requestId);
    if (!entry) return;
    this.pendingRequests.delete(res.requestId);
    clearTimeout(entry.timer);

    if (res.requestStatus?.result) {
      entry.resolve(res.responseData || {});
    } else {
      const comment = res.requestStatus?.comment || `OBS error ${res.requestStatus?.code ?? ''}`.trim();
      entry.reject(new Error(comment));
    }
  }

  _send(payload) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Not connected to OBS');
    }
    this.ws.send(JSON.stringify(payload));
  }

  request(requestType, requestData = undefined) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error('Not connected to OBS'));
        return;
      }
      const requestId = `req-${this.nextRequestId++}`;
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(new Error(`OBS request ${requestType} timed out`));
      }, REQUEST_TIMEOUT_MS);

      this.pendingRequests.set(requestId, { resolve, reject, timer });
      const d = requestData ? { requestType, requestId, requestData } : { requestType, requestId };
      try {
        this._send({ op: OP_REQUEST, d });
      } catch (err) {
        clearTimeout(timer);
        this.pendingRequests.delete(requestId);
        reject(err);
      }
    });
  }

  async refreshStatus() {
    try {
      const [rec, stream] = await Promise.all([
        this.request('GetRecordStatus'),
        this.request('GetStreamStatus'),
      ]);
      const recordPaused = Boolean(rec.outputPaused);
      const recording = Boolean(rec.outputActive) || recordPaused;
      const recDuration = Number(rec.outputDuration) || 0;
      const streaming = Boolean(stream.outputActive);
      const streamReconnecting = Boolean(stream.outputReconnecting);
      const streamDuration = Number(stream.outputDuration) || 0;

      this._emit({
        recording,
        recordPaused,
        recordStartedAt: recording && !recordPaused ? Date.now() - recDuration : null,
        recordElapsedMs: recDuration,
        streaming,
        streamReconnecting,
        streamStartedAt: streaming ? Date.now() - streamDuration : null,
      });
    } catch (err) {
      console.warn('AI Companion | Failed to fetch OBS status:', err);
    }
  }

  async startRecording() {
    if (this.state.busy) return;
    this._emit({ busy: true });
    try {
      await this.request('StartRecord');
    } finally {
      this._emit({ busy: false });
    }
  }

  async stopRecording() {
    if (this.state.busy) return;
    this._emit({ busy: true });
    try {
      await this.request('StopRecord');
    } finally {
      this._emit({ busy: false });
    }
  }
}
