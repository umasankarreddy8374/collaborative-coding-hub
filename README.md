# ⚡ CodeHub — Real-Time Collaborative Coding Hub

A full-stack real-time collaborative code editor built for hackathons and team coding sessions.

## Features

- 🔴 **Live Collaboration** — Multiple users edit the same file simultaneously via WebSockets
- 💬 **Team Chat** — Built-in chat panel with color-coded users
- 🌐 **7 Languages** — JavaScript, TypeScript, Python, Java, C++, Rust, Go
- ▶️ **Code Execution** — Run code and see output in the terminal panel
- 👥 **Presence Awareness** — See who's online with live cursor positions
- 🔗 **Instant Sharing** — Share rooms via ID or link
- 📂 **Room Browser** — View and join all active rooms

---

## Project Structure

```
codehub/
├── backend/
│   ├── server.js        ← Express + Socket.io backend
│   └── package.json
└── frontend/
    └── index.html       ← Complete single-file React frontend
```

---

## Quick Start

### 1. Start the Backend

```bash
cd backend
npm install
npm start
# Server runs on http://localhost:3001
```

For development with auto-reload:
```bash
npm run dev
```

### 2. Open the Frontend

Simply open `frontend/index.html` in your browser:

```bash
# macOS
open frontend/index.html

# Linux
xdg-open frontend/index.html

# Or serve it:
npx serve frontend/
```

> **Note:** The frontend connects to `http://localhost:3001` by default. To change this, edit the `BACKEND` constant at the top of `index.html`.

---

## API Reference

### REST Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | Health check |
| GET | `/api/rooms` | List all active rooms |
| POST | `/api/rooms` | Create a new room |
| GET | `/api/rooms/:id` | Get room details |

**POST /api/rooms body:**
```json
{
  "name": "My Hackathon Room",
  "language": "javascript",
  "creatorName": "Alice"
}
```

### WebSocket Events

**Client → Server:**
| Event | Payload |
|-------|---------|
| `join_room` | `{ roomId, userName, color }` |
| `code_change` | `{ roomId, code }` |
| `cursor_move` | `{ roomId, cursor: { line, col } }` |
| `language_change` | `{ roomId, language }` |
| `chat_message` | `{ roomId, message }` |
| `run_code` | `{ roomId, code, language }` |

**Server → Client:**
| Event | Payload |
|-------|---------|
| `room_state` | Full room state on join |
| `code_update` | `{ code, senderId }` |
| `cursor_update` | `{ userId, cursor }` |
| `language_updated` | `{ language, code }` |
| `chat_message` | `{ id, userName, color, message, timestamp }` |
| `code_output` | `{ output, timestamp }` |
| `participants_updated` | `{ participants }` |
| `user_joined` | `{ user, participants }` |
| `user_left` | `{ userId }` |

---

## Deployment

### Backend (Railway / Render / Fly.io)
Set `PORT` environment variable; the server uses it automatically.

### Frontend
Update the `BACKEND` constant in `index.html` to your deployed backend URL, then host anywhere (Vercel, Netlify, GitHub Pages, etc.)

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Backend | Node.js + Express |
| WebSockets | Socket.io 4 |
| Frontend | React 18 (CDN, no build step) |
| Fonts | JetBrains Mono + Syne |
| IDs | UUID v4 |

---

## Extending

- **Real execution**: Replace `simulateRun()` in `server.js` with a sandboxed Docker/WASM runner
- **Persistence**: Swap the in-memory Maps for Redis + PostgreSQL
- **OT/CRDT**: Integrate Yjs or Automerge for conflict-free concurrent edits
- **Auth**: Add JWT + OAuth for named accounts and private rooms
