import express from "express";
import { WebSocketServer } from "ws";
import { createServer } from "http";
import { randomUUID } from "crypto";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { existsSync } from "fs";

const __dirname = dirname(fileURLToPath(import.meta.url));

// Serve de public/ quando existir; senão, da raiz (com bloqueio de arquivos sensíveis abaixo).
const PUBLIC_DIR = existsSync(join(__dirname, "public", "index.html"))
  ? join(__dirname, "public")
  : __dirname;

console.log(`  Servindo arquivos de: ${PUBLIC_DIR}`);

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", true); // atrás do proxy do Render (x-forwarded-for)

function clientIp(req) {
  const xff = req.headers["x-forwarded-for"];
  if (xff) return String(xff).split(",")[0].trim();
  return req.socket?.remoteAddress || "desconhecido";
}

// (5) Cabeçalhos de segurança
app.use((req, res, next) => {
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src https://fonts.gstatic.com",
      "img-src 'self' data:",
      "media-src 'self' blob:",
      "connect-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
    ].join("; ")
  );
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Strict-Transport-Security", "max-age=15552000");
  res.setHeader("Permissions-Policy", "microphone=(self), camera=(), geolocation=()");
  next();
});

// (4) Bloqueia arquivos sensíveis, mesmo que PUBLIC_DIR seja a raiz do projeto.
const BLOCKED = /^\/(server\.js|package\.json|package-lock\.json|render\.yaml|\.git|node_modules|\.env)(\/|$)/i;
app.use((req, res, next) => {
  if (BLOCKED.test(req.path)) return res.status(404).end();
  next();
});

// (1) Rate limit HTTP simples por IP (sem dependência extra).
const httpHits = new Map();
setInterval(() => httpHits.clear(), 60_000).unref();
app.use((req, res, next) => {
  const ip = clientIp(req);
  const n = (httpHits.get(ip) || 0) + 1;
  httpHits.set(ip, n);
  if (n > 300) return res.status(429).end("Muitas requisicoes. Tente de novo em instantes.");
  next();
});

app.use(express.static(PUBLIC_DIR));
app.get("/", (_req, res) => res.sendFile(join(PUBLIC_DIR, "index.html")));

const server = createServer(app);

// (7) Só aceita WebSocket da mesma origem (bloqueia páginas de terceiros e bots sem Origin).
function sameOrigin(info) {
  const origin = info.origin || info.req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host === info.req.headers.host;
  } catch {
    return false;
  }
}

// (3) maxPayload de 1 MB
const wss = new WebSocketServer({
  server,
  maxPayload: 1024 * 1024,
  verifyClient: (info, done) => {
    if (!sameOrigin(info)) return done(false, 403, "Origin nao permitida");
    done(true);
  },
});

// (1) Limites de abuso
const MAX_CONNS_PER_IP = 50;
const MAX_JOINS_PER_CONN = 30;
const MAX_MSGS_PER_SEC = 120;

const ipConns = new Map(); // ip -> contagem de conexões
const rooms = new Map(); // roomId -> Map<peerId, ws>

function send(ws, payload) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
}

function peersInRoom(roomId, exceptId) {
  const room = rooms.get(roomId);
  if (!room) return [];
  return [...room.entries()]
    .filter(([id]) => id !== exceptId)
    .map(([id, ws]) => ({ id, name: ws.displayName }));
}

// (2) Sai da sala atual (corrige o vazamento de memória no re-join).
function leaveRoom(ws) {
  const room = rooms.get(ws.roomId);
  if (!room) {
    ws.roomId = null;
    return;
  }
  room.delete(ws.peerId);
  for (const [, other] of room) send(other, { type: "peer-left", peerId: ws.peerId });
  if (room.size === 0) rooms.delete(ws.roomId);
  ws.roomId = null;
}

// (3) Heartbeat: derruba conexões mortas.
const heartbeat = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    try { ws.ping(); } catch {}
  });
}, 30_000);
heartbeat.unref();
wss.on("close", () => clearInterval(heartbeat));

wss.on("connection", (ws, req) => {
  const ip = clientIp(req);
  const conns = (ipConns.get(ip) || 0) + 1;
  ipConns.set(ip, conns);
  if (conns > MAX_CONNS_PER_IP) {
    ipConns.set(ip, conns - 1);
    ws.close(1013, "Muitas conexoes deste IP");
    return;
  }

  ws.peerId = randomUUID();
  ws.roomId = null;
  ws.displayName = "Anonimo";
  ws.isAlive = true;
  ws.joinCount = 0;
  ws.msgWindowStart = Date.now();
  ws.msgCount = 0;

  ws.on("pong", () => { ws.isAlive = true; });

  ws.on("message", (raw) => {
    // (1) Rate limit de mensagens por segundo.
    const now = Date.now();
    if (now - ws.msgWindowStart >= 1000) {
      ws.msgWindowStart = now;
      ws.msgCount = 0;
    }
    if (++ws.msgCount > MAX_MSGS_PER_SEC) return; // descarta o excedente

    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg.type !== "string") return;

    switch (msg.type) {
      case "join": {
        if (++ws.joinCount > MAX_JOINS_PER_CONN) {
          ws.close(1008, "Excesso de joins");
          return;
        }
        const roomId = String(msg.room || "").trim().toLowerCase().slice(0, 64);
        if (!roomId) return;
        if (ws.roomId === roomId) return; // já está nesta sala
        if (ws.roomId) leaveRoom(ws); // (2) sai da anterior antes de entrar

        ws.roomId = roomId;
        ws.displayName = String(msg.name || "Anonimo").slice(0, 40).trim() || "Anonimo";

        if (!rooms.has(roomId)) rooms.set(roomId, new Map());
        const room = rooms.get(roomId);

        send(ws, {
          type: "joined",
          selfId: ws.peerId,
          peers: peersInRoom(roomId, ws.peerId),
        });
        for (const [id, other] of room) {
          if (id !== ws.peerId) {
            send(other, { type: "peer-joined", peerId: ws.peerId, name: ws.displayName });
          }
        }
        room.set(ws.peerId, ws);
        break;
      }

      case "offer":
      case "answer":
      case "ice-candidate": {
        const room = rooms.get(ws.roomId);
        if (!room) return;
        const target = room.get(msg.target);
        if (!target) return;
        send(target, { ...msg, from: ws.peerId, name: ws.displayName });
        break;
      }

      case "chat": {
        const room = rooms.get(ws.roomId);
        if (!room) return;
        const text = String(msg.text || "").slice(0, 1000).trim();
        if (!text) return;
        for (const [id, other] of room) {
          if (id !== ws.peerId) {
            send(other, { type: "chat", from: ws.peerId, name: ws.displayName, text, ts: Date.now() });
          }
        }
        break;
      }
    }
  });

  ws.on("close", () => {
    leaveRoom(ws);
    const c = (ipConns.get(ip) || 1) - 1;
    if (c <= 0) ipConns.delete(ip);
    else ipConns.set(ip, c);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`\n  Sala de Tela rodando em http://localhost:${PORT}\n`);
});