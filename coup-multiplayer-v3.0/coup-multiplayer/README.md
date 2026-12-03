# COUP — The Court

A responsive multiplayer Coup game using Node.js, Express and Socket.IO. The server owns the deck, hidden influence, room membership, actions, challenges, blocks and game outcomes.

## Requirements

- Node.js 18 or newer
- npm

## Run locally

```bash
npm install
```

Set an admin password before starting the server:

**Windows PowerShell**
```powershell
$env:ADMIN_PASSWORD="choose-a-long-private-password"
npm start
```

**macOS / Linux**
```bash
ADMIN_PASSWORD="choose-a-long-private-password" npm start
```

Open `http://localhost:3000`. The admin dashboard is at `http://localhost:3000/admin`.

For development:

```bash
npm install
npm run dev
```

## Project structure

```text
coup-multiplayer/
├── package.json
├── README.md
├── public/
│   ├── index.html
│   ├── game.html
│   ├── admin.html
│   ├── style.css
│   ├── client.js
│   └── admin.js
└── server/
    ├── server.js
    ├── roomManager.js
    ├── gameManager.js
    └── chatManager.js
```

## Gameplay

- 2–6 players; 15-card deck with three copies of each role.
- Two private influence cards per player.
- Income, Foreign Aid, Tax, Steal, Exchange, Assassinate and Coup.
- Challenge windows for role claims.
- Duke, Captain/Ambassador and Contessa blocks.
- Mandatory Coup at 10 or more coins.
- Coup costs 7 coins; Assassination costs 3.
- When a player must lose influence, they select one of their cards and confirm before it is revealed.
- Exchange lets the player select exactly two cards to keep.
- Host can restart a completed game without leaving the room.
- Leaving during a live game forfeits that player's remaining influence.
- Reconnect tokens are retained in browser session storage.

## Admin dashboard

The `/admin` dashboard is protected by the server-side `ADMIN_PASSWORD` environment variable. Do not put the password in client-side files or commit it to GitHub.

The dashboard can:
- List current rooms and games.
- Inspect all players' hidden and revealed cards.
- View current game logs.
- View completed games and their logs.
- Review room chat and private messages.
- Restart completed games, end active games, or delete rooms.
- Run private admin commands for a selected room:
  - `reveal PLAYER NAME`
  - `replace PLAYER NAME`
  - `restart`
  - `end`
  - `delete`

The `reveal` command displays a player's hidden cards only to the authenticated administrator. `replace` replaces one of that player's cards with a newly drawn card. These commands are not public chat messages and ordinary players cannot activate them.

**Privacy notice:** administrators can review private messages as well as room chat. Tell players this before they use the chat.

## Important storage limits

Rooms, archived games, chat history and the admin audit log are currently stored in server memory. They remain available while the server process is running, but are lost when the server restarts or the hosting service redeploys. Chat history is capped in memory, and the game archive is capped at 300 completed games. Add a persistent database before relying on the dashboard as a permanent record system.

## Deployment

1. Deploy to a Node.js host that supports WebSockets.
2. Set `ADMIN_PASSWORD` in the host's environment variables.
3. Set `CORS_ORIGIN` to the exact public website origin.
4. Use HTTPS.
5. Keep one server instance unless you add shared persistent storage and a Socket.IO adapter.

Never publish the admin password in source code, a public repository, or a browser script.


## Secret chat commands

Type these into the **main room chat** (not a private message). The command itself remains visible in chat, and the game posts a result message. Commands are available to every player.

| Chat message | Effect |
| --- | --- |
| `reveal` or `show me everything` | Shows every player's current influence cards publicly. |
| `cards` | Sends your own cards back to you privately. |
| `swap` | Replaces one of your influence cards. |
| `money 10` or `make me rich` | Adds up to 10 coins to your balance (maximum balance 20). |
| `kill PlayerName` | Removes one influence from the named player. |
| `chaos` or `cause chaos` | Triggers a random game event. |
| `shield` or `protect me` | Blocks your next influence loss. |
| `reset` | Starts a fresh game in the same room and archives the previous game. |

Commands are case-insensitive. `kill` requires the player's exact in-game name. Private messages do not trigger commands.
