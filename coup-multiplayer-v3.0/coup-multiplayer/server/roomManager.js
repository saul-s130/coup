const crypto = require('crypto');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

class RoomManager {
  constructor(io) {
    this.io = io;
    this.rooms = new Map();
    this.socketRooms = new Map();
    this.archivedGames = [];
  }

  makeCode() {
    let code;
    do {
      code = Array.from({ length: 6 }, () =>
        CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]
      ).join('');
    } while (this.rooms.has(code));
    return code;
  }

  create(socket, username) {
    const code = this.makeCode();
    const room = {
      code,
      hostId: socket.id,
      players: [],
      game: null,
      cheatsBlocked: false,
      createdAt: new Date().toISOString()
    };
    this.rooms.set(code, room);
    const player = this.addPlayer(room, socket, username);
    return { room, player };
  }

  join(socket, code, username, reconnectToken) {
    const room = this.rooms.get(String(code || '').trim().toUpperCase());
    if (!room) throw new Error('Room not found. Check the code and try again.');

    const existing = room.players.find(player =>
      player.token && reconnectToken && player.token === reconnectToken
    );

    if (existing) {
      const previousId = existing.id;
      existing.id = socket.id;
      existing.connected = true;

      if (room.hostId === previousId) room.hostId = socket.id;

      const seat = room.game?.players.find(player => player.id === previousId);
      if (seat) {
        seat.id = socket.id;
        seat.connected = true;
      }

      socket.join(room.code);
      this.socketRooms.set(socket.id, room.code);
      this.emitRoom(room);
      return { room, player: existing };
    }

    const name = this.cleanName(username);
    if (room.game?.status === 'playing') {
      throw new Error('This game has already started. Only an existing player can reconnect.');
    }
    if (room.players.length >= 6) throw new Error('This room is full (maximum 6 players).');
    if (room.players.some(player => player.name.toLowerCase() === name.toLowerCase())) {
      throw new Error('That username is already being used in this room.');
    }

    const player = this.addPlayer(room, socket, name);
    this.emitRoom(room);
    return { room, player };
  }

  cleanName(username) {
    const name = String(username || '').trim().replace(/\s+/g, ' ').slice(0, 18);
    if (name.length < 2) throw new Error('Username must be at least 2 characters.');
    return name;
  }

  addPlayer(room, socket, username) {
    const name = this.cleanName(username);
    if (room.players.some(player => player.name.toLowerCase() === name.toLowerCase())) {
      throw new Error('That username is already being used in this room.');
    }

    const player = {
      id: socket.id,
      name,
      connected: true,
      token: crypto.randomBytes(24).toString('hex')
    };

    room.players.push(player);
    socket.join(room.code);
    this.socketRooms.set(socket.id, room.code);
    return player;
  }

  getBySocket(socketId) {
    const code = this.socketRooms.get(socketId);
    return code ? this.rooms.get(code) : null;
  }

  disconnect(socket) {
    const room = this.getBySocket(socket.id);
    if (!room) return null;

    const player = room.players.find(item => item.id === socket.id);
    if (player) player.connected = false;

    const seat = room.game?.players.find(item => item.id === socket.id);
    if (seat) seat.connected = false;

    this.socketRooms.delete(socket.id);
    this.emitRoom(room);
    return room;
  }

  leave(socket) {
    const room = this.getBySocket(socket.id);
    if (!room) return null;

    this.socketRooms.delete(socket.id);
    room.players = room.players.filter(player => player.id !== socket.id);
    socket.leave(room.code);

    if (!room.players.length) {
      this.io.to(room.code).emit('room:closed', { code: room.code });
      this.rooms.delete(room.code);
      return room;
    }

    if (room.hostId === socket.id) {
      room.hostId = room.players.find(player => player.connected)?.id || room.players[0].id;
    }

    this.emitRoom(room);
    return room;
  }

  archiveGame(room) {
    if (!room?.game || room.game._archived) return;
    const game = room.game;
    const snapshot = {
      id: game.id,
      roomCode: room.code,
      startedAt: game.startedAt,
      endedAt: game.archivedAt || new Date().toISOString(),
      status: game.status,
      winner: game.winner,
      players: game.players.map(player => ({
        id: player.id,
        name: player.name,
        coins: player.coins,
        alive: player.alive,
        cards: player.cards.slice(),
        lost: player.lost.slice()
      })),
      log: game.log.slice()
    };
    this.archivedGames.unshift(snapshot);
    this.archivedGames = this.archivedGames.slice(0, 300);
    game._archived = true;
  }

  deleteRoom(code) {
    const room = this.rooms.get(String(code || '').toUpperCase());
    if (!room) throw new Error('Room not found.');

    if (room.game && !room.game._archived) {
      if (room.game.status === 'playing') {
        room.game.status = 'finished';
        room.game.winner = null;
        room.game.archivedAt = new Date().toISOString();
        room.game.log.push('Room deleted by an administrator.');
      }
      this.archiveGame(room);
    }

    this.io.to(room.code).emit('room:closed', { code: room.code });
    for (const player of room.players) this.socketRooms.delete(player.id);
    this.io.in(room.code).socketsLeave(room.code);
    this.rooms.delete(room.code);
    return room;
  }

  publicRoom(room) {
    return {
      code: room.code,
      hostId: room.hostId,
      createdAt: room.createdAt,
      players: room.players.map(player => ({
        id: player.id,
        name: player.name,
        connected: player.connected !== false
      })),
      status: room.game?.status || 'lobby'
    };
  }

  emitRoom(room) {
    if (room) this.io.to(room.code).emit('room:update', this.publicRoom(room));
  }
}

module.exports = RoomManager;