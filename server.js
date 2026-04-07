/**
 * CodeNest — Real-Time Collaborative Coding Hub
 * Backend WebSocket + REST Server (Optimized)
 *
 * Install deps:  npm install express ws uuid cors
 * Run:           node server.js
 * Port:          3001
 */

const express = require("express");
const { WebSocketServer, WebSocket } = require("ws");
const { v4: uuidv4 } = require("uuid");
const cors = require("cors");
const http = require("http");

const app = express();
app.use(cors());
app.use(express.json({ limit: "1mb" }));

const server = http.createServer(app);
const wss = new WebSocketServer({
  server,
  maxPayload: 512 * 1024, // 512KB max message size
});

// ─── Configuration ────────────────────────────────────────────────────────────
const CONFIG = {
  MAX_CODE_SIZE: 256 * 1024,    // 256KB max code size
  MAX_CHAT_HISTORY: 200,
  MAX_CHAT_MSG_LEN: 500,
  MAX_USERNAME_LEN: 20,
  MAX_ROOM_ID_LEN: 8,
  ROOM_CLEANUP_MS: 600_000,     // 10min empty room TTL
  RATE_LIMIT_WINDOW: 1000,      // 1s window
  RATE_LIMIT_MAX: 60,           // max messages per window
  WS_PING_INTERVAL: 30_000,     // 30s ping/pong
  VALID_LANGUAGES: new Set(["javascript", "typescript", "python", "cpp", "rust"]),
};

// ─── In-memory state ──────────────────────────────────────────────────────────
const rooms = new Map();        // roomId → Room
const clients = new Map();      // ws → ClientMeta
const roomCleanupTimers = new Map(); // roomId → timer

// ─── Room helpers ─────────────────────────────────────────────────────────────
function createRoom(roomId, name, language = "javascript") {
  // Cancel any pending cleanup
  if (roomCleanupTimers.has(roomId)) {
    clearTimeout(roomCleanupTimers.get(roomId));
    roomCleanupTimers.delete(roomId);
  }

  const room = {
    id: roomId,
    name: String(name).slice(0, 50),
    language,
    code: getBoilerplate(language),
    chat: [],
    cursors: {},
    users: new Map(),
    sockets: new Set(),         // per-room socket set for O(n) → O(room_size) broadcast
    createdAt: Date.now(),
  };
  rooms.set(roomId, room);
  return room;
}

function getRoom(roomId) {
  return rooms.get(roomId) || null;
}

function getUserColor(index) {
  const palette = [
    "#FF6B6B", "#4ECDC4", "#45B7D1", "#96CEB4",
    "#FECA57", "#FF9FF3", "#54A0FF", "#5F27CD",
    "#01CBC6", "#FF9F43", "#EE5A24", "#009432",
  ];
  return palette[index % palette.length];
}

function sanitizeInput(str, maxLen = 50) {
  return String(str || "").replace(/[<>"'&]/g, "").trim().slice(0, maxLen);
}

function validateLanguage(lang) {
  return CONFIG.VALID_LANGUAGES.has(lang) ? lang : "javascript";
}

function getBoilerplate(lang) {
  const bp = {
    javascript: `// Welcome to CodeNest! 🚀\n// Start collaborating in real-time\n\nfunction greet(name) {\n  return \`Hello, \${name}! Ready to code?\`;\n}\n\nconsole.log(greet("World"));\n`,
    python: `# Welcome to CodeNest! 🚀\n# Start collaborating in real-time\n\ndef greet(name: str) -> str:\n    return f"Hello, {name}! Ready to code?"\n\nprint(greet("World"))\n`,
    typescript: `// Welcome to CodeNest! 🚀\n// Start collaborating in real-time\n\ninterface Greeter {\n  name: string;\n}\n\nfunction greet({ name }: Greeter): string {\n  return \`Hello, \${name}! Ready to code?\`;\n}\n\nconsole.log(greet({ name: "World" }));\n`,
    cpp: `// Welcome to CodeNest! 🚀\n// Start collaborating in real-time\n\n#include <iostream>\n#include <string>\n\nstd::string greet(const std::string& name) {\n    return "Hello, " + name + "! Ready to code?";\n}\n\nint main() {\n    std::cout << greet("World") << std::endl;\n    return 0;\n}\n`,
    rust: `// Welcome to CodeNest! 🚀\n// Start collaborating in real-time\n\nfn greet(name: &str) -> String {\n    format!("Hello, {}! Ready to code?", name)\n}\n\nfn main() {\n    println!("{}", greet("World"));\n}\n`,
  };
  return bp[lang] || bp.javascript;
}

// ─── Broadcast helpers (optimized: per-room socket set) ───────────────────────
function broadcast(roomId, msg, excludeWs = null) {
  const room = getRoom(roomId);
  if (!room) return;
  const payload = JSON.stringify(msg);
  for (const ws of room.sockets) {
    if (ws === excludeWs) continue;
    if (ws.readyState !== WebSocket.OPEN) continue;
    ws.send(payload);
  }
}

function sendTo(ws, msg) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

// ─── Rate limiter ─────────────────────────────────────────────────────────────
function checkRateLimit(ws) {
  const meta = clients.get(ws);
  if (!meta) return false;
  const now = Date.now();
  if (now - meta.rateLimitStart > CONFIG.RATE_LIMIT_WINDOW) {
    meta.rateLimitStart = now;
    meta.rateLimitCount = 0;
  }
  meta.rateLimitCount++;
  return meta.rateLimitCount > CONFIG.RATE_LIMIT_MAX;
}

// ─── WebSocket connection handler ─────────────────────────────────────────────
wss.on("connection", (ws) => {
  console.log("[WS] New connection");

  // Mark alive for ping/pong
  ws.isAlive = true;
  ws.on("pong", () => { ws.isAlive = true; });

  ws.on("message", (raw) => {
    // Rate limit check
    if (checkRateLimit(ws)) {
      sendTo(ws, { type: "ERROR", payload: { message: "Rate limited. Slow down." } });
      return;
    }

    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    const { type, payload } = msg;
    if (!type || !payload) return;

    switch (type) {
      // ── Join a room ──────────────────────────────────────────────────────
      case "JOIN_ROOM": {
        const roomId = sanitizeInput(payload.roomId, CONFIG.MAX_ROOM_ID_LEN).toUpperCase();
        const username = sanitizeInput(payload.username, CONFIG.MAX_USERNAME_LEN) || "Guest";
        const language = validateLanguage(payload.language);

        if (!roomId || roomId.length < 2) {
          sendTo(ws, { type: "ERROR", payload: { message: "Invalid room ID" } });
          return;
        }

        let room = getRoom(roomId);
        if (!room) {
          room = createRoom(roomId, `Room ${roomId.slice(0, 6)}`, language);
        } else {
          // Cancel cleanup if someone rejoins
          if (roomCleanupTimers.has(roomId)) {
            clearTimeout(roomCleanupTimers.get(roomId));
            roomCleanupTimers.delete(roomId);
          }
        }

        const userId = uuidv4();
        const color = getUserColor(room.users.size);
        const userMeta = { userId, username, color, joinedAt: Date.now() };

        room.users.set(userId, userMeta);
        room.sockets.add(ws);
        clients.set(ws, {
          userId, roomId, username,
          rateLimitStart: Date.now(),
          rateLimitCount: 0,
        });

        sendTo(ws, {
          type: "ROOM_STATE",
          payload: {
            roomId,
            code: room.code,
            language: room.language,
            users: Array.from(room.users.values()),
            chat: room.chat.slice(-50),
            userId,
            color,
          },
        });

        broadcast(roomId, {
          type: "USER_JOINED",
          payload: { userId, username, color, userCount: room.users.size },
        }, ws);

        const sysMsg = {
          id: uuidv4(),
          system: true,
          text: `${username} joined the room`,
          timestamp: Date.now(),
        };
        room.chat.push(sysMsg);
        broadcast(roomId, { type: "CHAT_MESSAGE", payload: sysMsg });
        sendTo(ws, { type: "CHAT_MESSAGE", payload: sysMsg });

        console.log(`[JOIN] ${username} → room ${roomId} (${room.users.size} users)`);
        break;
      }

      // ── Code change ──────────────────────────────────────────────────────
      case "CODE_CHANGE": {
        const meta = clients.get(ws);
        if (!meta) return;
        const room = getRoom(meta.roomId);
        if (!room) return;

        const code = String(payload.code || "");
        if (code.length > CONFIG.MAX_CODE_SIZE) {
          sendTo(ws, { type: "ERROR", payload: { message: "Code exceeds size limit" } });
          return;
        }

        room.code = code;
        broadcast(meta.roomId, {
          type: "CODE_CHANGE",
          payload: { code, userId: meta.userId },
        }, ws);
        break;
      }

      // ── Cursor position ──────────────────────────────────────────────────
      case "CURSOR_MOVE": {
        const meta = clients.get(ws);
        if (!meta) return;
        const room = getRoom(meta.roomId);
        if (!room) return;

        const line = Math.max(1, Math.min(Number(payload.line) || 1, 99999));
        const col = Math.max(0, Math.min(Number(payload.col) || 0, 9999));

        room.cursors[meta.userId] = {
          line, col,
          userId: meta.userId,
          username: meta.username,
          color: room.users.get(meta.userId)?.color,
        };

        broadcast(meta.roomId, {
          type: "CURSOR_MOVE",
          payload: room.cursors[meta.userId],
        }, ws);
        break;
      }

      // ── Language change ──────────────────────────────────────────────────
      case "LANGUAGE_CHANGE": {
        const meta = clients.get(ws);
        if (!meta) return;
        const room = getRoom(meta.roomId);
        if (!room) return;

        const language = validateLanguage(payload.language);
        room.language = language;
        room.code = getBoilerplate(language);

        broadcast(meta.roomId, {
          type: "LANGUAGE_CHANGE",
          payload: { language, code: room.code, changedBy: meta.username },
        });
        sendTo(ws, {
          type: "LANGUAGE_CHANGE",
          payload: { language, code: room.code, changedBy: meta.username },
        });
        break;
      }

      // ── Chat message ─────────────────────────────────────────────────────
      case "CHAT_MESSAGE": {
        const meta = clients.get(ws);
        if (!meta) return;
        const room = getRoom(meta.roomId);
        if (!room) return;

        const text = String(payload.text || "").trim().slice(0, CONFIG.MAX_CHAT_MSG_LEN);
        if (!text) return;

        const chatMsg = {
          id: uuidv4(),
          userId: meta.userId,
          username: meta.username,
          color: room.users.get(meta.userId)?.color,
          text,
          timestamp: Date.now(),
        };
        room.chat.push(chatMsg);
        if (room.chat.length > CONFIG.MAX_CHAT_HISTORY) room.chat.shift();

        broadcast(meta.roomId, { type: "CHAT_MESSAGE", payload: chatMsg });
        sendTo(ws, { type: "CHAT_MESSAGE", payload: chatMsg });
        break;
      }

      // ── Ping / keep-alive ────────────────────────────────────────────────
      case "PING":
        sendTo(ws, { type: "PONG", payload: { ts: Date.now() } });
        break;
    }
  });

  // ── Disconnect ─────────────────────────────────────────────────────────────
  ws.on("close", () => {
    const meta = clients.get(ws);
    if (!meta) return;

    const room = getRoom(meta.roomId);
    if (room) {
      room.users.delete(meta.userId);
      room.sockets.delete(ws);
      delete room.cursors[meta.userId];

      const sysMsg = {
        id: uuidv4(),
        system: true,
        text: `${meta.username} left the room`,
        timestamp: Date.now(),
      };
      room.chat.push(sysMsg);

      broadcast(meta.roomId, { type: "USER_LEFT", payload: { userId: meta.userId, username: meta.username, userCount: room.users.size } });
      broadcast(meta.roomId, { type: "CHAT_MESSAGE", payload: sysMsg });

      // Schedule cleanup for empty rooms
      if (room.users.size === 0) {
        const timer = setTimeout(() => {
          const r = getRoom(meta.roomId);
          if (r && r.users.size === 0) {
            rooms.delete(meta.roomId);
            roomCleanupTimers.delete(meta.roomId);
            console.log(`[ROOM] Cleaned up empty room ${meta.roomId}`);
          }
        }, CONFIG.ROOM_CLEANUP_MS);
        roomCleanupTimers.set(meta.roomId, timer);
      }
    }
    clients.delete(ws);
    console.log(`[LEAVE] ${meta.username} disconnected`);
  });

  ws.on("error", (err) => console.error("[WS ERROR]", err.message));
});

// ─── WS-level ping/pong for dead connection detection ─────────────────────────
const pingPongInterval = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) {
      console.log("[WS] Terminating dead connection");
      return ws.terminate();
    }
    ws.isAlive = false;
    ws.ping();
  });
}, CONFIG.WS_PING_INTERVAL);

// ─── REST API ─────────────────────────────────────────────────────────────────

app.post("/api/rooms", (req, res) => {
  const name = sanitizeInput(req.body.name, 50) || undefined;
  const language = validateLanguage(req.body.language);
  const roomId = uuidv4().slice(0, 8).toUpperCase();
  createRoom(roomId, name || `Room ${roomId}`, language);
  res.json({ roomId });
});

app.get("/api/rooms/:roomId", (req, res) => {
  const room = getRoom(sanitizeInput(req.params.roomId, CONFIG.MAX_ROOM_ID_LEN).toUpperCase());
  if (!room) return res.status(404).json({ error: "Room not found" });
  res.json({
    id: room.id,
    name: room.name,
    language: room.language,
    userCount: room.users.size,
    createdAt: room.createdAt,
  });
});

app.get("/api/rooms", (req, res) => {
  const list = Array.from(rooms.values()).map((r) => ({
    id: r.id,
    name: r.name,
    language: r.language,
    userCount: r.users.size,
    createdAt: r.createdAt,
  }));
  res.json(list);
});

app.get("/health", (_, res) => res.json({ ok: true, rooms: rooms.size, clients: clients.size }));

// ─── Graceful shutdown ────────────────────────────────────────────────────────
function shutdown(signal) {
  console.log(`\n[${signal}] Shutting down gracefully…`);
  clearInterval(pingPongInterval);

  // Close all WS connections
  wss.clients.forEach((ws) => {
    sendTo(ws, { type: "ERROR", payload: { message: "Server shutting down" } });
    ws.close(1001, "Server shutdown");
  });

  // Clear cleanup timers
  for (const timer of roomCleanupTimers.values()) clearTimeout(timer);
  roomCleanupTimers.clear();

  server.close(() => {
    console.log("[SERVER] Closed.");
    process.exit(0);
  });

  // Force exit after 5s
  setTimeout(() => process.exit(1), 5000);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

// ─── Start ────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`
╔══════════════════════════════════════╗
║   CodeNest Backend  •  Port ${PORT}     ║
║   WebSocket + REST API ready         ║
║   Optimized with rate limiting       ║
╚══════════════════════════════════════╝
  `);
});
