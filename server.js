/**
 * Block Blast! Multiplayer - Main Server
 * Node.js + Express + Socket.IO
 * All game logic is authoritative on the server side.
 *
 * Lobby: Public one-click join — no room codes needed.
 *
 * Reconnect design:
 *  When a player's browser navigates from lobby→game.html the old socket
 *  disconnects briefly before the new socket can rejoin.  We give an 8-second
 *  grace period before eliminating anyone, so the new socket can arrive in time.
 */

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const PORT = process.env.PORT || 3000;

// ─── Static Files ─────────────────────────────────────────────────────────────
app.use(express.static(path.join(__dirname, 'public')));

// ─── Piece Definitions ────────────────────────────────────────────────────────
const PIECES = [
  [[0, 0]],
  [[0, 0], [0, 1]],
  [[0, 0], [1, 0]],
  [[0, 0], [0, 1], [0, 2]],
  [[0, 0], [1, 0], [2, 0]],
  [[0, 0], [1, 0], [1, 1]],
  [[0, 0], [0, 1], [1, 0]],
  [[0, 0], [0, 1], [1, 1]],
  [[0, 1], [1, 0], [1, 1]],
  [[0, 0], [0, 1], [1, 0], [1, 1]],
  [[0, 0], [0, 1], [0, 2], [0, 3]],
  [[0, 0], [1, 0], [2, 0], [3, 0]],
  [[0, 0], [1, 0], [2, 0], [2, 1]],
  [[0, 0], [0, 1], [1, 0], [2, 0]],
  [[0, 0], [0, 1], [0, 2], [1, 0]],
  [[0, 0], [0, 1], [0, 2], [1, 2]],
  [[0, 0], [1, 0], [1, 1], [1, 2]],
  [[0, 2], [1, 0], [1, 1], [1, 2]],
  [[0, 1], [0, 2], [1, 0], [1, 1]],
  [[0, 0], [0, 1], [1, 1], [1, 2]],
  [[0, 0], [1, 0], [1, 1], [2, 1]],
  [[0, 1], [1, 0], [1, 1], [2, 0]],
  [[0, 0], [0, 1], [0, 2], [1, 1]],
  [[0, 0], [1, 0], [1, 1], [2, 0]],
  [[0, 1], [1, 0], [1, 1], [1, 2]],
  [[0, 0], [0, 1], [1, 0], [2, 0]],
  [[0,0],[0,1],[0,2],[1,0],[1,1],[1,2],[2,0],[2,1],[2,2]],
  [[0,0],[0,1],[0,2],[0,3],[0,4]],
  [[0,0],[1,0],[2,0],[3,0],[4,0]],
];

// ─── Room State ───────────────────────────────────────────────────────────────
const rooms = new Map();

// ID of the current public waiting room (cleared when game starts)
let publicRoomId = null;

const PLAYER_COLORS = ['#ef4444', '#3b82f6', '#22c55e', '#a855f7', '#f59e0b', '#06b6d4'];

// Random animal names for auto-assign
const ADJECTIVES = ['快速', '勇敢', '神秘', '閃亮', '冰冷', '火熱', '超級', '瘋狂', '極速', '無敵'];
const NOUNS      = ['狐狸', '老虎', '熊貓', '獅子', '老鷹', '鯊魚', '蛟龍', '獵豹', '犀牛', '北極熊'];
function randomName() {
  const a = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
  const n = NOUNS[Math.floor(Math.random() * NOUNS.length)];
  return a + n;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function generateRoomId() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let id = '';
  for (let i = 0; i < 6; i++) id += chars[Math.floor(Math.random() * chars.length)];
  return id;
}

function randomPiece() { return PIECES[Math.floor(Math.random() * PIECES.length)]; }
function generateHand() { return [randomPiece(), randomPiece(), randomPiece()]; }
function createGrid(size) { return Array.from({ length: size }, () => Array(size).fill(null)); }
function getGridSize(n) { return 8 + n; }

function getRoomPublicState(room) {
  const players = {};
  room.players.forEach((p, id) => {
    players[id] = {
      id, name: p.name, color: p.color,
      score: p.score, isReady: p.isReady,
      isEliminated: p.isEliminated, hand: p.hand,
    };
  });
  return {
    id: room.id, hostId: room.hostId,
    players, grid: room.grid, gridSize: room.gridSize,
    currentTurnPlayerId: room.currentTurnPlayerId,
    turnOrder: room.turnOrder,
    gamePhase: room.gamePhase, timeLeft: room.timeLeft,
  };
}

// ── Get or create the public waiting room ─────────────────────────────────────
function getOrCreatePublicRoom() {
  if (publicRoomId) {
    const room = rooms.get(publicRoomId);
    if (room && room.gamePhase === 'lobby' && room.players.size < 6) return room;
    publicRoomId = null; // stale, create new
  }
  let id;
  do { id = generateRoomId(); } while (rooms.has(id));
  const room = {
    id, hostId: null,
    players: new Map(),
    grid: null, gridSize: 0,
    currentTurnPlayerId: null, turnOrder: [],
    gamePhase: 'lobby', timeLeft: 0, turnTimer: null,
    isPublic: true,
  };
  rooms.set(id, room);
  publicRoomId = id;
  return room;
}

// ─── Game Logic ───────────────────────────────────────────────────────────────
function canPlace(grid, piece, row, col, gridSize) {
  for (const [dr, dc] of piece) {
    const r = row + dr, c = col + dc;
    if (r < 0 || r >= gridSize || c < 0 || c >= gridSize) return false;
    if (grid[r][c] !== null) return false;
  }
  return true;
}

function hasAnyValidMove(room, playerId) {
  const player = room.players.get(playerId);
  if (!player) return false;
  const { grid, gridSize } = room;
  for (const piece of player.hand) {
    if (!piece) continue;
    for (let r = 0; r < gridSize; r++)
      for (let c = 0; c < gridSize; c++)
        if (canPlace(grid, piece, r, c, gridSize)) return true;
  }
  return false;
}

function clearTurnTimer(room) {
  if (room.turnTimer) { clearInterval(room.turnTimer); room.turnTimer = null; }
}

function endGame(room, winnerId) {
  room.gamePhase = 'ended';
  clearTurnTimer(room);
  const winner = winnerId ? room.players.get(winnerId) : null;
  io.to(room.id).emit('game_over', {
    winnerId, winnerName: winner ? winner.name : '無',
    state: getRoomPublicState(room),
  });
  // Clean up room after delay
  setTimeout(() => rooms.delete(room.id), 60000);
}

function eliminatePlayer(room, playerId, reason) {
  const player = room.players.get(playerId);
  if (!player || player.isEliminated) return;
  player.isEliminated = true;

  io.to(room.id).emit('player_eliminated', {
    playerId, playerName: player.name, reason,
    state: getRoomPublicState(room),
  });

  const active = [...room.players.values()].filter(p => !p.isEliminated);
  if (active.length <= 1) endGame(room, active[0]?.id || null);
  else nextTurn(room);
}

function nextTurn(room) {
  clearTurnTimer(room);
  const active = room.turnOrder.filter(id => {
    const p = room.players.get(id);
    return p && !p.isEliminated;
  });
  if (active.length <= 1) { endGame(room, active[0] || null); return; }

  const cur = active.indexOf(room.currentTurnPlayerId);
  room.currentTurnPlayerId = active[(cur + 1) % active.length];
  startTurn(room, room.currentTurnPlayerId);
}

function startTurn(room, playerId) {
  room.currentTurnPlayerId = playerId;
  room.timeLeft = 15;

  // ★ Always use room.currentTurnPlayerId (not the closed-over playerId) inside
  //   callbacks, so reconnection ID remapping is reflected correctly.
  if (!hasAnyValidMove(room, room.currentTurnPlayerId)) {
    const deadlockId = room.currentTurnPlayerId;
    setTimeout(() => {
      // Guard: only eliminate if this player is still the current turn player
      if (room.currentTurnPlayerId === deadlockId && room.gamePhase === 'playing') {
        eliminatePlayer(room, room.currentTurnPlayerId, 'deadlock');
      }
    }, 500);
    return;
  }

  io.to(room.id).emit('turn_changed', {
    playerId: room.currentTurnPlayerId,
    timeLeft: room.timeLeft,
    state: getRoomPublicState(room),
  });

  room.turnTimer = setInterval(() => {
    room.timeLeft--;
    // ★ Use live room.currentTurnPlayerId — handles reconnect ID changes
    const currentId = room.currentTurnPlayerId;
    io.to(room.id).emit('timer_tick', { timeLeft: room.timeLeft, playerId: currentId });
    if (room.timeLeft <= 0) {
      clearTurnTimer(room);
      if (room.gamePhase === 'playing') {
        eliminatePlayer(room, currentId, 'timeout');
      }
    }
  }, 1000);
}

function clearLines(room) {
  const { grid, gridSize } = room;
  const rowsToClear = [], colsToClear = [];
  for (let r = 0; r < gridSize; r++)
    if (grid[r].every(c => c !== null)) rowsToClear.push(r);
  for (let c = 0; c < gridSize; c++) {
    let full = true;
    for (let r = 0; r < gridSize; r++) if (grid[r][c] === null) { full = false; break; }
    if (full) colsToClear.push(c);
  }
  for (const r of rowsToClear) for (let c = 0; c < gridSize; c++) grid[r][c] = null;
  for (const c of colsToClear) for (let r = 0; r < gridSize; r++) grid[r][c] = null;
  return rowsToClear.length + colsToClear.length;
}

// ─── Socket.IO ────────────────────────────────────────────────────────────────
io.on('connection', (socket) => {
  console.log(`[+] ${socket.id}`);

  // ── JOIN PUBLIC ROOM (one-click) ──────────────────────────────────────────
  socket.on('join_public', ({ playerName }, callback) => {
    const name = (playerName || '').trim() || randomName();
    const room = getOrCreatePublicRoom();

    // Assign color based on current count
    const colorIdx = room.players.size % PLAYER_COLORS.length;
    room.players.set(socket.id, {
      id: socket.id, name,
      color: PLAYER_COLORS[colorIdx],
      score: 0, isReady: false, isEliminated: false, hand: [],
    });

    // First player becomes host
    if (!room.hostId) room.hostId = socket.id;

    socket.join(room.id);
    socket.data.roomId = room.id;
    socket.data.playerName = name;

    callback?.({ roomId: room.id, playerId: socket.id, playerName: name });
    io.to(room.id).emit('room_updated', getRoomPublicState(room));
    console.log(`[Public] ${name} joined ${room.id} (${room.players.size} players)`);
  });

  // ── TOGGLE READY ─────────────────────────────────────────────────────────
  socket.on('toggle_ready', () => {
    const room = rooms.get(socket.data.roomId);
    if (!room || room.gamePhase !== 'lobby') return;
    const player = room.players.get(socket.id);
    if (!player) return;
    if (socket.id !== room.hostId) player.isReady = !player.isReady;
    io.to(room.id).emit('room_updated', getRoomPublicState(room));
  });

  // ── START GAME ───────────────────────────────────────────────────────────
  socket.on('start_game', (callback) => {
    const room = rooms.get(socket.data.roomId);
    if (!room) return callback?.({ error: '房間不存在' });
    if (socket.id !== room.hostId) return callback?.({ error: '只有房主可以開始遊戲' });
    if (room.players.size < 2) return callback?.({ error: '至少需要2名玩家' });
    if (room.gamePhase !== 'lobby') return callback?.({ error: '遊戲已開始' });

    let allReady = true;
    room.players.forEach((p, id) => { if (id !== room.hostId && !p.isReady) allReady = false; });
    if (!allReady) return callback?.({ error: '還有玩家尚未準備' });

    // Clear public slot so new players don't join this room
    if (publicRoomId === room.id) publicRoomId = null;

    const playerCount = room.players.size;
    room.gridSize = getGridSize(playerCount);
    room.grid = createGrid(room.gridSize);
    room.gamePhase = 'playing';
    room.turnOrder = [...room.players.keys()];

    room.players.forEach(p => {
      p.hand = generateHand();
      p.score = 0;
      p.isEliminated = false;
    });
    room.currentTurnPlayerId = room.turnOrder[0];

    callback?.({ success: true });
    io.to(room.id).emit('game_started', getRoomPublicState(room));
    startTurn(room, room.currentTurnPlayerId);
    console.log(`[Game] Started in ${room.id}, grid ${room.gridSize}x${room.gridSize}`);
  });

  // ── PLACE PIECE ──────────────────────────────────────────────────────────
  socket.on('place_piece', ({ pieceIndex, row, col }, callback) => {
    const room = rooms.get(socket.data.roomId);
    if (!room || room.gamePhase !== 'playing') return callback?.({ error: '遊戲未進行中' });
    if (room.currentTurnPlayerId !== socket.id) return callback?.({ error: '還沒輪到你' });

    const player = room.players.get(socket.id);
    if (!player || player.isEliminated) return callback?.({ error: '玩家狀態異常' });

    const piece = player.hand[pieceIndex];
    if (!piece) return callback?.({ error: '無效的方塊索引' });

    if (!canPlace(room.grid, piece, row, col, room.gridSize))
      return callback?.({ error: '該位置無法放置' });

    for (const [dr, dc] of piece) room.grid[row + dr][col + dc] = socket.id;

    player.hand[pieceIndex] = null;
    const clearedLines = clearLines(room);
    player.score += clearedLines;

    if (!player.hand.some(p => p !== null)) player.hand = generateHand();

    callback?.({ success: true, clearedLines });
    io.to(room.id).emit('game_state_updated', {
      clearedLines, placedBy: socket.id,
      state: getRoomPublicState(room),
    });
    nextTurn(room);
  });

  // ── RECONNECT to in-progress game ─────────────────────────────────────────
  socket.on('rejoin_game', ({ roomId, playerName }, callback) => {
    const room = rooms.get(roomId);
    if (!room) return callback?.({ error: '房間不存在或已結束' });

    if (room.gamePhase === 'lobby') {
      callback?.({ roomId, playerId: socket.id });
      return;
    }

    // Find matching player by name (old socket ID may differ)
    let matchId = null;
    room.players.forEach((p, id) => {
      if (p.name === playerName) matchId = id;
    });

    if (!matchId) {
      callback?.({ error: '找不到你的玩家紀錄' });
      return;
    }

    // Remap socket ID
    const player = room.players.get(matchId);

    // ★ Cancel the grace-period elimination timer
    if (player.disconnectTimer) {
      clearTimeout(player.disconnectTimer);
      player.disconnectTimer = null;
    }
    player.pendingDisconnect = false;

    // Only remap if the socket ID actually changed
    if (matchId !== socket.id) {
      player.id = socket.id;
      room.players.delete(matchId);
      room.players.set(socket.id, player);
      const tIdx = room.turnOrder.indexOf(matchId);
      if (tIdx !== -1) room.turnOrder[tIdx] = socket.id;
      if (room.currentTurnPlayerId === matchId) room.currentTurnPlayerId = socket.id;
      if (room.hostId === matchId) room.hostId = socket.id;
    }

    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.playerName = playerName;

    callback?.({ roomId, playerId: socket.id, reconnected: true });
    // Push full state so the client can render immediately
    socket.emit('game_started', getRoomPublicState(room));
    if (room.gamePhase === 'playing') {
      socket.emit('turn_changed', {
        playerId: room.currentTurnPlayerId,
        timeLeft: room.timeLeft,
        state: getRoomPublicState(room),
      });
    }
    console.log(`[Rejoin] ${playerName} reconnected to ${roomId}`);
  });

  // ── DISCONNECT ───────────────────────────────────────────────────────────
  socket.on('disconnect', () => {
    console.log(`[-] ${socket.id}`);
    const room = rooms.get(socket.data.roomId);
    if (!room) return;

    if (room.gamePhase === 'lobby') {
      room.players.delete(socket.id);
      if (room.players.size === 0) {
        rooms.delete(room.id);
        if (publicRoomId === room.id) publicRoomId = null;
        return;
      }
      if (room.hostId === socket.id) {
        room.hostId = [...room.players.keys()][0];
        const newHost = room.players.get(room.hostId);
        if (newHost) newHost.isReady = true;
      }
      io.to(room.id).emit('room_updated', getRoomPublicState(room));
    } else if (room.gamePhase === 'playing') {
      // ── Grace period: browser navigates lobby→game.html causing a brief
      //    disconnect before the new game-page socket can rejoin.
      //    Wait 8 s before eliminating so reconnection has time to arrive.
      const player = room.players.get(socket.id);
      if (!player) return;
      player.pendingDisconnect = true;
      console.log(`[Grace] ${player.name} has 8s to reconnect`);
      player.disconnectTimer = setTimeout(() => {
        if (player.pendingDisconnect) {
          console.log(`[Eliminate] ${player.name} timed out reconnecting`);
          eliminatePlayer(room, player.id, 'disconnect');
        }
      }, 8000);
    }
  });
});

// ─── Start Server ─────────────────────────────────────────────────────────────
server.listen(PORT, () => {
  console.log(`🚀 Block Blast! Server running on http://localhost:${PORT}`);
});
