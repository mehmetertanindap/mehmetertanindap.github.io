
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" },
  maxHttpBufferSize: 10000
});

app.use(express.static(path.join(__dirname, "public")));

const rooms = new Map();

const MAX_PLAYERS = 8;
const GAME_DURATION = 45;

function randomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;

  do {
    code = "";
    for (let i = 0; i < 6; i++) {
      code += chars[crypto.randomInt(chars.length)];
    }
  } while (rooms.has(code));

  return code;
}

function randomTarget() {
  return {
    x: 0.12 + Math.random() * 0.76,
    y: 0.12 + Math.random() * 0.76
  };
}

function safeName(value) {
  return String(value || "Oyuncu")
    .replace(/[<>]/g, "")
    .trim()
    .slice(0, 18) || "Oyuncu";
}

function getRoomPlayers(room) {
  return [...room.players.values()].map(player => ({
    id: player.id,
    name: player.name,
    score: player.score,
    host: player.id === room.hostId
  }));
}

function sendRoom(room) {
  io.to(room.code).emit("room-update", {
    code: room.code,
    players: getRoomPlayers(room),
    hostId: room.hostId,
    started: room.started
  });
}

function gameState(room) {
  return {
    target: room.target,
    players: getRoomPlayers(room),
    remaining: Math.max(
      0,
      Math.ceil((room.endsAt - Date.now()) / 1000)
    )
  };
}

function stopTimer(room) {
  if (room.timer) {
    clearInterval(room.timer);
    room.timer = null;
  }
}

function endGame(room) {
  if (!room || !room.started) return;

  room.started = false;
  room.ended = true;

  stopTimer(room);

  const results = getRoomPlayers(room)
    .sort((a, b) => b.score - a.score);

  io.to(room.code).emit("game-end", {
    results
  });
}

function removePlayer(socket) {
  const code = socket.data.room;
  if (!code) return;

  const room = rooms.get(code);

  socket.data.room = null;

  if (!room) return;

  room.players.delete(socket.id);
  socket.leave(code);

  if (socket.id === room.hostId) {
    stopTimer(room);

    io.to(code).emit("room-closed");

    rooms.delete(code);
    return;
  }

  if (room.players.size === 0) {
    stopTimer(room);
    rooms.delete(code);
    return;
  }

  sendRoom(room);
}

io.on("connection", socket => {

  socket.on("create-room", data => {

    if (socket.data.room) {
      removePlayer(socket);
    }

    const code = randomCode();

    const room = {
      code,
      hostId: socket.id,
      players: new Map(),
      started: false,
      ended: false,
      target: randomTarget(),
      endsAt: 0,
      timer: null
    };

    room.players.set(socket.id, {
      id: socket.id,
      name: safeName(data?.name),
      score: 0
    });

    rooms.set(code, room);

    socket.data.room = code;
    socket.join(code);

    socket.emit("room-joined", {
      code,
      host: true
    });

    sendRoom(room);

  });

  socket.on("join-room", data => {

    const code = String(data?.code || "")
      .trim()
      .toUpperCase();

    const room = rooms.get(code);

    if (!room) {
      socket.emit("notice", "Bu oda bulunamadı.");
      return;
    }

    if (room.started || room.ended) {
      socket.emit("notice", "Bu oyuna şu anda katılınamıyor.");
      return;
    }

    if (room.players.size >= MAX_PLAYERS) {
      socket.emit("notice", "Oda dolu.");
      return;
    }

    if (socket.data.room) {
      removePlayer(socket);
    }

    room.players.set(socket.id, {
      id: socket.id,
      name: safeName(data?.name),
      score: 0
    });

    socket.data.room = code;
    socket.join(code);

    socket.emit("room-joined", {
      code,
      host: false
    });

    sendRoom(room);

  });

  socket.on("start-game", () => {

    const room = rooms.get(socket.data.room);

    if (!room) return;
    if (room.hostId !== socket.id) return;
    if (room.started) return;

    if (room.players.size < 1) return;

    room.started = true;
    room.ended = false;
    room.endsAt = Date.now() + GAME_DURATION * 1000;
    room.target = randomTarget();

    room.players.forEach(player => {
      player.score = 0;
    });

    io.to(room.code).emit("game-start", gameState(room));

    stopTimer(room);

    room.timer = setInterval(() => {

      if (!room.started) {
        stopTimer(room);
        return;
      }

      const remaining = Math.max(
        0,
        Math.ceil((room.endsAt - Date.now()) / 1000)
      );

      io.to(room.code).emit("game-tick", {
        remaining,
        players: getRoomPlayers(room)
      });

      if (Date.now() >= room.endsAt) {
        endGame(room);
      }

    }, 250);

  });

  socket.on("hit", data => {

    const room = rooms.get(socket.data.room);

    if (!room || !room.started) return;

    const player = room.players.get(socket.id);

    if (!player) return;

    const x = Number(data?.x);
    const y = Number(data?.y);

    if (!Number.isFinite(x) || !Number.isFinite(y)) return;

    if (x < 0 || x > 1 || y < 0 || y > 1) return;

    const dx = x - room.target.x;
    const dy = y - room.target.y;

    const distance = Math.sqrt(dx * dx + dy * dy);

    if (distance > 0.085) return;

    player.score += 10;

    room.target = randomTarget();

    io.to(room.code).emit("game-state", gameState(room));

  });

  socket.on("leave-room", () => {
    removePlayer(socket);
  });

  socket.on("disconnect", () => {
    removePlayer(socket);
  });

});

const PORT = process.env.PORT || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log("Sunucu çalışıyor: " + PORT);
});
