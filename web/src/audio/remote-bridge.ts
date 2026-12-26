import { EffectIdNum } from './presets';

export interface RemoteStatePayload {
  type: 'state';
  activePresetIdx: number;
  freeze: boolean;
  bypassAll: boolean;
  panicMute: boolean;
  presets: { name: string }[];
  stomps: { id: EffectIdNum; name: string; bypassed: boolean }[];
}

export interface RemoteCommand {
  action:
    | 'hello'
    | 'toggleFreeze'
    | 'killWet'
    | 'toggleBypassAll'
    | 'togglePanicMute'
    | 'selectPreset'
    | 'toggleStomp';
  idx?: number;
  id?: EffectIdNum;
}

export type RemoteMode = 'cloud' | 'lan';

const RELAY_ORIGIN = 'https://ntfy.sh';
const RELAY_WS_ORIGIN = 'wss://ntfy.sh';
const SESSION_STORAGE_KEY = 'trombone-dsp-remote-session';

export function generateRemoteSessionId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let token = '';
  for (const b of bytes) token += alphabet[b % alphabet.length];
  return `tdsp-${token}`;
}

export function getOrCreateRemoteSessionId(): string {
  try {
    const existing = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (existing && /^tdsp-[a-z0-9]{6,16}$/.test(existing)) return existing;
    const fresh = generateRemoteSessionId();
    sessionStorage.setItem(SESSION_STORAGE_KEY, fresh);
    return fresh;
  } catch {
    return generateRemoteSessionId();
  }
}

export function saveRemoteSessionId(id: string): void {
  try {
    sessionStorage.setItem(SESSION_STORAGE_KEY, id);
  } catch {
    // ignore storage failures
  }
}

export function buildRemotePairingUrl(sessionId: string): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('remote', sessionId);
  return url.toString();
}

function parseRelayMessage<T>(raw: unknown): T | null {
  try {
    const outer = JSON.parse(String(raw)) as { event?: string; message?: string };
    if (outer?.event !== 'message' || typeof outer.message !== 'string') return null;
    return JSON.parse(outer.message) as T;
  } catch {
    return null;
  }
}

async function publishRelay(topic: string, payload: unknown): Promise<void> {
  // Sending JSON as text/plain avoids CORS preflight on public ntfy.sh relays.
  await fetch(`${RELAY_ORIGIN}/${encodeURIComponent(topic)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify(payload),
  });
}

/**
 * Local LAN WebSocket bridge (`npm run remote` in `web/`).
 * Works offline on a local Wi-Fi network without internet access.
 */
export class PhoneRemoteBridge {
  private ws: WebSocket | null = null;
  public onStatus?: (status: string, lanUrl: string | null) => void;
  public onCommand?: (cmd: RemoteCommand) => void;

  async connect(port = 5174): Promise<void> {
    if (this.ws && this.ws.readyState <= 1) return;

    let lanUrl: string | null = null;
    try {
      const resp = await fetch(`http://localhost:${port}/info`);
      if (resp.ok) {
        const info = (await resp.json()) as { lanUrl: string };
        lanUrl = info.lanUrl;
      }
    } catch {
      this.onStatus?.('Bridge not running (run `npm run remote` in web/)', null);
      return;
    }

    const ws = new WebSocket(`ws://localhost:${port}/ws?role=host`);
    this.ws = ws;

    ws.onopen = () => {
      this.onStatus?.('Connected', lanUrl);
    };

    ws.onclose = () => {
      this.onStatus?.('Disconnected', lanUrl);
      this.ws = null;
    };

    ws.onerror = () => {
      this.onStatus?.('Bridge error', lanUrl);
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg?.type === 'cmd') {
          this.onCommand?.(msg as RemoteCommand);
        }
      } catch {
        // ignore invalid frames
      }
    };
  }

  disconnect(): void {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  sendState(state: RemoteStatePayload): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(state));
    }
  }
}

/**
 * Serverless HTTPS/WSS relay for GitHub Pages (zero backend required).
 * Uses ephemeral session-scoped pub/sub topics over `ntfy.sh`.
 */
export class CloudRemoteBridge {
  private ws: WebSocket | null = null;
  private sessionId: string | null = null;
  private lastState: RemoteStatePayload | null = null;
  private pushTimer: number | null = null;
  public onStatus?: (status: string, pairUrl: string | null) => void;
  public onCommand?: (cmd: RemoteCommand) => void;

  connect(sessionId: string): void {
    this.disconnect();
    this.sessionId = sessionId;
    const pairUrl = buildRemotePairingUrl(sessionId);
    this.onStatus?.('Connecting…', pairUrl);

    try {
      const cmdTopic = `${sessionId}-cmd`;
      const ws = new WebSocket(`${RELAY_WS_ORIGIN}/${encodeURIComponent(cmdTopic)}/ws`);
      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.onStatus?.('Connected', pairUrl);
        if (this.lastState) this.sendState(this.lastState);
      };

      ws.onerror = () => {
        if (this.ws !== ws) return;
        this.onStatus?.('Relay unavailable', pairUrl);
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.onStatus?.('Disconnected', pairUrl);
      };

      ws.onmessage = (ev) => {
        const msg = parseRelayMessage<RemoteCommand & { type?: string }>(ev.data);
        if (msg?.type === 'cmd') {
          if (msg.action === 'hello' && this.lastState) {
            this.sendStateImmediate(this.lastState);
          } else {
            this.onCommand?.(msg);
          }
        }
      };
    } catch {
      this.onStatus?.('Relay unavailable', pairUrl);
    }
  }

  disconnect(): void {
    if (this.pushTimer !== null) {
      window.clearTimeout(this.pushTimer);
      this.pushTimer = null;
    }
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      old.close();
    }
    this.sessionId = null;
  }

  sendState(state: RemoteStatePayload): void {
    this.lastState = state;
    if (!this.sessionId || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.pushTimer !== null) window.clearTimeout(this.pushTimer);
    this.pushTimer = window.setTimeout(() => {
      this.pushTimer = null;
      if (this.lastState) this.sendStateImmediate(this.lastState);
    }, 80);
  }

  private sendStateImmediate(state: RemoteStatePayload): void {
    if (!this.sessionId) return;
    void publishRelay(`${this.sessionId}-state`, state).catch(() => {
      // Ignore transient publish errors so live audio is never interrupted.
    });
  }
}

/**
 * Lightweight phone client used by `<td-remote-view>` when opened with `?remote=<sessionId>`.
 */
export class CloudRemoteClient {
  private ws: WebSocket | null = null;
  private sessionId: string;
  public onStatus?: (status: 'connecting' | 'connected' | 'offline') => void;
  public onState?: (state: RemoteStatePayload) => void;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
  }

  connect(): void {
    this.disconnect();
    this.onStatus?.('connecting');
    try {
      const stateTopic = `${this.sessionId}-state`;
      const ws = new WebSocket(`${RELAY_WS_ORIGIN}/${encodeURIComponent(stateTopic)}/ws`);
      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.onStatus?.('connected');
        void this.sendCommand({ action: 'hello' });
      };

      ws.onerror = () => {
        if (this.ws !== ws) return;
        this.onStatus?.('offline');
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.onStatus?.('offline');
      };

      ws.onmessage = (ev) => {
        const msg = parseRelayMessage<RemoteStatePayload>(ev.data);
        if (msg?.type === 'state') {
          this.onState?.(msg);
        }
      };
    } catch {
      this.onStatus?.('offline');
    }
  }

  disconnect(): void {
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      old.close();
    }
  }

  async sendCommand(cmd: RemoteCommand): Promise<void> {
    try {
      await publishRelay(`${this.sessionId}-cmd`, { type: 'cmd', ...cmd });
    } catch {
      this.onStatus?.('offline');
    }
  }
}
