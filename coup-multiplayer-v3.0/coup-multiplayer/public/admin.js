(() => {
  const socket = io();
  const $ = id => document.getElementById(id);
  let isAuthenticated = false;
  let dashboardData = null;

  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char]);

  const emit = (event, payload = {}) => new Promise((resolve, reject) => {
    socket.emit(event, payload, result => {
      if (result?.ok) resolve(result);
      else reject(new Error(result?.error || 'Request failed.'));
    });
  });

  const formatDate = value => value
    ? new Date(value).toLocaleString()
    : '—';

  function showDashboard() {
    $('adminLogin').classList.add('hidden');
    $('adminDashboard').classList.remove('hidden');
  }

  function showLogin(message = '') {
    isAuthenticated = false;
    $('adminLogin').classList.remove('hidden');
    $('adminDashboard').classList.add('hidden');
    $('adminLoginError').textContent = message;
  }

  $('adminLoginForm').addEventListener('submit', async event => {
    event.preventDefault();
    $('adminLoginError').textContent = '';

    try {
      await emit('admin:login', { password: $('adminPassword').value });
      isAuthenticated = true;
      $('adminPassword').value = '';
      showDashboard();
      await refresh();
    } catch (err) {
      $('adminLoginError').textContent = err.message;
    }
  });

  $('refreshAdmin').addEventListener('click', () => refresh().catch(showError));
  $('adminLogout').addEventListener('click', async () => {
    try { await emit('admin:logout'); } catch {}
    isAuthenticated = false;
    dashboardData = null;
    showLogin('You have signed out. Sign in again to continue.');
  });

  $('adminCommandForm').addEventListener('submit', async event => {
    event.preventDefault();
    $('adminCommandResult').textContent = '';

    try {
      const result = await emit('admin:command', {
        roomCode: $('commandRoom').value,
        command: $('adminCommand').value.trim()
      });
      $('adminCommandResult').textContent = result.result || 'Command completed.';
      $('adminCommand').value = '';
      await refresh();
    } catch (err) {
      $('adminCommandResult').textContent = err.message;
    }
  });

  $('chatFilter').addEventListener('input', renderChats);

  async function refresh() {
    if (!isAuthenticated) return;
    const data = await emit('admin:getData');
    dashboardData = data;
    renderAll(data);
  }

  function renderAll(data) {
    renderRooms(data.rooms || []);
    renderPastGames(data.archivedGames || []);
    renderChats();
    renderAudit(data.audit || []);
  }

  function renderRooms(rooms) {
    const select = $('commandRoom');
    const previous = select.value;
    select.innerHTML = rooms.map(room =>
      `<option value="${esc(room.code)}">${esc(room.code)} · ${esc(room.status)}</option>`
    ).join('');

    if ([...select.options].some(option => option.value === previous)) {
      select.value = previous;
    }

    if (!rooms.length) {
      $('currentRooms').innerHTML = '<p class="admin-muted">There are no current rooms.</p>';
      return;
    }

    $('currentRooms').innerHTML = rooms.map(room => {
      const game = room.game;
      const playerList = game?.players?.map(player => `
        <tr>
          <td>${esc(player.name)}</td>
          <td>${player.coins}</td>
          <td>${player.alive ? 'In play' : 'Eliminated'}</td>
          <td>${esc(player.cards.join(', ') || '—')}</td>
          <td>${esc(player.lost.join(', ') || '—')}</td>
        </tr>
      `).join('') || '';

      return `
        <article class="admin-room">
          <div class="admin-room-top">
            <h3>Room ${esc(room.code)}</h3>
            <span class="admin-tag">${esc(room.status.toUpperCase())}</span>
          </div>
          <div class="admin-tags">
            <span class="admin-tag">${room.players.length} room players</span>
            <span class="admin-tag">${game ? `${game.deckCount ?? '—'} deck cards` : 'No game yet'}</span>
            ${game?.winner ? `<span class="admin-tag">Winner: ${esc(game.players.find(p => p.id === game.winner)?.name || 'Unknown')}</span>` : ''}
          </div>
          <p class="admin-muted">Room created: ${formatDate(room.createdAt)} · Host: ${esc(room.players.find(p => p.id === room.hostId)?.name || 'Unknown')}</p>
          ${game ? `
            <div class="admin-table-wrap">
              <table class="admin-table">
                <thead><tr><th>Player</th><th>Coins</th><th>Status</th><th>Hidden cards (admin only)</th><th>Revealed cards</th></tr></thead>
                <tbody>${playerList}</tbody>
              </table>
            </div>
            <details style="margin-top:10px">
              <summary>View game log</summary>
              <ol>${(game.log || []).map(line => `<li>${esc(line)}</li>`).join('')}</ol>
            </details>
          ` : '<p class="admin-muted">No game has started in this room yet.</p>'}
          <div class="admin-actions">
            ${game?.status === 'finished' ? `<button class="btn btn-outline" data-command="restart" data-room="${esc(room.code)}">Restart</button>` : ''}
            ${game?.status === 'playing' ? `<button class="btn btn-outline" data-command="end" data-room="${esc(room.code)}">End game</button>` : ''}
            <button class="btn btn-outline" data-command="delete" data-room="${esc(room.code)}">Delete room</button>
          </div>
        </article>
      `;
    }).join('');

    document.querySelectorAll('[data-command]').forEach(button => {
      button.addEventListener('click', async () => {
        const command = button.dataset.command;
        const roomCode = button.dataset.room;
        if (!confirm(`${command.toUpperCase()} room ${roomCode}?`)) return;

        try {
          const result = await emit('admin:command', { roomCode, command });
          $('adminCommandResult').textContent = result.result || 'Command completed.';
          await refresh();
        } catch (err) {
          $('adminCommandResult').textContent = err.message;
        }
      });
    });
  }

  function renderPastGames(games) {
    $('pastGames').innerHTML = games.map(game => {
      const winner = game.players.find(player => player.id === game.winner)?.name || 'No winner';
      return `
        <tr>
          <td>${esc(game.roomCode)}</td>
          <td>${formatDate(game.startedAt)}</td>
          <td>${formatDate(game.endedAt)}</td>
          <td>${esc(winner)}</td>
          <td>${esc(game.players.map(player => player.name).join(', '))}</td>
          <td><details><summary>View</summary><ol>${game.log.map(line => `<li>${esc(line)}</li>`).join('')}</ol></details></td>
        </tr>
      `;
    }).join('') || '<tr><td colspan="6">No completed games have been archived yet.</td></tr>';
  }

  function renderChats() {
    if (!dashboardData) return;
    const filter = $('chatFilter').value.trim().toLowerCase();
    const messages = (dashboardData.chats || []).filter(message => {
      const haystack = [
        message.roomCode,
        message.fromName,
        message.toName,
        message.text,
        message.to ? 'private' : 'room'
      ].join(' ').toLowerCase();
      return haystack.includes(filter);
    });

    $('chatArchive').innerHTML = messages.map(message => `
      <article class="admin-chat">
        <small>
          ${formatDate(message.timestamp)} · Room ${esc(message.roomCode)} ·
          ${message.to ? `Private to ${esc(message.toName || 'player')}` : 'Room chat'}
        </small>
        <div><b>${esc(message.fromName)}</b></div>
        <p>${esc(message.text)}</p>
      </article>
    `).join('') || '<p class="admin-muted">No matching chat messages.</p>';
  }

  function renderAudit(entries) {
    $('adminAudit').innerHTML = entries.map(entry => `
      <div class="admin-chat">
        <small>${formatDate(entry.timestamp)}</small>
        <p><b>${esc(entry.action)}</b> ${esc(JSON.stringify(entry.details || {}))}</p>
      </div>
    `).join('') || '<p class="admin-muted">No admin actions recorded.</p>';
  }

  function showError(error) {
    $('adminCommandResult').textContent = error?.message || 'Unable to refresh dashboard.';
  }

  socket.on('connect', () => {
    // Socket identity changes on a fresh connection, so authenticate again.
    if (isAuthenticated) {
      isAuthenticated = false;
      showLogin('Connection restored. Please sign in again.');
    }
  });

  socket.on('disconnect', () => {
    if (isAuthenticated) showLogin('Connection lost. Sign in again when reconnected.');
  });
})();
