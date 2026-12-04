const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const RoomManager = require('./roomManager');
const GameManager = require('./gameManager');
const ChatManager = require('./chatManager');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: process.env.CORS_ORIGIN || '*',
    methods: ['GET', 'POST']
  }
});

const rooms = new RoomManager(io);
const games = new GameManager(io, rooms);
const chat = new ChatManager(io, rooms, games);
const adminAudit = [];
const PORT = Number(process.env.PORT) || 3000;

app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('/health', (_req, res) =>
  res.json({ ok: true, service: 'coup-multiplayer' })
);
app.get('/game', (_req, res) =>
  res.sendFile(path.join(__dirname, '..', 'public', 'game.html'))
);
app.get('/admin', (_req, res) =>
  res.sendFile(path.join(__dirname, '..', 'public', 'admin.html'))
);

function ack(socket, event, handler) {
  socket.on(event, async (payload = {}, callback) => {
    try {
      const result = await handler(payload);
      if (typeof callback === 'function') callback({ ok: true, ...(result || {}) });
    } catch (error) {
      const message = error?.message || 'Something went wrong.';
      if (typeof callback === 'function') callback({ ok: false, error: message });
      else socket.emit('app:error', message);
    }
  });
}

function requireAdmin(socket) {
  if (!socket.data.adminAuthenticated) {
    throw new Error('Sign in to the admin dashboard first.');
  }
}

function audit(action, details = {}) {
  adminAudit.unshift({
    id: crypto.randomUUID(),
    action,
    details,
    timestamp: new Date().toISOString()
  });
  adminAudit.splice(300);
}

function safePasswordMatch(input, expected) {
  if (!expected) return false;
  const a = Buffer.from(String(input || ''));
  const b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function adminData() {
  return {
    rooms: [...rooms.rooms.values()].map(room => ({
      ...rooms.publicRoom(room),
      game: games.adminState(room)
    })),
    archivedGames: rooms.archivedGames,
    chats: chat.adminHistory(),
    audit: adminAudit.slice()
  };
}

io.on('connection', socket => {
  ack(socket, 'room:create', ({ username }) => {
    const created = rooms.create(socket, username);
    rooms.emitRoom(created.room);
    return {
      room: rooms.publicRoom(created.room),
      reconnectToken: created.player.token
    };
  });

  ack(socket, 'room:join', ({ username, code, reconnectToken }) => {
    const joined = rooms.join(socket, code, username, reconnectToken);
    const room = joined.room;
    rooms.emitRoom(room);
    if (room.game) socket.emit('game:state', games.publicState(room, socket.id));
    return {
      room: rooms.publicRoom(room),
      reconnectToken: joined.player.token
    };
  });

  ack(socket, 'room:leave', () => {
    const room = rooms.getBySocket(socket.id);
    if (!room) return { left: false };

    if (room.game?.status === 'playing') games.forfeit(room, socket.id);
    rooms.leave(socket);
    if (room.game && rooms.rooms.has(room.code)) games.broadcast(room);
    return { left: true };
  });

  ack(socket, 'game:start', () => {
    const room = rooms.getBySocket(socket.id);
    if (!room) throw new Error('Join a room first.');
    if (room.hostId !== socket.id) throw new Error('Only the host can start the game.');
    games.start(room);
    return {};
  });

  ack(socket, 'game:action', payload => {
    games.action(socket, payload);
    return {};
  });

  ack(socket, 'game:respond', payload => {
    games.respond(socket, payload);
    return {};
  });

  ack(socket, 'game:lose', payload => {
    games.lose(socket, payload);
    return {};
  });

  ack(socket, 'game:exchange', payload => {
    games.exchange(socket, payload);
    return {};
  });

  ack(socket, 'game:restart', () => {
    const room = rooms.getBySocket(socket.id);
    if (!room) throw new Error('Join a room first.');
    if (room.hostId !== socket.id) throw new Error('Only the host can restart.');
    if (room.game?.status !== 'finished') {
      throw new Error('The game must finish before restarting.');
    }
    games.restart(room);
    return {};
  });

  ack(socket, 'chat:send', payload => {
    chat.send(socket, payload);
    return {};
  });

  socket.on('chat:history', () => chat.sendHistory(socket));

  // Admin access is authenticated per socket. The password is configured
  // on the server as ADMIN_PASSWORD and is never sent to the browser.
  ack(socket, 'admin:login', ({ password }) => {
    if (!safePasswordMatch(password, process.env.ADMIN_PASSWORD)) {
      throw new Error('Incorrect admin password, or ADMIN_PASSWORD is not configured.');
    }
    socket.data.adminAuthenticated = true;
    audit('Admin signed in');
    return { authenticated: true };
  });

  ack(socket, 'admin:getData', () => {
    requireAdmin(socket);
    return adminData();
  });

  ack(socket, 'admin:logout', () => {
    requireAdmin(socket);
    socket.data.adminAuthenticated = false;
    audit('Admin signed out');
    return { signedOut: true };
  });

  ack(socket, 'admin:command', ({ roomCode, command } = {}) => {
    requireAdmin(socket);
    const room = rooms.rooms.get(String(roomCode || '').trim().toUpperCase());
    if (!room) throw new Error('Choose a current room first.');

    const input = String(command || '').trim();
    const parts = input.split(/\s+/);
    const verb = (parts.shift() || '').toLowerCase();
    const targetName = parts.join(' ').trim();

    if (verb === 'reveal') {
      const player = room.game?.players.find(p =>
        p.name.toLowerCase() === targetName.toLowerCase()
      );
      if (!player) throw new Error('Player not found in that game.');
      audit('Admin viewed hidden cards', {
        roomCode: room.code,
        player: player.name
      });
      return {
        result: `${player.name}: ${player.cards.join(', ') || 'No cards'}`
      };
    }

    if (verb === 'replace') {
      if (!room.game || room.game.status !== 'playing') {
        throw new Error('There is no active game in that room.');
      }
      const player = room.game.players.find(p =>
        p.name.toLowerCase() === targetName.toLowerCase()
      );
      if (!player) throw new Error('Player not found in that game.');
      const replacement = games.replaceRandomCard(room, player.id);
      audit('Admin replaced a card', {
        roomCode: room.code,
        player: player.name
      });
      return {
        result: `Replaced ${player.name}'s card: ${replacement.oldRole} → ${replacement.newRole}.`
      };
    }

    if (verb === 'set') {
      if (!room.game || room.game.status !== 'playing') {
        throw new Error('There is no active game in that room.');
      }
      const role = String(parts.pop() || '');
      const playerName = parts.join(' ').trim();
      const player = room.game.players.find(p =>
        p.name.toLowerCase() === playerName.toLowerCase()
      );
      if (!player) throw new Error('Player not found in that room.');
      const replacement = games.setCardRole(room, player.id, role);
      audit('Admin assigned a card', {
        roomCode: room.code,
        player: player.name,
        role
      });
      return {
        result: `Changed one of ${player.name}'s cards: ${replacement.oldRole} → ${replacement.newRole}.`
      };
    }

    if (verb === 'restart') {
      if (!room.game || room.game.status !== 'finished') {
        throw new Error('Only a finished game can be restarted.');
      }
      games.restart(room);
      audit('Admin restarted a game', { roomCode: room.code });
      return { result: `Started a new game in room ${room.code}.` };
    }

    if (verb === 'end') {
      if (!room.game || room.game.status !== 'playing') {
        throw new Error('There is no active game to end.');
      }
      games.endByAdmin(room);
      audit('Admin ended a game', { roomCode: room.code });
      return { result: `Ended the game in room ${room.code}.` };
    }

    if (verb === 'block') {
      room.cheatsBlocked = !room.cheatsBlocked;
      audit(room.cheatsBlocked ? 'Admin blocked cheats' : 'Admin re-enabled cheats', { roomCode: room.code });
      rooms.emitRoom(room);
      return { result: room.cheatsBlocked ? 'Cheats blocked in this room.' : 'Cheats re-enabled in this room.' };
    }

    if (verb === 'delete') {
      rooms.deleteRoom(room.code);
      audit('Admin deleted a room', { roomCode: room.code });
      return { result: `Deleted room ${room.code}.` };
    }

    throw new Error('Unknown command. Use: reveal NAME, replace NAME, set PLAYER NAME ROLE, restart, end, block or delete.');
  });

  socket.on('disconnect', () => {
    if (socket.data.adminAuthenticated) audit('Admin signed out');
    socket.data.adminAuthenticated = false;
    rooms.disconnect(socket);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Coup server listening on port ${PORT}`);
  if (!process.env.ADMIN_PASSWORD) {
    console.warn('ADMIN_PASSWORD is not set. The admin dashboard login is disabled.');
  }
});
