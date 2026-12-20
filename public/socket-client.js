/*
 * Adapter Socket.IO tách riêng - đồng bộ Sảnh phòng chờ, danh sách phòng đang thi đấu,
 * chế độ xem trực tiếp (Spectator), thống kê số người đang online, tạo/vào/rời phòng,
 * nước đi, đồng hồ, chat & xin hòa/thua qua mạng giữa nhiều máy.
 */
(function () {
  if (typeof io !== 'function') {
    console.warn('[Socket.IO] Chưa tải được /socket.io/socket.io.js');
    return;
  }

  const socket = io();
  window.__CHESS_SOCKET__ = socket;

  let serverPlayingCount = 0;
  let serverOnlineCount = 0;
  let serverPlayingRooms = [];
  let isSpectating = false;

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatTimeBadge(sec) {
    if (!sec || sec === 0) return '♾️ Không giới hạn';
    return `⏱️ ${Math.floor(sec / 60)}p / lượt`;
  }

  function setDriverLabel(connected) {
    const badge = document.getElementById('network-driver-badge');
    const dot = document.getElementById('online-dot');
    const txt = document.getElementById('online-status-text');
    if (badge) badge.textContent = connected ? 'SOCKET.IO' : 'OFFLINE';
    if (dot) dot.className = connected ? 'w-2 h-2 rounded-full bg-emerald-400 animate-pulse' : 'w-2 h-2 rounded-full bg-amber-400';
    if (txt) txt.textContent = connected ? `Trực tuyến (${serverOnlineCount} online)` : 'Mất kết nối server';
  }

  function ensureOnlineStatsUI() {
    const panelPlayingEl = document.getElementById('playing-rooms-count-panel');
    if (panelPlayingEl && !document.getElementById('online-users-count-card')) {
      const card = panelPlayingEl.closest('.rounded-xl');
      const grid = card ? card.parentElement : null;
      if (grid) {
        const onlineCard = document.createElement('div');
        onlineCard.id = 'online-users-count-card';
        onlineCard.className = 'bg-gradient-to-br from-sky-950/90 to-slate-900 border border-sky-500/40 rounded-xl px-3 py-1.5 flex items-center justify-between shadow-sm';
        onlineCard.innerHTML = `
          <div>
            <div class="text-[11px] font-bold text-sky-300 flex items-center gap-1.5">
              <span class="w-2 h-2 rounded-full bg-sky-400 animate-pulse"></span>Online
            </div>
            <div class="text-[10px] text-slate-400 mt-0.5">Đang kết nối</div>
          </div>
          <div class="text-right">
            <span id="online-users-count-panel" class="font-mono text-xl font-black text-sky-400 leading-none">0</span>
            <span class="block text-[9px] text-sky-300/75 font-semibold">người</span>
          </div>
        `;
        grid.appendChild(onlineCard);
      }
    }

    const headerPlayingEl = document.getElementById('playing-rooms-count-header');
    if (headerPlayingEl && !document.getElementById('online-users-count-header')) {
      const parent = headerPlayingEl.parentElement;
      if (parent && parent.parentElement) {
        const badge = document.createElement('span');
        badge.className = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-500/15 border border-sky-500/40 text-sky-300 text-[11px] font-bold ml-1';
        badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-sky-400 animate-pulse"></span><span id="online-users-count-header">0</span> online`;
        parent.parentElement.appendChild(badge);
      }
    }
  }

  function ensurePlayingRoomsUI() {
    const waitingListEl = document.getElementById('open-rooms-list');
    if (!waitingListEl || document.getElementById('playing-rooms-section')) return;

    const section = document.createElement('div');
    section.id = 'playing-rooms-section';
    section.className = 'mt-3 pt-3 border-t border-slate-700/70';
    section.innerHTML = `
      <div class="flex items-center justify-between mb-2">
        <div class="text-[12px] font-bold text-rose-300 flex items-center gap-1.5">
          <span class="w-2 h-2 rounded-full bg-rose-500 animate-pulse"></span>
          Phòng đang thi đấu trực tiếp (<span id="playing-list-count">0</span>)
        </div>
        <span class="text-[10px] text-slate-400">Bấm để xem trực tiếp</span>
      </div>
      <div id="playing-rooms-list" class="max-h-48 overflow-y-auto space-y-2 pr-0.5">
        <div class="text-[11px] text-slate-400 text-center py-3 bg-slate-900/60 rounded-lg border border-dashed border-slate-700">
          Chưa có phòng nào đang thi đấu.
        </div>
      </div>
    `;
    waitingListEl.parentElement.appendChild(section);
  }

  function renderPlayingRoomsList() {
    ensurePlayingRoomsUI();
    const listEl = document.getElementById('playing-rooms-list');
    const countEl = document.getElementById('playing-list-count');
    if (countEl) countEl.textContent = serverPlayingRooms.length;
    if (!listEl) return;

    if (!serverPlayingRooms.length) {
      listEl.innerHTML = `
        <div class="text-[11px] text-slate-400 text-center py-3 bg-slate-900/60 rounded-lg border border-dashed border-slate-700">
          Chưa có phòng nào đang thi đấu.
        </div>
      `;
      return;
    }

    listEl.innerHTML = serverPlayingRooms.map((r) => {
      const title = escapeHtml(r.roomTitle || `Bàn #${r.roomCode}`);
      const code = escapeHtml(r.roomCode);
      const timeLabel = formatTimeBadge(r.timeLimit);
      const specCount = Number(r.spectatorCount || 0);
      const moveCount = Number(r.moveCount || 0);
      return `
        <div class="flex items-center justify-between gap-2 bg-slate-900/80 hover:bg-slate-800/90 border border-rose-500/30 rounded-lg px-2.5 py-2 transition">
          <div class="min-w-0">
            <div class="text-[12px] font-bold text-slate-100 truncate flex items-center gap-1.5">
              <span class="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse shrink-0"></span>
              ${title}
              <span class="text-[10px] font-mono text-rose-300/90 bg-rose-950/60 px-1.5 py-0.5 rounded">#${code}</span>
            </div>
            <div class="text-[10px] text-slate-400 mt-0.5 flex items-center gap-2 flex-wrap">
              <span>${timeLabel}</span>
              <span>• ${moveCount} nước</span>
              <span>• 👁 ${specCount} xem</span>
            </div>
          </div>
          <button
            type="button"
            data-spectate-room="${code}"
            class="shrink-0 px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-bold shadow-sm transition cursor-pointer"
          >
            Xem trực tiếp
          </button>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('[data-spectate-room]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const roomCode = btn.getAttribute('data-spectate-room');
        if (roomCode && typeof window.spectateOnlineRoom === 'function') {
          window.spectateOnlineRoom(roomCode);
        }
      });
    });
  }

  function updateSpectatorBanner(active, roomCode) {
    let banner = document.getElementById('spectator-mode-banner');
    const activeView = document.getElementById('online-active-view');
    if (!active) {
      if (banner) banner.remove();
      return;
    }
    if (!activeView) return;
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'spectator-mode-banner';
      banner.className = 'mb-2 px-3 py-2 rounded-xl bg-rose-950/80 border border-rose-500/50 text-rose-100 text-[12px] font-semibold flex items-center justify-between gap-2';
      activeView.insertBefore(banner, activeView.firstChild);
    }
    banner.innerHTML = `
      <span class="flex items-center gap-2">
        <span class="w-2 h-2 rounded-full bg-rose-400 animate-pulse"></span>
        <span>Đang xem trực tiếp phòng <strong class="font-mono text-white">#${escapeHtml(roomCode)}</strong> (Chế độ khán giả - chỉ xem)</span>
      </span>
      <button type="button" id="spectator-leave-btn" class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-[11px] font-bold cursor-pointer">
        Thoát xem
      </button>
    `;
    const btn = document.getElementById('spectator-leave-btn');
    if (btn) btn.onclick = () => window.leaveOnlineRoom();
  }

  function applyLobbySnapshot(snapshot) {
    if (!snapshot) return;
    if (typeof openRoomsMap !== 'undefined' && snapshot.waitingRooms) {
      openRoomsMap.clear();
      snapshot.waitingRooms.forEach((r) => {
        if (r && r.roomCode) {
          openRoomsMap.set(r.roomCode, r);
        }
      });
    }
    serverPlayingCount = Number(snapshot.playingCount || 0);
    serverOnlineCount = Number(snapshot.onlineCount || 0);
    serverPlayingRooms = Array.isArray(snapshot.playingRooms) ? snapshot.playingRooms : [];

    ensureOnlineStatsUI();
    ensurePlayingRoomsUI();

    if (typeof renderOpenRoomsList === 'function') renderOpenRoomsList();
    renderPlayingRoomsList();

    const headerCountEl = document.getElementById('playing-rooms-count-header');
    const panelPlayingEl = document.getElementById('playing-rooms-count-panel');
    if (headerCountEl) headerCountEl.textContent = serverPlayingCount;
    if (panelPlayingEl) panelPlayingEl.textContent = serverPlayingCount;

    const onlinePanelEl = document.getElementById('online-users-count-panel');
    const onlineHeaderEl = document.getElementById('online-users-count-header');
    if (onlinePanelEl) onlinePanelEl.textContent = serverOnlineCount;
    if (onlineHeaderEl) onlineHeaderEl.textContent = serverOnlineCount;

    setDriverLabel(socket.connected);
  }

  socket.on('connect', () => {
    setDriverLabel(true);
    socket.emit('lobby:query');
  });

  socket.on('disconnect', () => {
    setDriverLabel(false);
  });

  socket.on('lobby:update', (snapshot) => {
    applyLobbySnapshot(snapshot);
  });

  socket.on('room:state', (state) => {
    if (!state) return;
    if (typeof localRoomState !== 'undefined') localRoomState = state;
    if (typeof applyRemoteRoomState === 'function') {
      applyRemoteRoomState(state);
    }
  });

  socket.on('chat:append', (msg) => {
    if (!msg) return;
    if (typeof appendIncomingChatLocal === 'function') {
      appendIncomingChatLocal(msg);
    }
  });

  socket.on('room:closed', () => {
    if (typeof showToast === 'function') showToast('Chủ phòng đã đóng phòng!');
    if (typeof leaveOnlineRoom === 'function') leaveOnlineRoom();
  });

  window.spectateOnlineRoom = function (roomCode) {
    const code = String(roomCode || '').trim().toUpperCase();
    if (!code) return;
    if (typeof cleanupP2P === 'function') cleanupP2P();

    socket.emit('room:spectate', { roomCode: code }, (res) => {
      if (!res || !res.ok || !res.state) {
        if (typeof showToast === 'function') {
          showToast((res && res.error) || `Không thể xem phòng "${code}".`);
        }
        return;
      }
      isSpectating = true;
      localRoomState = res.state;
      currentRoomId = code;
      myOnlineColor = null;
      isRoomHost = false;
      isWaitingOpponent = false;

      if (typeof enterOnlineRoomSession === 'function') {
        enterOnlineRoomSession(code, 'r', false, 'SPECTATOR');
      }
      myOnlineColor = null;
      updateSpectatorBanner(true, code);

      if (typeof applyRemoteRoomState === 'function') {
        applyRemoteRoomState(res.state);
      }
      if (typeof showToast === 'function') {
        showToast(`👁 Đang xem trực tiếp phòng #${code}!`);
      }
    });
  };

  window.createOnlineRoom = async function () {
    if (typeof initAudio === 'function') initAudio();
    isSpectating = false;
    updateSpectatorBanner(false);

    const rawCustom = document.getElementById('custom-room-code').value.trim();
    const cleanCode = rawCustom.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const roomCode = cleanCode.length >= 3 ? cleanCode : generateRandomRoomCode();
    const roomTitle = rawCustom.length >= 2 ? rawCustom : `Bàn #${roomCode}`;
    const timeLimit = parseInt(document.getElementById('online-time-select').value, 10);
    const colorChoice = document.getElementById('online-color-select').value;
    const hostColor = colorChoice === 'random' ? (Math.random() < 0.5 ? 'r' : 'b') : colorChoice;
    const roomData = buildInitialRoomData(roomCode, roomTitle, timeLimit, hostColor);

    if (typeof cleanupP2P === 'function') cleanupP2P();
    localRoomState = roomData;

    socket.emit('room:create', roomData, (res) => {
      if (!res || !res.ok) {
        showToast((res && res.error) || 'Không tạo được phòng trên server!');
        return;
      }
      localRoomState = res.state;
      enterOnlineRoomSession(roomCode, hostColor, true, 'SOCKET.IO');
      chatMessages = res.state.chatMessages || [];
      renderChatMessages();
      isWaitingOpponent = true;
      showToast(`✅ Đã mở phòng "${roomTitle}" trên server! Bạn bè có thể vào chơi ngay.`);
    });
  };

  window.joinOnlineRoom = async function (overrideRoomCode = null) {
    if (typeof initAudio === 'function') initAudio();
    isSpectating = false;
    updateSpectatorBanner(false);

    const rawCode = overrideRoomCode !== null ? String(overrideRoomCode) : document.getElementById('join-room-code').value;
    const roomCode = rawCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!roomCode) {
      showToast('Vui lòng chọn một phòng trên sảnh hoặc nhập mã phòng!');
      return;
    }

    if (typeof cleanupP2P === 'function') cleanupP2P();

    socket.emit('room:join', { roomCode, guestId: currentUserId }, (res) => {
      if (!res || !res.ok || !res.state) {
        showToast((res && res.error) || `Không vào được phòng "${roomCode}".`);
        return;
      }
      const state = res.state;
      localRoomState = state;
      const guestColor = state.hostColor === 'r' ? 'b' : 'r';
      enterOnlineRoomSession(roomCode, guestColor, false, 'SOCKET.IO');
      applyRemoteRoomState(state);
      showToast(`🎉 Đã vào phòng ${roomCode}! Trận đấu bắt đầu!`);
    });
  };

  window.pushRoomUpdate = async function (patchObj) {
    if (isSpectating) return;
    if (!currentRoomId || !patchObj) return;
    if (localRoomState) {
      localRoomState = { ...localRoomState, ...patchObj, updatedAt: Date.now() };
    }
    socket.emit('room:patch', { roomCode: currentRoomId, patch: patchObj });
  };

  window.sendChatMessage = function (rawText) {
    if (isSpectating) {
      if (typeof showToast === 'function') showToast('Bạn đang ở chế độ khán giả (chỉ xem).');
      return;
    }
    const text = String(rawText || '').trim();
    if (!text || !currentRoomId) return;
    if (typeof initAudio === 'function') initAudio();
    const msgObj = {
      id: 'msg_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
      senderId: currentUserId,
      senderColor: myOnlineColor || 'r',
      text: text.slice(0, 200),
      ts: Date.now()
    };
    chatMessages = [...chatMessages, msgObj].slice(-80);
    renderChatMessages();
    if (localRoomState) localRoomState.chatMessages = chatMessages;
    socket.emit('chat:send', { roomCode: currentRoomId, message: msgObj });
  };

  window.leaveOnlineRoom = function () {
    const leavingRoomCode = currentRoomId;
    const wasSpectating = isSpectating;
    isSpectating = false;
    updateSpectatorBanner(false);

    if (leavingRoomCode) {
      socket.emit('room:leave', leavingRoomCode);
    }
    if (typeof cleanupP2P === 'function') cleanupP2P();
    currentRoomId = null;
    myOnlineColor = null;
    isRoomHost = false;
    isWaitingOpponent = false;
    chatMessages = [];
    document.getElementById('online-active-view').classList.add('hidden');
    document.getElementById('online-lobby-view').classList.remove('hidden');
    document.getElementById('top-online-badge').classList.add('hidden');
    if (typeof initBoardState === 'function') initBoardState();
    socket.emit('lobby:query');
    showToast(wasSpectating ? 'Đã thoát khỏi chế độ xem trực tiếp.' : 'Đã rời khỏi phòng trực tuyến.');
  };

  window.refreshOpenLobby = function () {
    socket.emit('lobby:query');
    showToast('🔄 Đã làm mới danh sách phòng chờ và phòng đang thi đấu!');
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      ensureOnlineStatsUI();
      ensurePlayingRoomsUI();
      renderPlayingRoomsList();
    });
  } else {
    ensureOnlineStatsUI();
    ensurePlayingRoomsUI();
    renderPlayingRoomsList();
  }
})();
