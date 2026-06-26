/**
 * Block Blast! — Game Client (game.js)
 *
 * Key fix: G.myId is updated from the server's response after reconnection,
 * NOT from the stale sessionStorage playerId (which was a different socket ID).
 */

// ═══════════════════════════════════════════════════════════════
// 0. Session
// ═══════════════════════════════════════════════════════════════
const SESSION = {
  roomId:     sessionStorage.getItem('bb_room_id'),
  playerName: sessionStorage.getItem('bb_player_name') || '',
};

if (!SESSION.roomId) { window.location.href = '/'; }

const G = {
  socket:             null,
  roomState:          null,
  myId:               null,        // SET after server confirms reconnect
  selectedPieceIndex: null,
  isDragging:         false,
  dragPieceIndex:     null,
  hoveredCell:        null,
  isMyTurn:           false,
  isEliminated:       false,
  timerMax:           15,
};

// ═══════════════════════════════════════════════════════════════
// 1. DOM References
// ═══════════════════════════════════════════════════════════════
const elGrid          = document.getElementById('game-grid');
const elOpponents     = document.getElementById('opponents-row');
const elTurnLabel     = document.getElementById('turn-label');
const elTimerFill     = document.getElementById('timer-bar-fill');
const elTimerCount    = document.getElementById('timer-count');
const elMyScore       = document.getElementById('my-score');
const elMyName        = document.getElementById('my-name');
const elMyAvatar      = document.getElementById('my-avatar');
const elMyEliminTag   = document.getElementById('my-eliminated-tag');
const elPieceSlots    = [0,1,2].map(i => document.getElementById(`piece-slot-${i}`));
const elDragGhost     = document.getElementById('drag-ghost');
const elToastCont     = document.getElementById('toast-container');
const elModalGameOver = document.getElementById('modal-gameover');
const elGameOverEmoji = document.getElementById('gameover-emoji');
const elGameOverTitle = document.getElementById('gameover-title');
const elGameOverDesc  = document.getElementById('gameover-desc');
const elGameOverScores= document.getElementById('gameover-scores');
const elBtnBackLobby  = document.getElementById('btn-back-lobby');
const elModalElim     = document.getElementById('modal-eliminated');
const elElimReason    = document.getElementById('eliminated-reason');
const elBtnCloseElim  = document.getElementById('btn-close-eliminated');

// ═══════════════════════════════════════════════════════════════
// 2. Utilities
// ═══════════════════════════════════════════════════════════════
function showToast(msg, type = 'info', ms = 3000) {
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  t.textContent = msg;
  elToastCont.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

function getMyPlayer()  { return G.roomState?.players?.[G.myId]; }
function getMyHand()    { return getMyPlayer()?.hand || [null, null, null]; }

function getActivePieceIndex() {
  return G.isDragging ? G.dragPieceIndex : G.selectedPieceIndex;
}

function getPieceCells(piece, baseR, baseC) {
  return piece.map(([dr, dc]) => ({ r: baseR + dr, c: baseC + dc }));
}

function isPlacementValid(piece, baseR, baseC, grid, gridSize) {
  if (!piece) return false;
  for (const [dr, dc] of piece) {
    const r = baseR + dr, c = baseC + dc;
    if (r < 0 || r >= gridSize || c < 0 || c >= gridSize) return false;
    if (grid[r][c] !== null) return false;
  }
  return true;
}

function anchorFromHover(piece, hovR, hovC) {
  if (!piece || piece.length === 0) return { r: hovR, c: hovC };
  const rows = piece.map(([dr]) => dr);
  const cols = piece.map(([, dc]) => dc);
  const centerDR = Math.round((Math.min(...rows) + Math.max(...rows)) / 2);
  const centerDC = Math.round((Math.min(...cols) + Math.max(...cols)) / 2);
  return { r: hovR - centerDR, c: hovC - centerDC };
}

// ═══════════════════════════════════════════════════════════════
// 3. Socket.IO Connection + Reconnect
// ═══════════════════════════════════════════════════════════════
function connectSocket() {
  G.socket = io({ transports: ['websocket', 'polling'] });

  G.socket.on('connect', () => {
    console.log('[Socket] New id:', G.socket.id);
    // Send rejoin request — server remaps socket ID and returns confirmed playerId
    G.socket.emit('rejoin_game', {
      roomId:     SESSION.roomId,
      playerName: SESSION.playerName,
    }, (res) => {
      if (res?.error) {
        console.warn('[rejoin_game]', res.error);
        showToast('無法重新加入遊戲，返回大廳', 'error', 3000);
        setTimeout(() => { sessionStorage.clear(); window.location.href = '/'; }, 3000);
        return;
      }
      // ★ KEY FIX: use the NEW socket ID confirmed by server
      G.myId = res.playerId;
      console.log('[Rejoin] My confirmed ID:', G.myId);
    });
  });

  G.socket.on('disconnect', () => {
    showToast('與伺服器失去連線', 'error', 8000);
  });

  // ── Server events ──────────────────────────────────────────
  G.socket.on('game_started', (state) => {
    // Also update myId if it changed (server may send this on reconnect)
    if (!G.myId) G.myId = G.socket.id;
    G.roomState = state;
    fullRender(state);
  });

  G.socket.on('game_state_updated', ({ state, clearedLines, placedBy }) => {
    G.roomState = state;
    fullRender(state);
    if (clearedLines > 0) {
      const pName = state.players[placedBy]?.name || '對手';
      showToast(`${pName} 消除了 ${clearedLines} 行/列！ 🎉`, 'success');
    }
  });

  G.socket.on('turn_changed', ({ playerId, timeLeft, state }) => {
    G.roomState = state;
    G.isMyTurn = (playerId === G.myId) && !G.isEliminated;
    G.selectedPieceIndex = null;
    clearPreview();
    fullRender(state);
    updateTimerBar(timeLeft);
    updateTurnLabel(state, playerId, timeLeft);
    updatePieceTrayInteractivity();
    if (G.isMyTurn) showToast('輪到你了！', 'success', 2000);
  });

  G.socket.on('timer_tick', ({ timeLeft, playerId }) => {
    if (G.roomState) { G.roomState.timeLeft = timeLeft; G.roomState.currentTurnPlayerId = playerId; }
    updateTimerBar(timeLeft);
    elTimerCount.textContent = timeLeft;
    elTimerCount.style.color = timeLeft <= 5 ? '#ef4444' : 'var(--text)';
  });

  G.socket.on('player_eliminated', ({ playerId, playerName, reason, state }) => {
    G.roomState = state;
    fullRender(state);
    const reasonText = { timeout:'超時未行動', deadlock:'無路可走', disconnect:'玩家斷線' }[reason] || reason;
    if (playerId === G.myId) {
      G.isEliminated = true;
      G.isMyTurn = false;
      elMyEliminTag.classList.remove('hidden');
      elElimReason.textContent = `原因：${reasonText}。可繼續觀戰剩餘玩家。`;
      elModalElim.classList.remove('hidden');
    } else {
      showToast(`${playerName} 已被淘汰（${reasonText}）`, 'error', 4000);
    }
  });

  G.socket.on('game_over', ({ winnerId, winnerName, state }) => {
    G.roomState = state;
    fullRender(state);
    showGameOverModal(state, winnerId, winnerName);
  });
}

// ═══════════════════════════════════════════════════════════════
// 4. Grid Resize — JS-based square sizing
// ═══════════════════════════════════════════════════════════════
const elGridWrapper   = document.getElementById('grid-wrapper');
const elGridContainer = document.getElementById('game-grid-container');

function resizeGridContainer() {
  if (!elGridWrapper || !elGridContainer) return;
  const rect = elGridWrapper.getBoundingClientRect();
  const pad  = 12; // total padding on each axis
  const size = Math.max(40, Math.min(rect.width - pad, rect.height - pad));
  elGridContainer.style.width  = size + 'px';
  elGridContainer.style.height = size + 'px';
}

window.addEventListener('resize', resizeGridContainer);
window.addEventListener('orientationchange', () => setTimeout(resizeGridContainer, 100));

// ═══════════════════════════════════════════════════════════════
// 5. Full Render
// ═══════════════════════════════════════════════════════════════
function fullRender(state) {
  if (!state) return;
  resizeGridContainer();
  renderGrid(state);
  renderOpponents(state);
  renderMyInfo(state);
  renderPieceTray(state);
  updateTurnLabel(state, state.currentTurnPlayerId, state.timeLeft);
  updateTimerBar(state.timeLeft ?? G.timerMax);
}

// ─── Grid ──────────────────────────────────────────────────────
function renderGrid(state) {
  const { grid, gridSize } = state;
  if (!grid || !gridSize) return;

  elGrid.style.gridTemplateColumns = `repeat(${gridSize}, 1fr)`;

  if (elGrid.children.length !== gridSize * gridSize) {
    elGrid.innerHTML = '';
    for (let r = 0; r < gridSize; r++) {
      for (let c = 0; c < gridSize; c++) {
        const cell = document.createElement('div');
        cell.className = 'grid-cell';
        cell.dataset.r = r;
        cell.dataset.c = c;
        attachCellEvents(cell);
        elGrid.appendChild(cell);
      }
    }
  }

  const cells = elGrid.children;
  for (let r = 0; r < gridSize; r++) {
    for (let c = 0; c < gridSize; c++) {
      const cell = cells[r * gridSize + c];
      const occupant = grid[r][c];
      if (occupant) {
        cell.style.background = state.players[occupant]?.color || '#555';
        cell.style.opacity = '1';
        cell.classList.add('occupied');
      } else {
        cell.style.background = '';
        cell.style.opacity = '';
        cell.classList.remove('occupied');
      }
    }
  }
}

// ─── Opponents ────────────────────────────────────────────────
function renderOpponents(state) {
  elOpponents.innerHTML = '';
  Object.values(state.players).forEach(p => {
    if (p.id === G.myId) return;
    const isActive = state.currentTurnPlayerId === p.id;

    const card = document.createElement('div');
    card.className = `opponent-card${p.isEliminated ? ' eliminated' : ''}${isActive ? ' active-turn' : ''}`;

    const av = document.createElement('div');
    av.className = 'opponent-avatar';
    av.style.cssText = `background:${p.color};width:28px;height:28px;font-size:.7rem`;
    av.textContent = p.name.charAt(0).toUpperCase();

    const info = document.createElement('div');
    info.className = 'flex flex-col min-w-0';
    info.innerHTML = `
      <span class="font-semibold truncate" style="max-width:64px;font-size:0.7rem">${p.name}${p.isEliminated ? ' 💀' : ''}</span>
      <span style="font-size:0.65rem;color:var(--text-muted)">${p.score} 行</span>
    `;

    card.appendChild(av);
    card.appendChild(info);
    elOpponents.appendChild(card);
  });
}

// ─── My Info ──────────────────────────────────────────────────
function renderMyInfo(state) {
  const me = state.players[G.myId];
  if (!me) return;
  elMyName.textContent = me.name;
  elMyAvatar.textContent = me.name.charAt(0).toUpperCase();
  elMyAvatar.style.background = me.color;
  const prev = parseInt(elMyScore.textContent) || 0;
  elMyScore.textContent = me.score;
  if (me.score > prev) {
    elMyScore.classList.remove('score-pop'); void elMyScore.offsetWidth;
    elMyScore.classList.add('score-pop');
  }
  G.isMyTurn = (state.currentTurnPlayerId === G.myId) && !me.isEliminated && !G.isEliminated;
}

// ─── Turn Label ───────────────────────────────────────────────
function updateTurnLabel(state, turnId, timeLeft) {
  if (!state || !turnId) { elTurnLabel.textContent = '等待中…'; return; }
  const p = state.players[turnId];
  if (!p) return;
  if (turnId === G.myId) {
    elTurnLabel.textContent = '🟢 輪到你了！';
    elTurnLabel.style.color = '#4ade80';
  } else {
    elTurnLabel.textContent = `⏳ ${p.name} 的回合`;
    elTurnLabel.style.color = 'var(--accent2)';
  }
  elTimerCount.textContent = timeLeft ?? '—';
  elTimerCount.style.color = (timeLeft ?? 16) <= 5 ? '#ef4444' : 'var(--text)';
}

// ─── Timer Bar ────────────────────────────────────────────────
function updateTimerBar(timeLeft) {
  const pct = Math.max(0, Math.min(100, ((timeLeft ?? G.timerMax) / G.timerMax) * 100));
  elTimerFill.style.width = pct + '%';
  elTimerFill.classList.remove('warning', 'danger');
  if (pct <= 20) elTimerFill.classList.add('danger');
  else if (pct <= 40) elTimerFill.classList.add('warning');
}

// ═══════════════════════════════════════════════════════════════
// 5. Piece Tray
// ═══════════════════════════════════════════════════════════════
function renderPieceTray(state) {
  const me = state.players[G.myId];
  if (!me) return;
  const hand = me.hand || [null, null, null];

  elPieceSlots.forEach((slot, i) => {
    slot.innerHTML = '';
    const piece = hand[i];

    if (!piece) {
      slot.classList.add('empty-slot');
      slot.classList.remove('selected', 'disabled');
      return;
    }

    slot.classList.remove('empty-slot');

    const rows = piece.map(([dr]) => dr);
    const cols = piece.map(([, dc]) => dc);
    const minR = Math.min(...rows), maxR = Math.max(...rows);
    const minC = Math.min(...cols), maxC = Math.max(...cols);
    const numR = maxR - minR + 1;
    const numC = maxC - minC + 1;

    const mini = document.createElement('div');
    mini.className = 'mini-piece-grid';
    const sz = Math.min(16, Math.floor(56 / Math.max(numR, numC, 1)));
    mini.style.gridTemplateColumns = `repeat(${numC}, ${sz}px)`;
    mini.style.gridTemplateRows    = `repeat(${numR}, ${sz}px)`;

    const pieceSet = new Set(piece.map(([dr, dc]) => `${dr},${dc}`));
    for (let r = minR; r <= maxR; r++) {
      for (let c = minC; c <= maxC; c++) {
        const cell = document.createElement('div');
        cell.className = 'mini-cell';
        cell.style.width = cell.style.height = sz + 'px';
        if (pieceSet.has(`${r},${c}`)) {
          cell.style.background = me.color;
          cell.style.boxShadow = `0 0 4px ${me.color}80`;
        } else {
          cell.style.background = 'transparent';
        }
        mini.appendChild(cell);
      }
    }
    slot.appendChild(mini);
    slot.classList.toggle('selected', i === G.selectedPieceIndex);
  });

  updatePieceTrayInteractivity();
}

function updatePieceTrayInteractivity() {
  const active = G.isMyTurn && !G.isEliminated;
  elPieceSlots.forEach(s => s.classList.toggle('disabled', !active));
}

// Slot clicks
elPieceSlots.forEach((slot, i) => {
  slot.addEventListener('click', () => {
    if (!G.isMyTurn || G.isEliminated) return;
    const hand = getMyHand();
    if (!hand[i]) return;
    G.selectedPieceIndex = G.selectedPieceIndex === i ? null : i;
    renderPieceTray(G.roomState);
    clearPreview();
  });
});

// ═══════════════════════════════════════════════════════════════
// 6. Grid Cell Events
// ═══════════════════════════════════════════════════════════════
function attachCellEvents(cell) {
  cell.addEventListener('mouseenter', () => {
    if (!G.isMyTurn || G.isEliminated) return;
    const r = +cell.dataset.r, c = +cell.dataset.c;
    G.hoveredCell = { r, c };
    showPreview(r, c);
  });
  cell.addEventListener('mouseleave', () => {
    if (!G.isDragging) clearPreview();
  });
  cell.addEventListener('click', () => {
    if (!G.isMyTurn || G.isEliminated) return;
    if (G.selectedPieceIndex === null) { showToast('請先選擇一個方塊', 'info', 1500); return; }
    tryPlacePiece(G.selectedPieceIndex, +cell.dataset.r, +cell.dataset.c, true);
  });
}

function showPreview(hovR, hovC) {
  clearPreview();
  const idx = getActivePieceIndex();
  if (idx === null) return;
  const piece = getMyHand()[idx];
  if (!piece || !G.roomState) return;
  const { r: baseR, c: baseC } = anchorFromHover(piece, hovR, hovC);
  const valid = isPlacementValid(piece, baseR, baseC, G.roomState.grid, G.roomState.gridSize);
  getPieceCells(piece, baseR, baseC).forEach(({ r, c }) => {
    const el = elGrid.children[r * G.roomState.gridSize + c];
    if (el && !el.classList.contains('occupied'))
      el.classList.add(valid ? 'preview-valid' : 'preview-invalid');
  });
}

function clearPreview() {
  elGrid.querySelectorAll('.preview-valid,.preview-invalid').forEach(el =>
    el.classList.remove('preview-valid', 'preview-invalid'));
}

// ═══════════════════════════════════════════════════════════════
// 7. Place Piece
// ═══════════════════════════════════════════════════════════════
function tryPlacePiece(pieceIdx, hovR, hovC, centered) {
  const piece = getMyHand()[pieceIdx];
  if (!piece) return;
  const { r: baseR, c: baseC } = centered ? anchorFromHover(piece, hovR, hovC) : { r: hovR, c: hovC };

  if (!G.roomState || !isPlacementValid(piece, baseR, baseC, G.roomState.grid, G.roomState.gridSize)) {
    showToast('這裡無法放置', 'error', 1500);
    clearPreview();
    return;
  }

  G.selectedPieceIndex = null;
  clearPreview();

  G.socket.emit('place_piece', { pieceIndex: pieceIdx, row: baseR, col: baseC }, (res) => {
    if (res?.error) showToast(res.error, 'error');
  });
}

// ═══════════════════════════════════════════════════════════════
// 8. Drag (Mouse + Touch) — RAF-smoothed, offset on touch
// ═══════════════════════════════════════════════════════════════

// How far ABOVE the finger the ghost floats on touch (px)
const TOUCH_GHOST_OFFSET_Y = 110;

// RAF state — batch all pointer updates to one frame
let _rafId       = null;
let _pendingX    = 0;
let _pendingY    = 0;
let _pendingIsTouch = false;

function scheduleDragFrame(x, y, isTouch) {
  _pendingX = x;
  _pendingY = y;
  _pendingIsTouch = isTouch;
  if (_rafId) return;                  // already scheduled
  _rafId = requestAnimationFrame(() => {
    _rafId = null;
    const offsetY = _pendingIsTouch ? TOUCH_GHOST_OFFSET_Y : 0;
    moveDragGhost(_pendingX, _pendingY, offsetY);
    // Hit-test at the position where the ghost APPEARS (above finger)
    updateDragHover(_pendingX, _pendingY - offsetY);
  });
}

// ── Mouse ──────────────────────────────────────────────────
elPieceSlots.forEach((slot, i) => {
  slot.addEventListener('mousedown', e => {
    if (!G.isMyTurn || G.isEliminated || !getMyHand()[i]) return;
    e.preventDefault();
    startDrag(i, e.clientX, e.clientY, false);
  });
});

document.addEventListener('mousemove', e => {
  if (!G.isDragging) return;
  scheduleDragFrame(e.clientX, e.clientY, false);
});
document.addEventListener('mouseup', e => {
  if (!G.isDragging) return;
  const cell = getCellAt(e.clientX, e.clientY);
  endDrag(cell);
});


// ── Touch ──────────────────────────────────────────────────
elPieceSlots.forEach((slot, i) => {
  slot.addEventListener('touchstart', e => {
    if (!G.isMyTurn || G.isEliminated || !getMyHand()[i]) return;
    e.preventDefault();
    const t = e.touches[0];
    startDrag(i, t.clientX, t.clientY, true);
  }, { passive: false });
});

document.addEventListener('touchmove', e => {
  if (!G.isDragging) return;
  e.preventDefault();
  const t = e.touches[0];
  scheduleDragFrame(t.clientX, t.clientY, true);
}, { passive: false });

document.addEventListener('touchend', e => {
  if (!G.isDragging) return;
  const t = e.changedTouches[0];
  // Place where ghost APPEARS (above finger)
  const cell = getCellAt(t.clientX, t.clientY - TOUCH_GHOST_OFFSET_Y);
  endDrag(cell);
});

// ─── Drag helpers ─────────────────────────────────────────
function startDrag(i, x, y, isTouch = false) {
  G.isDragging = true;
  G.dragPieceIndex = i;
  G.selectedPieceIndex = null;

  const piece = getMyHand()[i];
  const me    = getMyPlayer();
  if (!piece || !me) return;

  const rows = piece.map(([dr]) => dr);
  const cols = piece.map(([, dc]) => dc);
  const minR = Math.min(...rows), maxR = Math.max(...rows);
  const minC = Math.min(...cols), maxC = Math.max(...cols);
  const sz = isTouch ? 30 : 22;   // larger on touch for visibility

  elDragGhost.innerHTML = '';
  const ghostGrid = document.createElement('div');
  ghostGrid.style.cssText = [
    `display:grid`,
    `grid-template-columns:repeat(${maxC - minC + 1},${sz}px)`,
    `grid-template-rows:repeat(${maxR - minR + 1},${sz}px)`,
    `gap:2px`,
  ].join(';');

  const pieceSet = new Set(piece.map(([dr, dc]) => `${dr},${dc}`));
  for (let r = minR; r <= maxR; r++) {
    for (let c = minC; c <= maxC; c++) {
      const cell = document.createElement('div');
      const filled = pieceSet.has(`${r},${c}`);
      cell.style.cssText = [
        `width:${sz}px`, `height:${sz}px`, `border-radius:4px`,
        `background:${filled ? me.color : 'transparent'}`,
        filled ? `box-shadow:0 0 6px ${me.color}88` : '',
      ].join(';');
      ghostGrid.appendChild(cell);
    }
  }
  elDragGhost.appendChild(ghostGrid);
  elDragGhost.style.display = 'block';
  const offsetY = isTouch ? TOUCH_GHOST_OFFSET_Y : 0;
  moveDragGhost(x, y, offsetY);
  renderPieceTray(G.roomState);
}

/**
 * GPU-accelerated ghost positioning via CSS transform (no layout reflow).
 * offsetY: px above the raw y to render the ghost center.
 */
function moveDragGhost(x, y, offsetY = 0) {
  elDragGhost.style.transform =
    `translate(calc(${x}px - 50%), calc(${y - offsetY}px - 50%))`;
}

/**
 * Only update preview when entering a NEW cell — avoids redundant DOM work.
 */
function updateDragHover(x, y) {
  const cell = getCellAt(x, y);
  if (cell) {
    const r = +cell.dataset.r, c = +cell.dataset.c;
    if (!G.hoveredCell || G.hoveredCell.r !== r || G.hoveredCell.c !== c) {
      G.hoveredCell = { r, c };
      showPreview(r, c);
    }
  } else {
    if (G.hoveredCell !== null) {
      clearPreview();
      G.hoveredCell = null;
    }
  }
}

function endDrag(cell) {
  if (_rafId) { cancelAnimationFrame(_rafId); _rafId = null; }
  G.isDragging = false;
  elDragGhost.style.display = 'none';
  clearPreview();
  if (cell) tryPlacePiece(G.dragPieceIndex, +cell.dataset.r, +cell.dataset.c, true);
  G.dragPieceIndex = null;
  G.hoveredCell = null;
  if (G.roomState) renderPieceTray(G.roomState);
}

function getCellAt(x, y) {
  const el = document.elementFromPoint(x, y);
  if (!el) return null;
  if (el.classList.contains('grid-cell')) return el;
  return el.closest?.('.grid-cell') || null;
}

// ═══════════════════════════════════════════════════════════════
// 10. Game Over Modal
// ═══════════════════════════════════════════════════════════════
function showGameOverModal(state, winnerId, winnerName) {
  elModalGameOver.classList.remove('hidden');
  const iWon = winnerId === G.myId;
  elGameOverEmoji.textContent = iWon ? '🏆' : '😔';
  elGameOverTitle.textContent = iWon ? '你贏了！' : '遊戲結束';
  elGameOverDesc.textContent  = iWon ? '恭喜你是最後的勝利者！' : `獲勝者：${winnerName}`;

  elGameOverScores.innerHTML = '';
  const sorted = Object.values(state.players).sort((a,b) => b.score - a.score);
  sorted.forEach((p, idx) => {
    const row = document.createElement('div');
    row.className = 'flex items-center gap-3 p-2 rounded-lg';
    row.style.background = 'rgba(255,255,255,0.04)';
    row.innerHTML = `
      <span class="font-black text-base w-6 text-center">${['🥇','🥈','🥉'][idx] || (idx+1)}</span>
      <div class="opponent-avatar" style="background:${p.color};width:28px;height:28px;font-size:.7rem;color:#fff;display:flex;align-items:center;justify-content:center;border-radius:50%;font-weight:800;flex-shrink:0">${p.name.charAt(0).toUpperCase()}</div>
      <span class="flex-1 font-semibold text-sm">${p.name}${p.id===G.myId?' (你)':''}</span>
      <span class="font-bold text-sm" style="color:var(--accent2)">${p.score} 行</span>
    `;
    elGameOverScores.appendChild(row);
  });
}

elBtnBackLobby.addEventListener('click', () => {
  sessionStorage.clear();
  window.location.href = '/';
});

elBtnCloseElim.addEventListener('click', () => {
  elModalElim.classList.add('hidden');
});

elGrid.addEventListener('mouseleave', () => {
  if (!G.isDragging) { clearPreview(); G.hoveredCell = null; }
});

// ═══════════════════════════════════════════════════════════════
// 11. INIT
// ═══════════════════════════════════════════════════════════════
resizeGridContainer();
connectSocket();
