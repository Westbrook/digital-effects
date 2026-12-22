#!/usr/bin/env node
import http from 'node:http';
import crypto from 'node:crypto';
import os from 'node:os';

const PORT = Number(process.env.REMOTE_PORT || 5174);

function getLanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return '127.0.0.1';
}

const clients = new Set(); // { socket, role: 'host' | 'phone' }
let latestState = null;

function encodeWsFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function broadcast(sender, text) {
  const frame = encodeWsFrame(text);
  for (const c of clients) {
    if (c !== sender && !c.socket.destroyed) {
      c.socket.write(frame);
    }
  }
}

function handleWsData(client, chunk) {
  client.buffer = Buffer.concat([client.buffer, chunk]);
  while (client.buffer.length >= 2) {
    const b0 = client.buffer[0];
    const b1 = client.buffer[1];
    const opcode = b0 & 0x0f;
    if (opcode === 0x8) {
      client.socket.end();
      return;
    }
    const masked = (b1 & 0x80) !== 0;
    let payloadLen = b1 & 0x7f;
    let offset = 2;
    if (payloadLen === 126) {
      if (client.buffer.length < 4) return;
      payloadLen = client.buffer.readUInt16BE(2);
      offset = 4;
    } else if (payloadLen === 127) {
      if (client.buffer.length < 10) return;
      payloadLen = Number(client.buffer.readBigUInt64BE(2));
      offset = 10;
    }
    const maskLen = masked ? 4 : 0;
    if (client.buffer.length < offset + maskLen + payloadLen) return;

    const mask = masked ? client.buffer.subarray(offset, offset + 4) : null;
    const data = Buffer.from(client.buffer.subarray(offset + maskLen, offset + maskLen + payloadLen));
    if (mask) {
      for (let i = 0; i < data.length; i++) {
        data[i] ^= mask[i % 4];
      }
    }
    client.buffer = client.buffer.subarray(offset + maskLen + payloadLen);

    if (opcode === 0x9) {
      // Ping -> Pong
      client.socket.write(Buffer.from([0x8a, 0x00]));
      continue;
    }

    if (opcode === 0x1) {
      const text = data.toString('utf8');
      try {
        const msg = JSON.parse(text);
        if (msg.type === 'state') {
          latestState = msg;
        }
      } catch {
        // ignore non-JSON
      }
      broadcast(client, text);
    }
  }
}

const PHONE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <title>Trombone DSP — Phone Remote</title>
  <style>
    :root { color-scheme: dark; --bg: #0b0d12; --s: #141821; --s2: #1c222e; --b: #2a3345; --t: #f1f5f9; --m: #94a3b8; --a: #f59e0b; --g: #22c55e; --r: #ef4444; --c: #22d3ee; }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: var(--bg); color: var(--t); padding: 14px; }
    .wrap { max-width: 520px; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; }
    .top { display: flex; justify-content: space-between; align-items: center; }
    h1 { margin: 0; font-size: 1.1rem; }
    .pill { font-size: 0.78rem; padding: 5px 10px; border-radius: 999px; background: var(--s2); border: 1px solid var(--b); color: var(--m); }
    .pill.ok { color: var(--g); border-color: rgba(34,197,94,0.45); }
    .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .grid3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; }
    button { min-height: 58px; border-radius: 12px; border: 1px solid var(--b); background: var(--s2); color: var(--t); font-size: 0.92rem; font-weight: 700; touch-action: manipulation; padding: 10px; cursor: pointer; }
    button.on { background: rgba(34,197,94,0.2); border-color: var(--g); color: #dcfce7; }
    button.sel { background: rgba(245,158,11,0.18); border-color: var(--a); color: #fef3c7; }
    button.freeze { background: rgba(6,182,212,0.24); border-color: var(--c); color: #cffafe; }
    button.danger { background: rgba(239,68,68,0.18); border-color: rgba(239,68,68,0.55); color: #fecaca; }
    button.danger.on { background: var(--r); color: #fff; }
    .card { background: var(--s); border: 1px solid var(--b); border-radius: 14px; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
    h2 { margin: 0; font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--m); }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="top">
      <h1>Trombone Remote</h1>
      <span id="conn" class="pill">Connecting...</span>
    </div>
    <div class="grid2">
      <button id="r-freeze">FREEZE</button>
      <button id="r-kill" class="danger">KILL WET</button>
      <button id="r-bypass">BYPASS ALL</button>
      <button id="r-mute" class="danger">PANIC MUTE</button>
    </div>
    <div class="card">
      <h2>Presets</h2>
      <div id="presets" class="grid2">Waiting for laptop...</div>
    </div>
    <div class="card">
      <h2>Effect Stomps</h2>
      <div id="stomps" class="grid3"></div>
    </div>
  </div>
  <script>
    const connEl = document.getElementById('conn');
    const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws?role=phone');
    const sendCmd = (cmd) => { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'cmd', ...cmd })); };

    document.getElementById('r-freeze').onclick = () => sendCmd({ action: 'toggleFreeze' });
    document.getElementById('r-kill').onclick = () => sendCmd({ action: 'killWet' });
    document.getElementById('r-bypass').onclick = () => sendCmd({ action: 'toggleBypassAll' });
    document.getElementById('r-mute').onclick = () => sendCmd({ action: 'togglePanicMute' });

    ws.onopen = () => { connEl.textContent = 'Paired'; connEl.classList.add('ok'); };
    ws.onclose = () => { connEl.textContent = 'Disconnected'; connEl.classList.remove('ok'); };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type !== 'state') return;
      document.getElementById('r-freeze').classList.toggle('freeze', !!msg.freeze);
      document.getElementById('r-bypass').classList.toggle('on', !!msg.bypassAll);
      document.getElementById('r-mute').classList.toggle('on', !!msg.panicMute);

      const pEl = document.getElementById('presets');
      pEl.innerHTML = (msg.presets || []).map((p, i) =>
        '<button class="' + (i === msg.activePresetIdx ? 'sel' : '') + '" data-p="' + i + '">' + p.name + '</button>'
      ).join('');
      pEl.querySelectorAll('[data-p]').forEach(b => b.onclick = () => sendCmd({ action: 'selectPreset', idx: Number(b.dataset.p) }));

      const sEl = document.getElementById('stomps');
      sEl.innerHTML = (msg.stomps || []).map(s =>
        '<button class="' + (!s.bypassed ? 'on' : '') + '" data-s="' + s.id + '">' + s.name + '</button>'
      ).join('');
      sEl.querySelectorAll('[data-s]').forEach(b => b.onclick = () => sendCmd({ action: 'toggleStomp', id: Number(b.dataset.s) }));
    };
  </script>
</body>
</html>`;

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.url === '/info') {
    const lanIp = getLanIp();
    let phones = 0;
    let hosts = 0;
    for (const c of clients) {
      if (c.role === 'phone') phones++;
      else hosts++;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ lanUrl: `http://${lanIp}:${PORT}`, port: PORT, phones, hosts }));
    return;
  }

  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(PHONE_HTML);
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }
  const accept = crypto
    .createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');

  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '\r\n',
    ].join('\r\n')
  );

  const url = new URL(req.url || '/', `http://localhost:${PORT}`);
  const role = url.searchParams.get('role') === 'host' ? 'host' : 'phone';
  const client = { socket, role, buffer: Buffer.alloc(0) };
  clients.add(client);

  if (role === 'phone' && latestState) {
    socket.write(encodeWsFrame(JSON.stringify(latestState)));
  }

  socket.on('data', (chunk) => handleWsData(client, chunk));
  socket.on('close', () => clients.delete(client));
  socket.on('error', () => clients.delete(client));
});

server.listen(PORT, '0.0.0.0', () => {
  const lanIp = getLanIp();
  console.log(`Phone Remote Bridge running:`);
  console.log(`  Phone URL (same Wi-Fi): http://${lanIp}:${PORT}`);
  console.log(`  WebSocket Endpoint:     ws://localhost:${PORT}/ws?role=host`);
});
