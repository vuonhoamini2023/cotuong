const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const app = express();
app.get('/health', (req, res) => {
  res.status(200).send('OK');
});
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

const PORT = process.env.PORT || 3000;
const publicDir = path.join(__dirname, 'public');
// Phục vụ toàn bộ file tĩnh trong thư mục public (bao gồm index.html)
app.use(express.static(publicDir));
app.get('/', (req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});
// Quản lý phòng trực tuyến trên server
const rooms = new Map();        // roomCode -> roomState
const socketToRoom = new Map(); // socket.id -> { roomCode, role: 'host' | 'guest' | 'spectator' }

function getSpectatorCount(roomCode) {
  let count = 0;
  for (const info of socketToRoom.values()) {
    if (info.roomCode === roomCode && info.role === 'spectator') {
      count += 1;
    }
  }
  return count;
}

function getLobbySnapshot() {
  const waitingRooms = [];
  const playingRooms = [];
  let playingCount = 0;

  for (const room of rooms.values()) {
    if (room.status === 'waiting') {
      waitingRooms.push({
        roomCode: room.roomCode,
        roomTitle: room.roomTitle,
        hostId: room.hostId,
        hostName: room.hostName,
        hostColor: room.hostColor,
        timeLimit: room.timeLimit,
        status: room.status,
        createdAt: room.createdAt,
        lastSeen: room.updatedAt
      });
    } else if (room.status === 'playing') {
      playingCount += 1;
      playingRooms.push({
        roomCode: room.roomCode,
        roomTitle: room.roomTitle,
        hostId: room.hostId,
        hostName: room.hostName || 'Kỳ thủ 1',
        hostColor: room.hostColor || 'r',
        guestId: room.guestId || null,
        guestName: room.guestName || 'Kỳ thủ 2',
        timeLimit: room.timeLimit,
        status: room.status,
        createdAt: room.createdAt,
        lastSeen: room.updatedAt,
        spectatorCount: getSpectatorCount(room.roomCode),
        moveCount: Array.isArray(room.moveHistory) ? room.moveHistory.length : 0
      });
    }
  }

  waitingRooms.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  playingRooms.sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));

  const onlineCount = io.engine ? io.engine.clientsCount : io.sockets.sockets.size;

  return { waitingRooms, playingRooms, playingCount, onlineCount };
}

function broadcastLobby() {
  io.emit('lobby:update', getLobbySnapshot());
}

io.on('connection', (socket) => {
  broadcastLobby();

  socket.on('lobby:query', () => {
    socket.emit('lobby:update', getLobbySnapshot());
  });

  socket.on('room:create', (roomData, ack) => {
    if (!roomData || !roomData.roomCode) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Thiếu mã phòng' });
      return;
    }

    const code = String(roomData.roomCode).toUpperCase();
    const state = {
      ...roomData,
      roomCode: code,
      status: 'waiting',
      hostSocketId: socket.id,
      guestSocketId: null,
      updatedAt: Date.now()
    };

    rooms.set(code, state);
    socketToRoom.set(socket.id, { roomCode: code, role: 'host' });
    socket.join(code);

    broadcastLobby();
    if (typeof ack === 'function') ack({ ok: true, state });
  });

  socket.on('room:join', ({ roomCode, guestId }, ack) => {
    const code = String(roomCode || '').toUpperCase();
    const room = rooms.get(code);

    if (!room) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Không tìm thấy phòng' });
      return;
    }

    if (room.guestSocketId && room.guestSocketId !== socket.id && room.status === 'playing') {
      if (typeof ack === 'function') ack({ ok: false, error: 'Phòng đã đủ người' });
      return;
    }

    room.guestId = guestId;
    room.guestSocketId = socket.id;
    room.status = 'playing';
    room.updatedAt = Date.now();
    room.chatMessages = [
      ...(room.chatMessages || []),
      {
        id: 'sys_' + Date.now(),
        senderId: 'system',
        senderRole: 'system',
        text: '🎉 Kỳ thủ đối phương đã vào bàn! Chúc hai bạn có một ván cờ hay.',
        ts: Date.now()
      }
    ];

    socketToRoom.set(socket.id, { roomCode: code, role: 'guest' });
    socket.join(code);

    io.to(code).emit('room:state', room);
    broadcastLobby();
    if (typeof ack === 'function') ack({ ok: true, state: room });
  });

  // Cho phép người chơi khác vào xem trực tiếp phòng đang thi đấu (chế độ khán giả)
  socket.on('room:spectate', ({ roomCode }, ack) => {
    const code = String(roomCode || '').toUpperCase();
    const room = rooms.get(code);

    if (!room) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Không tìm thấy phòng đang thi đấu' });
      return;
    }

    if (room.status !== 'playing') {
      if (typeof ack === 'function') ack({ ok: false, error: 'Phòng này chưa bắt đầu thi đấu' });
      return;
    }

    const prevInfo = socketToRoom.get(socket.id);
    if (prevInfo && prevInfo.roomCode !== code) {
      handleLeaveRoom(socket, prevInfo.roomCode);
    }

    socketToRoom.set(socket.id, { roomCode: code, role: 'spectator' });
    socket.join(code);

    broadcastLobby();
    if (typeof ack === 'function') {
      ack({
        ok: true,
        state: room,
        spectatorCount: getSpectatorCount(code)
      });
    }
  });

  socket.on('room:patch', ({ roomCode, patch }) => {
    const code = String(roomCode || '').toUpperCase();
    const room = rooms.get(code);
    const info = socketToRoom.get(socket.id);
    if (!room || !patch) return;
    // Khán giả không được phép ghi đè trạng thái ván cờ
    if (info && info.role === 'spectator') return;

    Object.assign(room, patch, { updatedAt: Date.now() });
    socket.to(code).emit('room:state', room);
    broadcastLobby();
  });

  socket.on('chat:send', ({ roomCode, message }) => {
    const code = String(roomCode || '').toUpperCase();
    const room = rooms.get(code);
    const info = socketToRoom.get(socket.id);
    if (!room || !message) return;
    if (info && info.role === 'spectator') return;

    room.chatMessages = [...(room.chatMessages || []), message].slice(-80);
    room.updatedAt = Date.now();
    socket.to(code).emit('chat:append', message);
  });

  socket.on('room:leave', (roomCode) => {
    handleLeaveRoom(socket, roomCode);
  });

  socket.on('disconnect', () => {
    const info = socketToRoom.get(socket.id);
    if (info) handleLeaveRoom(socket, info.roomCode);
    broadcastLobby();
  });
});

function handleLeaveRoom(socket, roomCode) {
  const code = String(roomCode || '').toUpperCase();
  const room = rooms.get(code);
  const info = socketToRoom.get(socket.id);
  socket.leave(code);
  socketToRoom.delete(socket.id);

  if (!room) return;

  // Nếu chỉ là khán giả rời đi thì không làm ảnh hưởng ván đấu
  if (info && info.role === 'spectator') {
    broadcastLobby();
    return;
  }

  if (room.hostSocketId === socket.id) {
    rooms.delete(code);
    io.to(code).emit('room:closed');
  } else if (room.guestSocketId === socket.id) {
    room.guestId = null;
    room.guestSocketId = null;
    room.status = 'waiting';
    room.updatedAt = Date.now();
    io.to(code).emit('room:state', room);
  }

  broadcastLobby();
}

server.listen(PORT, () => {
  console.log(`Server Cờ Tướng Online đang chạy tại http://localhost:${PORT}`);
});
