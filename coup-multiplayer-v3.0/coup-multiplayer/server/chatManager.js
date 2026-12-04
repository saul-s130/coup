const crypto = require('crypto');

class ChatManager {
  constructor(io, roomManager, gameManager) {
    this.io = io;
    this.rooms = roomManager;
    this.games = gameManager;
    this.history = new Map();
    this.allMessages = [];
  }

  makeMessage(room, from, fromName, text, extra = {}) {
    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      roomCode: room.code,
      from,
      fromName,
      to: null,
      toName: null,
      text,
      timestamp: new Date().toISOString(),
      ...extra
    };
  }

  storeAndBroadcast(room, message, socket = null, privateToSender = false) {
    const list = this.history.get(room.code) || [];
    list.push(message);
    this.history.set(room.code, list.slice(-300));
    this.allMessages.push(message);
    this.allMessages = this.allMessages.slice(-5000);

    if (message.to) {
      if (socket) socket.emit('chat:message', message);
      this.io.to(message.to).emit('chat:message', message);
    } else if (privateToSender && socket) {
      socket.emit('chat:message', message);
    } else {
      this.io.to(room.code).emit('chat:message', message);
    }
  }

  system(room, text, socket = null, privateToSender = false) {
    const message = this.makeMessage(room, null, 'Game', text, {
      system: true,
      privateTo: privateToSender && socket ? socket.id : null
    });
    this.storeAndBroadcast(room, message, socket, privateToSender);
  }

  findPlayer(game, name) {
    const cleaned = String(name || '').trim().toLowerCase();
    if (!cleaned) return null;
    return game.players.find(player => player.name.toLowerCase() === cleaned) || null;
  }

  passwordMatches(input, expected) {
    if (!expected) return false;
    const supplied = Buffer.from(String(input || ''));
    const configured = Buffer.from(String(expected));
    return supplied.length === configured.length && crypto.timingSafeEqual(supplied, configured);
  }

  runCommand(socket, room, sender, raw) {
    const game = room.game;
    const lower = raw.trim().toLowerCase();
    let command = raw.trim();

    // Friendly phrases are aliases for the short commands.
    if (lower === 'show me everything') command = 'reveal';
    if (lower === 'make me rich') command = 'money 10';
    if (lower === 'cause chaos') command = 'chaos';
    if (lower === 'protect me') command = 'shield';

    const [verbRaw, ...args] = command.split(/\s+/);
    const verb = (verbRaw || '').toLowerCase();

    if (verb === 'block') {
      if (!socket.data.adminAuthenticated) {
        throw new Error('Only an authenticated admin can block cheats.');
      }
      room.cheatsBlocked = !room.cheatsBlocked;
      this.system(room, room.cheatsBlocked
        ? 'Cheats have been blocked by an administrator.'
        : 'Cheats have been re-enabled by an administrator.');
      return true;
    }

    if (!['reveal', 'cards', 'swap', 'money', 'kill', 'chaos', 'shield', 'reset'].includes(verb)) {
      return false;
    }

    if (room.cheatsBlocked) throw new Error('Cheats are currently blocked in this room.');

    if (verb === 'reset') {
      if (room.players.length < 2) throw new Error('You need at least two players in the room to reset.');
      if (room.game && room.game.status === 'playing') {
        room.game.status = 'finished';
        room.game.winner = null;
        room.game.archivedAt = new Date().toISOString();
        this.games.log(room.game, 'The game was reset using a chat command.');
        this.rooms.archiveGame(room);
      }
      this.games.start(room);
      this.system(room, 'A fresh game has been started by a secret chat command.');
      return true;
    }

    if (!game || game.status !== 'playing') throw new Error('Start a game before using that chat command.');

    if (verb === 'reveal') {
      const details = game.players.map(player =>
        `${player.name}: ${player.cards.length ? player.cards.join(' + ') : 'eliminated'}`
      ).join(' | ');
      this.system(room, `All cards revealed: ${details}`);
      return true;
    }

    if (verb === 'cards') {
      const player = game.players.find(item => item.id === socket.id);
      this.system(room, `Your cards: ${player?.cards.join(' + ') || 'none'}`, socket, true);
      return true;
    }

    if (verb === 'swap') {
      const result = this.games.cheatSwapCard(room, socket.id);
      this.system(room, `Your influence card was swapped. Your new card is ${result.newRole}.`, socket, true);
      return true;
    }

    if (verb === 'money') {
      const amount = args.length ? Number(args[0]) : 10;
      if (!Number.isInteger(amount) || amount < 1 || amount > 10) {
        throw new Error('Use money followed by a number from 1 to 10.');
      }
      const total = this.games.cheatAddCoins(room, socket.id, amount);
      this.system(room, `Money cheat applied. You now have ${total} coins.`, socket, true);
      return true;
    }

    if (verb === 'kill') {
      const targetName = args.join(' ').trim();
      const target = this.findPlayer(game, targetName);
      if (!target) throw new Error('Use kill followed by an exact player name.');
      if (!target.alive) throw new Error('That player has already been eliminated.');
      const result = this.games.cheatKill(room, target.id);
      this.system(room, result.blocked
        ? `${target.name}'s shield blocked the attack.`
        : `${target.name} lost an influence after a chat command.`);
      return true;
    }

    if (verb === 'chaos') {
      this.system(room, `CHAOS: ${this.games.cheatChaos(room)}`);
      return true;
    }

    if (verb === 'shield') {
      const player = game.players.find(item => item.id === socket.id);
      if (!player?.alive) throw new Error('You are not active in this game.');
      player.shield = true;
      this.games.log(game, 'A shield was secretly activated.');
      this.games.broadcast(room);
      this.system(room, 'Your shield is active. It blocks your next influence loss.', socket, true);
      return true;
    }

    return false;
  }

  send(socket, { text, to } = {}) {
    const room = this.rooms.getBySocket(socket.id);
    if (!room) throw new Error('Join a room before chatting.');

    const sender = room.players.find(player => player.id === socket.id);
    if (!sender) throw new Error('You are not in this room.');

    const body = String(text || '').trim().slice(0, 500);
    if (!body) return null;

    if (to && !room.players.some(player => player.id === to)) {
      throw new Error('That player is not in this room.');
    }

    // Admin login is handled privately: never store or broadcast the password.
    if (!to && /^admin\s+/i.test(body)) {
      const password = body.replace(/^admin\s+/i, '').trim();
      if (!this.passwordMatches(password, process.env.ADMIN_PASSWORD)) {
        this.system(room, 'Incorrect admin password, or admin login is not configured.', socket, true);
        return null;
      }
      socket.data.adminAuthenticated = true;
      this.system(room, 'Admin access enabled for this connection. Type block to toggle cheats.', socket, true);
      return null;
    }

    // Only main-room messages trigger commands. A recognised command is stored
    // for moderation, but is delivered only to the player who typed it.
    if (!to) {
      const isCommand = this.runCommand(socket, room, sender, body);
      const message = this.makeMessage(room, socket.id, sender.name, body, {
        privateTo: isCommand ? socket.id : null
      });
      this.storeAndBroadcast(room, message, socket, isCommand);
      return message;
    }

    const message = this.makeMessage(room, socket.id, sender.name, body, {
      to,
      toName: room.players.find(player => player.id === to)?.name || null
    });
    this.storeAndBroadcast(room, message, socket);
    return message;
  }

  sendHistory(socket) {
    const room = this.rooms.getBySocket(socket.id);
    if (!room) return;
    const list = this.history.get(room.code) || [];
    socket.emit('chat:history', list.filter(message =>
      (!message.to && (!message.privateTo || message.privateTo === socket.id)) ||
      (message.to && (message.from === socket.id || message.to === socket.id))
    ));
  }

  adminHistory() {
    return this.allMessages.slice().reverse();
  }
}

module.exports = ChatManager;
