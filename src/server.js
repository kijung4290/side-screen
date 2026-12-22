'use strict';
// 같은 와이파이의 아이패드에 화면 페이지를 주고 연결 신호를 주고받는 서버
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { WebSocketServer } = require('ws');

const ROOT = path.join(__dirname, '..');
const FILES = {
  '/': ['ipad/index.html', 'text/html; charset=utf-8'],
  '/ipad.js': ['ipad/ipad.js', 'text/javascript; charset=utf-8'],
  '/gesture.js': ['ipad/gesture.js', 'text/javascript; charset=utf-8'],
  '/ipad.css': ['ipad/ipad.css', 'text/css; charset=utf-8'],
  '/pj/clay.css': ['renderer/pj/clay.css', 'text/css; charset=utf-8'],
  '/pj/PretendardVariable.woff2': ['renderer/pj/PretendardVariable.woff2', 'font/woff2'],
  '/side-screen.svg': ['renderer/img/side-screen.svg', 'image/svg+xml'],
  '/icon.png': ['build/icon.png', 'image/png'],
};
const CSP = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: mediastream:; connect-src 'self' ws:; frame-ancestors 'none'; base-uri 'none'";

const plainIp = address => String(address || '').replace(/^::ffff:/, '');
function isLanAddress(address) {
  const ip = plainIp(address);
  return ip === '127.0.0.1' || ip === '::1' || /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
}
// 다른 웹사이트가 이 서버로 몰래 접속하지 못하게 주소가 IP인 요청만 받는다
const isDirectHost = host => /^(\d{1,3}\.){3}\d{1,3}(:\d+)?$/.test(host || '') && isLanAddress(host.split(':')[0]);

const VIRTUAL_NAME = /tailscale|zerotier|vethernet|wsl|virtualbox|vmware|bluetooth|loopback|vpn/i;
function lanAddresses(interfaces = os.networkInterfaces()) {
  const rank = a => (/wi-?fi|wlan|무선/i.test(a.name) ? 0 : 2) + (a.address.startsWith('192.168.') ? 0 : 1);
  return Object.entries(interfaces)
    .filter(([name]) => !VIRTUAL_NAME.test(name))
    .flatMap(([name, list]) => list.filter(i => i.family === 'IPv4' && !i.internal && isLanAddress(i.address)).map(i => ({ name, address: i.address })))
    .sort((a, b) => rank(a) - rank(b));
}

function createServer({ pairing, onConnect, onMessage, onDisconnect }) {
  let active = null;
  const server = http.createServer((req, res) => {
    const deny = code => { res.writeHead(code); res.end(); };
    if (!isLanAddress(req.socket.remoteAddress) || !isDirectHost(req.headers.host)) return deny(403);
    if (req.method !== 'GET') return deny(405);
    const file = FILES[req.url.split('?')[0]];
    if (!file) return deny(404);
    fs.readFile(path.join(ROOT, file[0]), (error, body) => {
      if (error) return deny(404);
      res.writeHead(200, {
        'Content-Type': file[1], 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
        'Cache-Control': file[1] === 'font/woff2' ? 'max-age=604800' : 'no-cache',
      });
      res.end(body);
    });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const { host, origin } = req.headers;
    if (!isLanAddress(req.socket.remoteAddress) || !isDirectHost(host) || origin !== `http://${host}` || req.url !== '/ws' || wss.clients.size >= 8) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => accept(ws));
  });

  const validSize = m => [m.w, m.h].every(v => Number.isFinite(v) && v >= 200 && v <= 8000);

  function accept(ws) {
    let authed = false;
    ws.missed = 0;
    const timer = setTimeout(() => { if (!authed) ws.close(); }, 180000);
    ws.on('pong', () => { ws.missed = 0; });
    ws.on('error', () => {});
    ws.on('close', () => {
      clearTimeout(timer);
      if (active === ws) { active = null; onDisconnect(); }
    });
    ws.on('message', (data, binary) => {
      if (binary) return;
      let m;
      try { m = JSON.parse(data); } catch (_) { return; }
      if (!m || typeof m !== 'object') return;
      if (!authed) {
        if (m.type !== 'hello' || !validSize(m)) return;
        const result = pairing.verify(m);
        if (!result.ok) return ws.send(JSON.stringify({ type: 'pair', reason: result.reason }));
        authed = true;
        const previous = active;
        active = ws;
        if (previous) { previous.send(JSON.stringify({ type: 'replaced' })); previous.close(); }
        ws.send(JSON.stringify({ type: 'welcome', secret: result.secret }));
        onConnect({ device: result.device, size: { w: m.w, h: m.h } });
        return;
      }
      if (active !== ws) return;
      if (m.type === 'size' && !validSize(m)) return;
      onMessage(m);
    });
  }

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      // 와이파이가 잠깐 막힌 것으로 끊지 않게 세 번까지 기다린다
      if (++ws.missed > 3) { ws.terminate(); continue; }
      ws.ping();
    }
  }, 4000);
  heartbeat.unref();

  return {
    listen: port => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '0.0.0.0', () => { server.off('error', reject); resolve(server.address().port); });
    }),
    send(message) { if (active && active.readyState === 1) active.send(JSON.stringify(message)); },
    // 느린 와이파이에서 밀리지 않게, 덜 보낸 양이 많으면 이번 장면은 버린다
    sendFrame(buffer) { if (active && active.readyState === 1 && active.bufferedAmount < 400000) active.send(buffer); },
    disconnect(reason) {
      if (!active) return;
      const ws = active;
      ws.send(JSON.stringify({ type: 'bye', reason }));
      ws.close();
    },
    close() { clearInterval(heartbeat); for (const ws of wss.clients) ws.terminate(); server.close(); },
  };
}

module.exports = { createServer, isDirectHost, isLanAddress, lanAddresses };
