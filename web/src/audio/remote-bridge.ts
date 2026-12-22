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
  action: 'toggleFreeze' | 'killWet' | 'toggleBypassAll' | 'togglePanicMute' | 'selectPreset' | 'toggleStomp';
  idx?: number;
  id?: EffectIdNum;
}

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
