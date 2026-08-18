import express from "express";
import { WebSocketServer } from "ws";
import { createServer } from "http";
import { randomUUID } from "crypto";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { existsSync } from "fs";

const __dirname = dirname(fileURLToPath(import.meta.url));

// Descobre onde está o index.html: dentro de public/ ou solto ao lado do server.js.
const PUBLIC_DIR = existsSync(join(__dirname, "public", "index.html"))
  ? join(__dirname, "public")
  : __dirname;

console.log(`  Servindo arquivos de: ${PUBLIC_DIR}`);

if (!existsSync(join(PUBLIC_DIR, "index.html"))) {
  console.error(
    "\n  !  index.html nao encontrado.\n" +
      "     Garanta que index.html, client.js e style.css estejam na pasta\n" +
      "     'public/' (ou na mesma pasta do server.js).\n"
  );
}

const app = express();
app.use(express.static(PUBLIC_DIR));

// Fallback explicito para a raiz.
app.get("/", (_req, res) => {
  res.sendFile(join(PUBLIC_DIR, "index.html"));
});

const server = createServer(app);
const wss = new WebSocketServer({ server });

// rooms: Map<roomId, Map<peerId, ws>>
const rooms = new Map();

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

wss.on("connection", (ws) => {
  ws.peerId = randomUUID();
  ws.roomId = null;
  ws.displayName = "Anonimo";

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    switch (msg.type) {
      case "join": {
        const roomId = String(msg.room || "").trim().toLowerCase();
        if (!roomId) return;
        ws.roomId = roomId;
        ws.displayName = String(msg.name || "Anonimo").slice(0, 40) || "Anonimo";

        if (!rooms.has(roomId)) rooms.set(roomId, new Map());
        const room = rooms.get(roomId);

        // Avisa o recem-chegado quem ja esta na sala.
        send(ws, {
          type: "joined",
          selfId: ws.peerId,
          peers: peersInRoom(roomId, ws.peerId),
        });

        // Avisa os demais que alguem entrou.
        for (const [id, other] of room) {
          if (id !== ws.peerId) {
            send(other, {
              type: "peer-joined",
              peerId: ws.peerId,
              name: ws.displayName,
            });
          }
        }

        room.set(ws.peerId, ws);
        break;
      }

      // Repassa mensagens de sinalizacao para um par especifico.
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

      // Mensagem de chat: envia para todos os outros da sala.
      case "chat": {
        const room = rooms.get(ws.roomId);
        if (!room) return;
        const text = String(msg.text || "").slice(0, 1000).trim();
        if (!text) return;
        for (const [id, other] of room) {
          if (id !== ws.peerId) {
            send(other, {
              type: "chat",
              from: ws.peerId,
              name: ws.displayName,
              text,
              ts: Date.now(),
            });
          }
        }
        break;
      }
    }
  });

  ws.on("close", () => {
    const room = rooms.get(ws.roomId);
    if (!room) return;
    room.delete(ws.peerId);
    for (const [, other] of room) {
      send(other, { type: "peer-left", peerId: ws.peerId });
    }
    if (room.size === 0) rooms.delete(ws.roomId);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`\n  Sala de Tela rodando em http://localhost:${PORT}\n`);
});