(() => {
  const socket = io();
  const $ = id => document.getElementById(id);

  const state = {
    room: null,
    game: null,
    username: '',
    selectedAction: null,
    selectedLose: null,
    chatMode: 'all',
    messages: [],
    seen: new Set()
  };

  const emit = (event, payload = {}) => new Promise((resolve, reject) => {
    socket.emit(event, payload, result => {
      if (result?.ok) resolve(result);
      else reject(new Error(result?.error || 'Request failed.'));
    });
  });

  const error = (id, message = '') => {
    const element = $(id);
    if (element) element.textContent = message;
  };

  const toast = message => {
    const element = $('toast');
    if (!element) return;
    element.textContent = message;
    element.classList.add('show');
    setTimeout(() => element.classList.remove('show'), 2600);
  };

  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char]);

  const roleInfo = {
    Duke: 'TAX',
    Assassin: 'ASSASSIN',
    Captain: 'CAPTAIN',
    Ambassador: 'AMBASSADOR',
    Contessa: 'CONTESSA'
  };

  const actionInfo = [
    ['income', 'Income', 'Take 1 coin', '+1'],
    ['foreignAid', 'Foreign Aid', 'Take 2 coins · Duke can block', '+2'],
    ['tax', 'Tax', 'Claim Duke · Take 3 coins', '+3'],
    ['steal', 'Steal', 'Claim Captain · Take up to 2', '↗'],
    ['exchange', 'Exchange', 'Claim Ambassador · Swap cards', '⇄'],
    ['assassinate', 'Assassinate', 'Claim Assassin · Pay 3 coins', '†'],
    ['coup', 'Coup', 'Pay 7 coins · Target loses influence', '⚑']
  ];

  function saveRoom(room, reconnectToken) {
    state.room = room;
    const existing = JSON.parse(sessionStorage.getItem('coupRoom') || '{}');
    sessionStorage.setItem('coupRoom', JSON.stringify({
      username: state.username || existing.username || '',
      code: room.code,
      reconnectToken: reconnectToken || existing.reconnectToken || ''
    }));
  }

  function savedRoom() {
    try {
      return JSON.parse(sessionStorage.getItem('coupRoom') || 'null');
    } catch {
      return null;
    }
  }

  async function leaveRoom() {
    try {
      await emit('room:leave');
    } catch (err) {
      toast(err.message);
    } finally {
      sessionStorage.removeItem('coupRoom');
      window.location.href = '/';
    }
  }

  socket.on('room:update', room => {
    state.room = room;

    if ($('roomPanel')) {
      renderRoom(room);
      if (room.status === 'playing') window.location.href = '/game';
    }

    if ($('gamePlayers')) {
      if (room.status === 'lobby') {
        window.location.href = '/';
        return;
      }
      $('headerRoomCode').textContent = room.code;
      updatePrivateOptions(room.players);
    }
  });

  socket.on('room:closed', () => {
    sessionStorage.removeItem('coupRoom');
    window.location.href = '/';
  });

  // Lobby
  if ($('entryPanel')) {
    socket.on('connect', async () => {
      const saved = savedRoom();
      if (!saved?.code || !saved?.reconnectToken) return;

      try {
        state.username = saved.username || '';
        const result = await emit('room:join', saved);
        saveRoom(result.room, result.reconnectToken);
        showRoom(result.room);
      } catch {
        sessionStorage.removeItem('coupRoom');
      }
    });

    $('createBtn').addEventListener('click', async () => {
      error('entryError');
      try {
        state.username = $('username').value.trim();
        const result = await emit('room:create', { username: state.username });
        saveRoom(result.room, result.reconnectToken);
        showRoom(result.room);
      } catch (err) {
        error('entryError', err.message);
      }
    });

    $('joinBtn').addEventListener('click', async () => {
      error('entryError');
      try {
        state.username = $('username').value.trim();
        const result = await emit('room:join', {
          username: state.username,
          code: $('roomCodeInput').value
        });
        saveRoom(result.room, result.reconnectToken);
        showRoom(result.room);
      } catch (err) {
        error('entryError', err.message);
      }
    });

    $('roomCodeInput').addEventListener('input', event => {
      event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    });

    $('copyCodeBtn').addEventListener('click', () => copy(state.room?.code));
    $('leaveRoomBtn')?.addEventListener('click', leaveRoom);

    $('startBtn').addEventListener('click', async () => {
      error('roomError');
      try {
        await emit('game:start');
        window.location.href = '/game';
      } catch (err) {
        error('roomError', err.message);
      }
    });
  }

  function showRoom(room) {
    state.room = room;
    $('entryPanel').classList.add('hidden');
    $('roomPanel').classList.remove('hidden');
    renderRoom(room);
  }

  function renderRoom(room) {
    state.room = room;
    if (!$('roomPanel')) return;

    $('roomTitle').textContent = `Room ${room.code}`;
    $('roomCode').textContent = room.code;
    $('roomStatus').textContent =
      room.status === 'playing' ? 'Game in progress' :
      room.status === 'finished' ? 'Game finished' : 'Waiting for players';

    $('playerCount').textContent = `${room.players.length}/6`;
    $('playerList').innerHTML = room.players.map(player => `
      <li class="player-row">
        <span class="player-avatar">${esc(player.name.slice(0, 1).toUpperCase())}</span>
        <span class="player-name">${esc(player.name)}${player.id === room.hostId ? ' <em>HOST</em>' : ''}</span>
        <span class="player-presence">${player.connected ? '● Ready' : '○ Offline'}</span>
      </li>
    `).join('');

    const isHost = room.hostId === socket.id;
    $('hostArea').classList.toggle('hidden', !isHost);
    $('startBtn').disabled =
      room.players.length < 2 ||
      room.players.length > 6 ||
      room.status === 'playing';

    $('hostHint').textContent = room.players.length < 2
      ? 'Waiting for at least 2 players.'
      : 'All players are in. The host can begin.';
  }

  async function copy(value) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      toast('Room code copied');
    } catch {
      toast(`Room code: ${value}`);
    }
  }

  // Game screen
  if ($('gamePlayers')) {
    socket.on('connect', async () => {
      const saved = savedRoom();
      if (!saved?.code || !saved?.reconnectToken) {
        window.location.href = '/';
        return;
      }

      try {
        state.username = saved.username || '';
        const result = await emit('room:join', saved);
        saveRoom(result.room, result.reconnectToken);
        $('headerRoomCode').textContent = result.room.code;
        updatePrivateOptions(result.room.players);
        socket.emit('chat:history');
      } catch {
        sessionStorage.removeItem('coupRoom');
        window.location.href = '/';
      }
    });

    $('gameCopyCode').addEventListener('click', () =>
      copy(state.room?.code || $('headerRoomCode').textContent)
    );
    $('gameLeaveBtn')?.addEventListener('click', leaveRoom);

    $('chatForm').addEventListener('submit', async event => {
      event.preventDefault();
      const message = $('chatInput').value.trim();
      if (!message) return;

      try {
        await emit('chat:send', {
          text: message,
          to: state.chatMode === 'private' ? $('privateTo').value : null
        });
        $('chatInput').value = '';
      } catch (err) {
        toast(err.message);
      }
    });

    document.querySelectorAll('.chat-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        state.chatMode = tab.dataset.chat;
        document.querySelectorAll('.chat-tab').forEach(item =>
          item.classList.toggle('active', item === tab)
        );
        $('privateTo').classList.toggle('hidden', state.chatMode !== 'private');
        renderChat();
      });
    });

    $('confirmAction').addEventListener('click', async () => {
      try {
        await emit('game:action', {
          action: state.selectedAction,
          targetId: $('targetSelect').value
        });
        $('targetPicker').classList.add('hidden');
        state.selectedAction = null;
      } catch (err) {
        error('gameError', err.message);
      }
    });

    socket.on('game:state', game => {
      state.game = game;
      renderGame(game);
    });

    socket.on('chat:history', messages => {
      state.messages = messages || [];
      state.messages.forEach(message => state.seen.add(message.id));
      renderChat();
    });

    socket.on('chat:message', message => {
      if (!state.seen.has(message.id)) {
        state.seen.add(message.id);
        state.messages.push(message);
        renderChat();
        if (message.from !== socket.id) {
          toast(message.to
            ? `Private message from ${message.fromName}`
            : `Message from ${message.fromName}`);
        }
      }
    });

    socket.on('app:error', message => toast(message));
  }

  function renderGame(game) {
    if (!game || !$('gamePlayers')) return;

    $('headerRoomCode').textContent =
      state.room?.code || $('headerRoomCode').textContent;
    $('deckCount').textContent = `${game.deckCount} cards in deck`;

    const me = game.players.find(player => player.id === socket.id);
    const current = game.players.find(player => player.id === game.turnId);

    $('turnChip').textContent = game.status === 'finished'
      ? 'Game finished'
      : current ? `${current.name}'s turn` : 'Waiting';

    $('gamePlayers').innerHTML = game.players.map(player => `
      <article class="player-card ${player.id === game.turnId ? 'is-turn' : ''} ${!player.alive ? 'is-out' : ''} ${player.id === socket.id ? 'is-you' : ''}">
        <div class="player-card-top">
          <span class="player-avatar">${esc(player.name.slice(0, 1).toUpperCase())}</span>
          <span class="player-status ${player.alive ? 'alive' : 'eliminated'}">${player.alive ? 'IN PLAY' : 'ELIMINATED'}</span>
        </div>
        <h3>${esc(player.name)}${player.id === socket.id ? ' <small>(YOU)</small>' : ''}</h3>
        <div class="coin-line"><span>◈</span><strong>${player.coins}</strong><span class="muted">coins</span></div>
        <div class="opponent-influences">
          ${player.lost.map(role => `<span class="lost-chip">${esc(role)}</span>`).join('')}
          ${Array.from({ length: player.cardCount }, () => '<span class="influence-back">?</span>').join('')}
        </div>
        ${player.id === game.turnId && game.status === 'playing' ? '<div class="turn-ribbon">CURRENT TURN</div>' : ''}
      </article>
    `).join('');

    $('myCards').innerHTML = (me?.cards || []).map((role, index) => `
      <div class="influence-card role-${role.toLowerCase()}">
        <span class="card-index">INFLUENCE ${index + 1}</span>
        <strong>${esc(role)}</strong>
        <span class="role-caption">${roleInfo[role] || ''}</span>
      </div>
    `).join('') || '<p class="muted">Your cards will appear here.</p>';

    $('gameLog').innerHTML = game.log.map(line => `<li>${esc(line)}</li>`).join('');
    $('gameLog').scrollTop = $('gameLog').scrollHeight;

    $('actionsGrid').innerHTML = actionInfo.map(([id, title, description, mark]) => `
      <button class="action-button" data-action="${id}" ${
        !game.canAct ||
        (me?.coins >= 10 && id !== 'coup') ||
        (id === 'coup' && me?.coins < 7) ||
        (id === 'assassinate' && me?.coins < 3)
          ? 'disabled' : ''
      }>
        <span class="action-mark">${mark}</span>
        <span><b>${title}</b><small>${description}</small></span>
      </button>
    `).join('');

    document.querySelectorAll('[data-action]').forEach(button => {
      button.addEventListener('click', () => selectAction(button.dataset.action, game));
    });

    $('actionHint').textContent = game.status === 'finished'
      ? `${game.players.find(player => player.id === game.winner)?.name || 'No one'} wins`
      : game.canAct ? 'It is your turn' : `Waiting for ${current?.name || 'players'}`;

    $('responsePanel').classList.add('hidden');
    $('losePanel').classList.add('hidden');
    $('exchangePanel').classList.add('hidden');
    $('targetPicker').classList.add('hidden');

    if (game.phase === 'response' && game.canRespond) renderResponse(game);
    if (game.phase === 'loseInfluence' && game.pending?.playerId === socket.id) {
      renderLose(me);
    }
    if (game.phase === 'exchange' && game.exchange) {
      renderExchange(game.exchange.cards);
    }

    if (game.status === 'finished') {
      const isHost = state.room?.hostId === socket.id;
      $('actionsGrid').innerHTML = `
        <div class="winner-banner">
          ${esc(game.players.find(player => player.id === game.winner)?.name || 'No one')} wins the court.
          <p>${isHost
            ? '<button class="btn btn-gold" id="restartGame">Start a new game</button>'
            : '<span class="muted">Waiting for the host to start a new game.</span>'}
          </p>
        </div>
      `;

      $('restartGame')?.addEventListener('click', async () => {
        try {
          await emit('game:restart');
          toast('New game started');
        } catch (err) {
          toast(err.message);
        }
      });
    }
  }

  function selectAction(action, game) {
    state.selectedAction = action;
    error('gameError');

    if (['steal', 'assassinate', 'coup'].includes(action)) {
      const targets = game.players.filter(player =>
        player.alive && player.id !== socket.id
      );

      if (!targets.length) {
        error('gameError', 'There are no available targets.');
        return;
      }

      $('targetSelect').innerHTML = targets.map(player => `
        <option value="${player.id}">${esc(player.name)} · ${player.coins} coins</option>
      `).join('');
      $('targetPicker').classList.remove('hidden');
    } else {
      emit('game:action', { action })
        .catch(err => error('gameError', err.message));
    }
  }

  function renderResponse(game) {
    const pending = game.pending;
    const panel = $('responsePanel');
    const isBlockOffer = pending.type === 'blockOffer';

    panel.classList.remove('hidden');

    let heading;
    let description;
    let buttons = '';

    if (isBlockOffer) {
      heading = 'Do you want to block?';
      description = `${esc(pending.actorName)} has declared ${esc(pending.action)}.`;
      buttons = (pending.blockRoles || []).map(role => `
        <button class="btn btn-outline" data-response="block" data-role="${esc(role)}">
          Block with ${esc(role)}
        </button>
      `).join('');
    } else {
      heading = 'Challenge or accept?';
      description = `${esc(pending.blockerName || pending.actorName)} has made a claim to be ${esc(pending.claim)}.`;
      buttons = pending.claim
        ? '<button class="btn btn-outline" data-response="challenge">Challenge claim</button>'
        : '';
    }

    panel.innerHTML = `
      <div class="response-copy">
        <span class="eyebrow">YOUR RESPONSE</span>
        <h3>${heading}</h3>
        <p>${description}</p>
      </div>
      <div class="response-buttons">
        ${buttons}
        <button class="btn btn-gold" data-response="pass">Pass</button>
      </div>
    `;

    panel.querySelectorAll('[data-response]').forEach(button => {
      button.addEventListener('click', () => {
        emit('game:respond', {
          choice: button.dataset.response,
          role: button.dataset.role
        }).catch(err => error('gameError', err.message));
      });
    });
  }

  function renderLose(me) {
    if (!me) return;

    const panel = $('losePanel');
    panel.classList.remove('hidden');

    if (state.selectedLose === null || state.selectedLose >= me.cards.length) {
      state.selectedLose = null;
    }

    panel.innerHTML = `
      <span class="eyebrow">INFLUENCE LOST</span>
      <h3>Choose a card to reveal</h3>
      <p>Select one card, then confirm. Everyone will see the revealed card.</p>
      <div class="lose-options">
        ${me.cards.map((role, index) => `
          <button type="button"
            class="influence-card role-${role.toLowerCase()} ${state.selectedLose === index ? 'selected' : ''}"
            data-lose="${index}">
            <span class="card-index">INFLUENCE 0${index + 1}</span>
            <strong>${esc(role)}</strong>
            <span class="role-caption">${state.selectedLose === index ? 'Selected' : 'Select this card'}</span>
          </button>
        `).join('')}
      </div>
      <button class="btn btn-gold" id="confirmLose" ${state.selectedLose === null ? 'disabled' : ''}>
        Confirm card loss
      </button>
    `;

    panel.querySelectorAll('[data-lose]').forEach(button => {
      button.addEventListener('click', () => {
        state.selectedLose = Number(button.dataset.lose);
        renderLose(me);
      });
    });

    $('confirmLose').addEventListener('click', async () => {
      if (state.selectedLose === null) return;
      try {
        await emit('game:lose', { cardIndex: state.selectedLose });
        state.selectedLose = null;
      } catch (err) {
        error('gameError', err.message);
      }
    });
  }

  function renderExchange(cards) {
    const panel = $('exchangePanel');
    panel.classList.remove('hidden');

    const chosen = new Set();
    panel.innerHTML = `
      <span class="eyebrow">AMBASSADOR EXCHANGE</span>
      <h3>Choose exactly two cards to keep</h3>
      <p>Select two influences. The remaining cards return to the deck.</p>
      <div class="lose-options">
        ${cards.map((role, index) => `
          <button type="button" class="influence-card role-${role.toLowerCase()}" data-keep="${index}">
            <span class="card-index">CARD 0${index + 1}</span>
            <strong>${esc(role)}</strong>
            <span class="role-caption">Select to keep</span>
          </button>
        `).join('')}
      </div>
      <p class="muted" id="keepCount">0 of 2 selected</p>
      <button class="btn btn-gold" id="keepCards" disabled>Confirm cards</button>
    `;

    panel.querySelectorAll('[data-keep]').forEach(button => {
      button.addEventListener('click', () => {
        const index = Number(button.dataset.keep);
        if (chosen.has(index)) chosen.delete(index);
        else if (chosen.size < 2) chosen.add(index);

        button.classList.toggle('selected', chosen.has(index));
        $('keepCount').textContent = `${chosen.size} of 2 selected`;
        $('keepCards').disabled = chosen.size !== 2;
      });
    });

    $('keepCards').addEventListener('click', () => {
      emit('game:exchange', { keep: [...chosen] })
        .catch(err => error('gameError', err.message));
    });
  }

  function updatePrivateOptions(players) {
    if (!$('privateTo')) return;

    const previous = $('privateTo').value;
    $('privateTo').innerHTML = players
      .filter(player => player.id !== socket.id)
      .map(player => `<option value="${player.id}">${esc(player.name)}</option>`)
      .join('');

    if ([...$('privateTo').options].some(option => option.value === previous)) {
      $('privateTo').value = previous;
    }
  }

  function renderChat() {
    if (!$('chatMessages')) return;

    const visible = state.messages.filter(message =>
      state.chatMode === 'all'
        ? !message.to && (!message.privateTo || message.privateTo === socket.id)
        : !!message.to && (message.from === socket.id || message.to === socket.id)
    );

    $('chatMessages').innerHTML = visible.map(message => `
      <div class="chat-message ${message.from === socket.id ? 'mine' : ''}">
        <div>
          <b>${esc(message.fromName)}</b>
          <time>${new Date(message.timestamp).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit'
          })}</time>
        </div>
        <p>${esc(message.text)}</p>
      </div>
    `).join('') || '<p class="chat-empty">No messages yet</p>';

    $('chatMessages').scrollTop = $('chatMessages').scrollHeight;
  }

  socket.on('connect_error', () => toast('Connection lost. Reconnecting…'));
})();
