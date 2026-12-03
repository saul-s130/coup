const crypto = require('crypto');

const ROLES = ['Duke', 'Assassin', 'Captain', 'Ambassador', 'Contessa'];
const CLAIMS = { tax: 'Duke', steal: 'Captain', exchange: 'Ambassador', assassinate: 'Assassin' };
const ACTIONS = ['income', 'foreignAid', 'tax', 'steal', 'exchange', 'assassinate', 'coup'];

class GameManager {
  constructor(io, roomManager) {
    this.io = io;
    this.rooms = roomManager;
  }

  start(room) {
    if (!room || room.players.length < 2 || room.players.length > 6) {
      throw new Error('A game needs 2–6 players.');
    }

    const deck = this.shuffle(ROLES.flatMap(role => [role, role, role]));
    const players = room.players.map(player => ({
      id: player.id,
      name: player.name,
      coins: 2,
      cards: [deck.pop(), deck.pop()],
      lost: [],
      alive: true,
      connected: player.connected !== false,
      shield: false
    }));

    room.game = {
      id: crypto.randomUUID(),
      status: 'playing',
      startedAt: new Date().toISOString(),
      players,
      deck,
      turn: 0,
      phase: 'action',
      pending: null,
      exchange: null,
      log: [`${players[0].name} starts the game.`],
      winner: null,
      archivedAt: null
    };

    this.broadcast(room);
    return room.game;
  }

  game(room) {
    if (!room?.game || room.game.status !== 'playing') {
      throw new Error('There is no active game.');
    }
    return room.game;
  }

  player(game, id) {
    const player = game.players.find(item => item.id === id);
    if (!player || !player.alive) throw new Error('You are not an active player.');
    return player;
  }

  current(game, id) {
    const player = game.players[game.turn];
    if (!player || player.id !== id) throw new Error('It is not your turn.');
    return player;
  }

  alive(game) {
    return game.players.filter(player => player.alive);
  }

  log(game, message) {
    game.log.push(message);
    game.log = game.log.slice(-150);
  }

  publicState(room, viewerId) {
    const game = room?.game;
    if (!game) return null;

    const pending = game.pending;
    const publicPending = pending ? {
      type: pending.type,
      playerId: pending.playerId || null,
      actorId: pending.actorId || null,
      actorName: game.players.find(p => p.id === pending.actorId)?.name || null,
      action: pending.action || null,
      targetId: pending.targetId || null,
      targetName: game.players.find(p => p.id === pending.targetId)?.name || null,
      blockerId: pending.blockerId || null,
      blockerName: game.players.find(p => p.id === pending.blockerId)?.name || null,
      claim: pending.claim || null,
      blockRoles: pending.blockRoles || [],
      eligible: pending.eligible || [],
      passed: pending.passed || [],
      message: pending.message || null
    } : null;

    return {
      id: game.id,
      status: game.status,
      players: game.players.map(player => ({
        id: player.id,
        name: player.name,
        coins: player.coins,
        alive: player.alive,
        lost: player.lost.slice(),
        connected: player.connected !== false,
        cardCount: player.cards.length,
        shield: !!player.shield,
        cards: player.id === viewerId ? player.cards.slice() : undefined
      })),
      turnId: game.players[game.turn]?.id || null,
      phase: game.phase,
      pending: publicPending,
      exchange: game.exchange?.playerId === viewerId
        ? { cards: game.exchange.cards.slice() }
        : null,
      winner: game.winner,
      log: game.log.slice(),
      deckCount: game.deck.length,
      myId: viewerId,
      canAct: game.status === 'playing' &&
        game.players[game.turn]?.id === viewerId &&
        game.phase === 'action',
      canRespond: !!pending &&
        (pending.eligible || []).includes(viewerId) &&
        !(pending.passed || []).includes(viewerId)
    };
  }

  adminState(room) {
    if (!room?.game) return null;
    const game = room.game;
    return {
      id: game.id,
      status: game.status,
      startedAt: game.startedAt,
      endedAt: game.archivedAt,
      winner: game.winner,
      phase: game.phase,
      turnId: game.players[game.turn]?.id || null,
      deckCount: game.deck.length,
      players: game.players.map(player => ({
        id: player.id,
        name: player.name,
        coins: player.coins,
        alive: player.alive,
        connected: player.connected !== false,
        shield: !!player.shield,
        cards: player.cards.slice(),
        lost: player.lost.slice()
      })),
      log: game.log.slice()
    };
  }

  broadcast(room) {
    for (const player of room.players) {
      this.io.to(player.id).emit('game:state', this.publicState(room, player.id));
    }
    this.rooms.emitRoom(room);
  }

  action(socket, { action, targetId } = {}) {
    const room = this.rooms.getBySocket(socket.id);
    const game = this.game(room);
    const actor = this.current(game, socket.id);

    if (!ACTIONS.includes(action)) throw new Error('Unknown action.');
    if (actor.coins >= 10 && action !== 'coup') {
      throw new Error('With 10 or more coins you must launch a coup.');
    }
    if (action === 'coup' && actor.coins < 7) throw new Error('A coup costs 7 coins.');
    if (action === 'assassinate' && actor.coins < 3) {
      throw new Error('Assassination costs 3 coins.');
    }

    const needsTarget = ['steal', 'assassinate', 'coup'].includes(action);
    const target = needsTarget ? this.player(game, targetId) : null;
    if (target && target.id === actor.id) throw new Error('You cannot target yourself.');

    if (action === 'income') {
      actor.coins += 1;
      this.log(game, `${actor.name} takes Income (+1).`);
      return this.finishAction(room);
    }

    if (action === 'coup') {
      actor.coins -= 7;
      this.log(game, `${actor.name} launches a Coup against ${target.name}.`);
      return this.forceLose(room, target.id, () => this.finishAction(room));
    }

    if (action === 'assassinate') actor.coins -= 3;

    const claim = CLAIMS[action] || null;
    if (claim) {
      game.pending = {
        type: 'actionChallenge',
        actorId: actor.id,
        action,
        targetId: target?.id || null,
        claim,
        eligible: this.alive(game).filter(p => p.id !== actor.id).map(p => p.id),
        passed: []
      };
      game.phase = 'response';
      this.log(game, `${actor.name} declares ${this.actionName(action)}${target ? ` against ${target.name}` : ''}, claiming ${claim}.`);
      this.advanceIfPassed(room);
      this.broadcast(room);
      return;
    }

    if (action === 'foreignAid') {
      this.log(game, `${actor.name} requests Foreign Aid.`);
      return this.openBlockOffer(room, {
        actorId: actor.id,
        action,
        targetId: null,
        claim: null
      });
    }
  }

  actionName(action) {
    return ({
      foreignAid: 'Foreign Aid',
      tax: 'Tax',
      steal: 'Steal',
      exchange: 'Exchange',
      assassinate: 'Assassinate'
    })[action] || action;
  }

  respond(socket, { choice, role } = {}) {
    const room = this.rooms.getBySocket(socket.id);
    const game = this.game(room);
    const responder = this.player(game, socket.id);
    const pending = game.pending;

    if (!pending || game.phase !== 'response' ||
        !pending.eligible.includes(responder.id) ||
        pending.passed.includes(responder.id)) {
      throw new Error('You cannot respond right now.');
    }

    if (choice === 'pass') {
      pending.passed.push(responder.id);
      this.log(game, `${responder.name} passes.`);
      this.advanceIfPassed(room);
      this.broadcast(room);
      return;
    }

    if (choice === 'challenge') {
      if (!['actionChallenge', 'blockClaim'].includes(pending.type) || !pending.claim) {
        throw new Error('There is no claim to challenge.');
      }

      const claimantId = pending.type === 'blockClaim'
        ? pending.blockerId
        : pending.actorId;
      if (!claimantId || claimantId === responder.id) {
        throw new Error('You cannot challenge this claim.');
      }

      const claimant = this.player(game, claimantId);
      const claimedRole = pending.claim;
      const hasRole = claimant.cards.includes(claimedRole);

      this.log(game, `${responder.name} challenges ${claimant.name}'s ${claimedRole} claim.`);
      game.pending = null;

      if (hasRole) {
        const index = claimant.cards.indexOf(claimedRole);
        claimant.cards.splice(index, 1);
        game.deck.push(claimedRole);
        this.shuffle(game.deck);
        claimant.cards.push(game.deck.pop());

        this.log(game, `${claimant.name} proves the claim. ${responder.name} loses an influence.`);
        const resume = pending.type === 'blockClaim'
          ? () => this.log(game, 'The block stands.')
          : () => this.afterActionChallenges(room, pending);

        return this.forceLose(room, responder.id, () => {
          if (pending.type === 'blockClaim') this.finishAction(room);
          else resume();
        });
      }

      this.log(game, `${claimant.name} cannot prove the claim and loses an influence.`);
      return this.forceLose(room, claimant.id, () => {
        if (pending.type === 'blockClaim') {
          this.log(game, 'The block fails. The original action continues.');
          this.resolveAction(room, pending.originalAction);
        } else {
          this.finishAction(room);
        }
      });
    }

    if (choice === 'block') {
      if (pending.type !== 'blockOffer') throw new Error('A block is not available now.');
      const selectedRole = String(role || '');
      if (!pending.blockRoles.includes(selectedRole) ||
          !this.validBlockRole(pending.action, responder.id, pending.targetId, selectedRole)) {
        throw new Error('That role cannot block this action.');
      }

      const originalAction = {
        actorId: pending.actorId,
        action: pending.action,
        targetId: pending.targetId
      };

      game.pending = {
        type: 'blockClaim',
        actorId: pending.actorId,
        action: pending.action,
        targetId: pending.targetId,
        blockerId: responder.id,
        claim: selectedRole,
        originalAction,
        eligible: this.alive(game).filter(p => p.id !== responder.id).map(p => p.id),
        passed: []
      };

      this.log(game, `${responder.name} claims ${selectedRole} to block ${this.actionName(pending.action)}.`);
      this.advanceIfPassed(room);
      this.broadcast(room);
      return;
    }

    throw new Error('Unknown response.');
  }

  validBlockRole(action, playerId, targetId, role) {
    if (action === 'foreignAid') return role === 'Duke';
    if (action === 'steal') return playerId === targetId &&
      ['Captain', 'Ambassador'].includes(role);
    if (action === 'assassinate') return playerId === targetId && role === 'Contessa';
    return false;
  }

  advanceIfPassed(room) {
    const game = room.game;
    const pending = game.pending;
    if (!pending || pending.passed.length < pending.eligible.length) return;

    game.pending = null;

    if (pending.type === 'actionChallenge') {
      this.afterActionChallenges(room, pending);
    } else if (pending.type === 'blockOffer') {
      this.resolveAction(room, pending);
    } else if (pending.type === 'blockClaim') {
      this.log(game, 'The block stands. The action is stopped.');
      this.finishAction(room);
    }
  }

  afterActionChallenges(room, action) {
    if (['foreignAid', 'steal', 'assassinate'].includes(action.action)) {
      return this.openBlockOffer(room, action);
    }
    this.resolveAction(room, action);
  }

  openBlockOffer(room, action) {
    const game = room.game;
    let eligible = [];
    let blockRoles = [];

    if (action.action === 'foreignAid') {
      eligible = this.alive(game).filter(p => p.id !== action.actorId).map(p => p.id);
      blockRoles = ['Duke'];
    } else if (action.action === 'steal') {
      eligible = this.alive(game).filter(p => p.id === action.targetId).map(p => p.id);
      blockRoles = ['Captain', 'Ambassador'];
    } else if (action.action === 'assassinate') {
      eligible = this.alive(game).filter(p => p.id === action.targetId).map(p => p.id);
      blockRoles = ['Contessa'];
    }

    if (!eligible.length) return this.resolveAction(room, action);

    game.phase = 'response';
    game.pending = {
      type: 'blockOffer',
      actorId: action.actorId,
      action: action.action,
      targetId: action.targetId || null,
      claim: null,
      blockRoles,
      eligible,
      passed: []
    };
    this.broadcast(room);
  }

  resolveAction(room, action) {
    const game = room.game;
    const actor = game.players.find(p => p.id === action.actorId);
    const target = game.players.find(p => p.id === action.targetId);

    if (!actor?.alive) return this.finishAction(room);

    if (action.action === 'foreignAid') {
      actor.coins += 2;
      this.log(game, `${actor.name} takes 2 coins from Foreign Aid.`);
      return this.finishAction(room);
    }

    if (action.action === 'tax') {
      actor.coins += 3;
      this.log(game, `${actor.name} collects 3 coins with Tax.`);
      return this.finishAction(room);
    }

    if (action.action === 'steal') {
      if (target?.alive) {
        const amount = Math.min(2, target.coins);
        target.coins -= amount;
        actor.coins += amount;
        this.log(game, `${actor.name} steals ${amount} coin(s) from ${target.name}.`);
      }
      return this.finishAction(room);
    }

    if (action.action === 'assassinate') {
      if (!target?.alive) return this.finishAction(room);
      this.log(game, `${actor.name}'s assassination succeeds against ${target.name}.`);
      return this.forceLose(room, target.id, () => this.finishAction(room));
    }

    if (action.action === 'exchange') {
      const drawn = [];
      for (let i = 0; i < Math.min(2, game.deck.length); i++) drawn.push(game.deck.pop());
      game.exchange = {
        playerId: actor.id,
        cards: [...actor.cards, ...drawn]
      };
      game.phase = 'exchange';
      this.broadcast(room);
      return;
    }

    this.finishAction(room);
  }

  forceLose(room, playerId, callback) {
    const game = room.game;
    const player = game.players.find(p => p.id === playerId);
    if (!player?.alive) return callback?.();

    if (player.shield) {
      player.shield = false;
      this.log(game, `${player.name}'s shield blocks the influence loss.`);
      if (typeof callback === 'function') callback();
      else this.broadcast(room);
      return;
    }

    if (player.cards.length <= 1) {
      if (player.cards.length === 1) {
        const lost = player.cards.pop();
        player.lost.push(lost);
        this.log(game, `${player.name} reveals ${lost} and loses their final influence.`);
      }
      player.alive = false;
      this.log(game, `${player.name} is eliminated.`);
      this.checkWinner(room);
      if (game.status !== 'playing') return this.broadcast(room);
      return callback?.();
    }

    game.phase = 'loseInfluence';
    game.pending = { type: 'lose', playerId };
    game._afterLose = callback;
    this.broadcast(room);
  }

  lose(socket, { cardIndex } = {}) {
    const room = this.rooms.getBySocket(socket.id);
    const game = this.game(room);
    const pending = game.pending;

    if (game.phase !== 'loseInfluence' || pending?.playerId !== socket.id) {
      throw new Error('You do not need to lose an influence now.');
    }

    const player = this.player(game, socket.id);
    const index = Number(cardIndex);
    if (!Number.isInteger(index) || index < 0 || index >= player.cards.length) {
      throw new Error('Choose a valid influence.');
    }

    const lost = player.cards.splice(index, 1)[0];
    player.lost.push(lost);
    this.log(game, `${player.name} reveals ${lost} and loses an influence.`);

    if (player.cards.length === 0) {
      player.alive = false;
      this.log(game, `${player.name} is eliminated.`);
    }

    game.pending = null;
    const callback = game._afterLose;
    game._afterLose = null;
    this.checkWinner(room);

    if (game.status !== 'playing') return this.broadcast(room);
    if (typeof callback === 'function') callback();
    else this.broadcast(room);
  }

  exchange(socket, { keep } = {}) {
    const room = this.rooms.getBySocket(socket.id);
    const game = this.game(room);

    if (game.phase !== 'exchange' || game.exchange?.playerId !== socket.id) {
      throw new Error('You cannot exchange cards now.');
    }

    const cards = game.exchange.cards;
    const indices = [...new Set((Array.isArray(keep) ? keep : []).map(Number))];

    if (indices.length !== 2 ||
        indices.some(index => !Number.isInteger(index) || index < 0 || index >= cards.length)) {
      throw new Error('Choose exactly two cards to keep.');
    }

    const player = this.player(game, socket.id);
    const chosen = indices.map(index => cards[index]);
    const returned = cards.filter((_, index) => !indices.includes(index));

    game.deck.push(...returned);
    this.shuffle(game.deck);
    player.cards = chosen;
    game.exchange = null;
    this.log(game, `${player.name} completes an exchange.`);
    this.finishAction(room);
  }

  finishAction(room) {
    const game = room.game;
    game.pending = null;
    game.exchange = null;
    this.checkWinner(room);
    if (game.status === 'playing') this.nextTurn(room);
    else this.broadcast(room);
  }

  nextTurn(room) {
    const game = room.game;
    if (game.status !== 'playing') return this.broadcast(room);

    const count = game.players.length;
    for (let offset = 1; offset <= count; offset++) {
      const index = (game.turn + offset) % count;
      if (game.players[index].alive) {
        game.turn = index;
        break;
      }
    }

    game.phase = 'action';
    game.pending = null;
    game.exchange = null;
    this.broadcast(room);
  }

  checkWinner(room) {
    const game = room.game;
    const alive = this.alive(game);

    if (alive.length <= 1 && game.status === 'playing') {
      game.status = 'finished';
      game.winner = alive[0]?.id || null;
      game.archivedAt = new Date().toISOString();
      this.log(game, alive[0] ? `${alive[0].name} wins the game!` : 'The game has ended.');
      this.rooms.archiveGame(room);
    }
  }

  shuffle(deck) {
    for (let index = deck.length - 1; index > 0; index--) {
      const swap = crypto.randomInt(index + 1);
      [deck[index], deck[swap]] = [deck[swap], deck[index]];
    }
    return deck;
  }

  restart(room) {
    return this.start(room);
  }

  forfeit(room, playerId) {
    const game = room?.game;
    if (!game || game.status !== 'playing') return;

    const player = game.players.find(p => p.id === playerId);
    if (!player || !player.alive) return;

    const wasTurn = game.players[game.turn]?.id === playerId;
    player.lost.push(...player.cards);
    player.cards = [];
    player.alive = false;
    player.connected = false;
    this.log(game, `${player.name} leaves the game and forfeits their influence.`);

    // Leaving cancels any unresolved action so the game cannot remain stuck
    // waiting for a player who has left the room.
    game.pending = null;
    game.exchange = null;
    game._afterLose = null;
    game.phase = 'action';

    this.checkWinner(room);
    if (game.status !== 'playing') return this.broadcast(room);

    if (wasTurn) this.nextTurn(room);
    else this.broadcast(room);
  }

  replaceRandomCard(room, playerId, cardIndex = null) {
    const game = this.game(room);
    const player = this.player(game, playerId);
    if (!player.cards.length) throw new Error('That player has no cards to replace.');

    const index = cardIndex === null
      ? crypto.randomInt(player.cards.length)
      : Number(cardIndex);

    if (!Number.isInteger(index) || index < 0 || index >= player.cards.length) {
      throw new Error('Choose a valid card index.');
    }

    const oldRole = player.cards[index];
    game.deck.push(oldRole);
    this.shuffle(game.deck);
    let drawIndex = game.deck.findIndex(role => role !== oldRole);
    if (drawIndex < 0) drawIndex = game.deck.length - 1;
    const [newRole] = game.deck.splice(drawIndex, 1);
    player.cards[index] = newRole;
    this.log(game, `An administrator replaced one of ${player.name}'s cards.`);
    this.broadcast(room);
    return { playerName: player.name, oldRole, newRole, cardIndex: index };
  }

  setCardRole(room, playerId, role) {
    const game = this.game(room);
    const player = this.player(game, playerId);
    if (!ROLES.includes(role)) throw new Error('Choose a valid Coup role.');
    if (!player.cards.length) throw new Error('That player has no cards to change.');

    const index = crypto.randomInt(player.cards.length);
    const oldRole = player.cards[index];
    game.deck.push(oldRole);

    // Use a matching card from the deck when one is available, preserving
    // the normal three-copy role distribution whenever possible.
    const deckIndex = game.deck.indexOf(role);
    if (deckIndex >= 0) game.deck.splice(deckIndex, 1);

    player.cards[index] = role;
    this.log(game, `An administrator changed one of ${player.name}'s cards.`);
    this.broadcast(room);
    return { playerName: player.name, oldRole, newRole: role, cardIndex: index };
  }

  cheatAddCoins(room, playerId, amount) {
    const game = this.game(room);
    const player = this.player(game, playerId);
    const before = player.coins;
    player.coins = Math.max(0, Math.min(20, player.coins + amount));
    this.log(game, `A player's coin total was secretly changed (${before} → ${player.coins}).`);
    this.broadcast(room);
    return player.coins;
  }

  cheatSwapCard(room, playerId) {
    return this.replaceRandomCard(room, playerId);
  }

  cheatKill(room, playerId) {
    const game = this.game(room);
    const player = this.player(game, playerId);
    if (player.shield) {
      player.shield = false;
      this.log(game, `${player.name}'s shield blocks a chat-command attack.`);
      this.broadcast(room);
      return { blocked: true };
    }
    if (!player.cards.length) throw new Error('That player has no influence left.');
    const index = crypto.randomInt(player.cards.length);
    const [lost] = player.cards.splice(index, 1);
    player.lost.push(lost);
    this.log(game, `${player.name} loses an influence after a chat command.`);
    if (!player.cards.length) {
      player.alive = false;
      this.log(game, `${player.name} is eliminated.`);
    }
    game.pending = null;
    game.exchange = null;
    game._afterLose = null;
    if (game.phase !== 'action') game.phase = 'action';
    this.checkWinner(room);
    this.broadcast(room);
    return { blocked: false, lost };
  }

  cheatChaos(room) {
    const game = this.game(room);
    const players = this.alive(game);
    if (!players.length) throw new Error('There are no active players.');
    const event = crypto.randomInt(4);
    if (event === 0) {
      players.forEach(player => { player.coins = Math.min(20, player.coins + 1); });
      this.log(game, 'CHAOS: Everyone gains 1 coin.');
      this.broadcast(room);
      return 'Everyone gains 1 coin.';
    }
    if (event === 1) {
      const player = players[crypto.randomInt(players.length)];
      player.coins = Math.max(0, player.coins - Math.min(2, player.coins));
      this.log(game, `CHAOS: ${player.name} loses up to 2 coins.`);
      this.broadcast(room);
      return `${player.name} loses up to 2 coins.`;
    }
    if (event === 2) {
      const player = players[crypto.randomInt(players.length)];
      player.shield = true;
      this.log(game, `CHAOS: ${player.name} receives a shield.`);
      this.broadcast(room);
      return `${player.name} receives a shield.`;
    }
    const player = players[crypto.randomInt(players.length)];
    const result = this.replaceRandomCard(room, player.id);
    this.log(game, `CHAOS: ${player.name} gets a new influence card.`);
    this.broadcast(room);
    return `${player.name} gets a new influence card.`;
  }

  endByAdmin(room) {
    const game = this.game(room);
    game.status = 'finished';
    game.winner = null;
    game.pending = null;
    game.exchange = null;
    game.phase = 'finished';
    game.archivedAt = new Date().toISOString();
    this.log(game, 'An administrator ended this game.');
    this.rooms.archiveGame(room);
    this.broadcast(room);
  }
}

module.exports = GameManager;
