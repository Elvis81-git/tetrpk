/**
 * Block Blast! — Lobby Client (lobby.js)
 * One-click public join — no room codes needed.
 */

const S = {
  socket: null,
  myId: null,
  myName: null,
  roomId: null,
  isHost: false,
};

// ─── DOM ──────────────────────────────────────────────────────────────────────
const elPageHome    = document.getElementById('page-home');
const elPageWaiting = document.getElementById('page-waiting');
const elNameInput   = document.getElementById('player-name-input');
const elBtnJoin     = document.getElementById('btn-join');
const elBtnReady    = document.getElementById('btn-ready');
const elBtnStart    = document.getElementById('btn-start');
const elBtnLeave    = document.getElementById('btn-leave');
const elPlayerList  = document.getElementById('player-list');
const elGridHint    = document.getElementById('grid-hint');
const elSubtitle    = document.getElementById('waiting-subtitle');
const elToastCont   = document.getElementById('toast-container');

// ─── Toast ────────────────────────────────────────────────────────────────────
function showToast(msg, type = 'info', ms = 3000) {
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  t.textContent = msg;
  elToastCont.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

// ─── Navigation ───────────────────────────────────────────────────────────────
function showPage(name) {
  elPageHome.classList.toggle('hidden', name !== 'home');
  elPageWaiting.classList.toggle('hidden', name !== 'waiting');
  if (name !== 'home') {
    const card = document.querySelector(`#page-${name} .glass-card`);
    if (card) { card.classList.remove('slide-in'); void card.offsetWidth; card.classList.add('slide-in'); }
  }
}

// ─── Connect & Join ───────────────────────────────────────────────────────────
function connect() {
  S.socket = io({ transports: ['websocket', 'polling'] });

  S.socket.on('connect', () => {
    console.log('[Socket] id =', S.socket.id);
  });

  S.socket.on('disconnect', () => {
    showToast('與伺服器失去連線', 'error', 8000);
  });

  S.socket.on('room_updated', (state) => renderWaiting(state));

  S.socket.on('game_started', (state) => {
    // Save session and redirect to game
    sessionStorage.setItem('bb_room_id',    state.id);
    sessionStorage.setItem('bb_player_id',  S.myId);
    sessionStorage.setItem('bb_player_name', S.myName);
    window.location.href = '/game.html';
  });
}

// ─── Join Button ──────────────────────────────────────────────────────────────
elBtnJoin.addEventListener('click', () => {
  if (!S.socket) connect();
  const name = elNameInput.value.trim();  // empty = server will auto-name
  elBtnJoin.disabled = true;
  elBtnJoin.textContent = '連線中…';

  // Wait for socket to connect then emit
  const doJoin = () => {
    S.socket.emit('join_public', { playerName: name }, (res) => {
      elBtnJoin.disabled = false;
      elBtnJoin.textContent = '🎮 加入遊戲';
      if (res?.error) { showToast(res.error, 'error'); return; }
      S.myId   = res.playerId;
      S.myName = res.playerName;
      S.roomId = res.roomId;
      showPage('waiting');
    });
  };

  if (S.socket.connected) {
    doJoin();
  } else {
    S.socket.once('connect', doJoin);
    S.socket.connect();
  }
});

elNameInput.addEventListener('keydown', e => { if (e.key === 'Enter') elBtnJoin.click(); });

// ─── Ready ────────────────────────────────────────────────────────────────────
elBtnReady.addEventListener('click', () => {
  S.socket?.emit('toggle_ready');
});

// ─── Start ────────────────────────────────────────────────────────────────────
elBtnStart.addEventListener('click', () => {
  elBtnStart.disabled = true;
  S.socket?.emit('start_game', (res) => {
    if (res?.error) { showToast(res.error, 'error'); elBtnStart.disabled = false; }
  });
});

// ─── Leave ───────────────────────────────────────────────────────────────────
elBtnLeave.addEventListener('click', () => {
  S.socket?.disconnect();
  S.socket = null;
  S.myId = S.myName = S.roomId = null;
  showPage('home');
});

// ─── Render Waiting Room ──────────────────────────────────────────────────────
function renderWaiting(room) {
  const count   = Object.keys(room.players).length;
  const gridSz  = 8 + count;
  S.isHost = room.hostId === S.myId;

  // Subtitle
  elSubtitle.textContent = count === 1
    ? '等待其他玩家加入…'
    : `已有 ${count} 位玩家，最多 6 人`;

  // Grid hint
  elGridHint.textContent = `目前 ${count} 人 → 網格 ${gridSz}×${gridSz}`;

  // Player list
  elPlayerList.innerHTML = '';
  Object.values(room.players).forEach(p => {
    const isMe   = p.id === S.myId;
    const isHost = p.id === room.hostId;

    const row = document.createElement('div');
    row.className = `player-row${(isHost || p.isReady) ? ' ready-row' : ''}`;

    const av = document.createElement('div');
    av.className = 'opponent-avatar';
    av.style.cssText = `background:${p.color};width:30px;height:30px;font-size:.75rem;flex-shrink:0`;
    av.textContent = p.name.charAt(0).toUpperCase();

    const nm = document.createElement('span');
    nm.className = 'font-semibold text-sm flex-1 truncate';
    nm.textContent = p.name + (isMe ? ' (你)' : '');

    const badges = document.createElement('div');
    badges.className = 'flex gap-1 flex-shrink-0';
    if (isHost) {
      const b = document.createElement('span');
      b.className = 'host-badge'; b.textContent = '房主';
      badges.appendChild(b);
    }
    const rb = document.createElement('span');
    if (isHost || p.isReady) {
      rb.className = 'ready-badge'; rb.textContent = '已準備';
    } else {
      rb.className = 'waiting-badge'; rb.textContent = '等待中';
    }
    badges.appendChild(rb);

    row.append(av, nm, badges);
    elPlayerList.appendChild(row);
  });

  // Buttons
  if (S.isHost) {
    elBtnReady.classList.add('hidden');
    elBtnStart.classList.remove('hidden');
    const players = Object.values(room.players);
    const nonHost = players.filter(p => p.id !== room.hostId);
    const allReady = nonHost.length > 0 && nonHost.every(p => p.isReady);
    elBtnStart.disabled = count < 2 || !allReady;
    elBtnStart.title = count < 2 ? '需要至少 2 名玩家' : (!allReady ? '等待所有玩家準備' : '');
  } else {
    elBtnStart.classList.add('hidden');
    elBtnReady.classList.remove('hidden');
    const me = room.players[S.myId];
    if (me) {
      elBtnReady.textContent = me.isReady ? '✅ 已準備（點擊取消）' : '⬜ 準備';
      elBtnReady.className = `btn btn-ready py-3 text-base${me.isReady ? ' active' : ''}`;
    }
  }
}
