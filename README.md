# CrabCoin API

A currency system for [Crab Quest](https://crab.quest) — tracks player balances, exposes a leaderboard, handles Steam OpenID login, and links cbox.ws chat accounts. Built with Node.js, Express, and Supabase.

## Environment Variables

| Variable           | Required | Description                                                                 |
|--------------------|----------|-----------------------------------------------------------------------------|
| `DATABASE_URL`     | ✅ Yes   | PostgreSQL connection string from Supabase.                                |
| `API_SECRET`       | ✅ Yes   | Long random strings used by servers to verify any private API calls.       |
| `SESSION_SECRET`   | No       | Secret for Express sessions. Falls back to a random value if unset.         |
| `STEAM_API_KEY`    | No       | Steam Web API key. If absent, `/auth/steam` returns 503 but the rest works. |
| `STEAM_CALLBACK_URL` | No     | e.g. `https://your-app.up.railway.app/auth/steam/callback`                  |
| `STEAM_REALM`      | No       | OpenID realm, e.g. `https://your-app.up.railway.app`                        |
| `FRONTEND_URL`     | No       | Where to redirect after successful Steam login, e.g. `https://crab.quest`   |

## API Endpoints

### Public — website origin required (checked via `Origin` header)

| Method | Path                              | Description                                      |
|--------|-----------------------------------|--------------------------------------------------|
| GET    | `/api/public/balance/:steamId`    | Get a player's balance & username.               |
| GET    | `/api/public/leaderboard`         | Top 100 players by balance.                      |
| GET    | `/api/public/search/:query`       | Search players by username or Steam ID.          |
| POST   | `/api/public/link-cbox`           | Link a Cbox account to Steam account.            |
| GET    | `/api/public/cbox-account/:steamId` | Get the linked Cbox account for a Steam ID.    |
| GET    | `/api/public/inventory/:steamId`  | Get a player's inventory.                        |

### Private — game server API key required (`X-Api-Key` header)

| Method | Path                              | Description                                      |
|--------|-----------------------------------|--------------------------------------------------|
| GET    | `/api/private/balance/:steamId`   | Get balance; auto‑creates player if new          |
| POST   | `/api/private/add`                | Add CrabCoins to a player's balance              |
| POST   | `/api/private/deduct`             | Deduct CrabCoins (returns 400 if insufficient)   |
| POST   | `/api/private/hide-player`        | Hide a player from leaderboard and search        |
| POST   | `/api/private/unhide-player`      | Restore a hidden player to public visibility     |
| GET    | `/api/private/inventory/:steamId` | Get a player's inventory (full)                  |
| POST   | `/api/private/inventory/add`      | Add items to inventory                           |
| POST   | `/api/private/inventory/remove`   | Remove items from inventory                      |

### Game (authenticated via session token)

| Method | Path                    | Description                                      |
|--------|-------------------------|--------------------------------------------------|
| POST   | `/api/game/deduct`      | Deduct coins from logged‑in user for bets.       |
| POST   | `/api/game/add`         | Add coins to logged‑in user for winnings.        |

### Authentication

| Method | Path                    | Description                                              |
|--------|-------------------------|----------------------------------------------------------|
| GET    | `/auth/steam`           | Redirect to Steam (503 if `STEAM_API_KEY` not set.)      |
| GET    | `/auth/steam/callback`  | Steam redirects here after login.                        |
| GET    | `/api/me`               | Get current user profile. (Requires the session token!)  |
| POST   | `/api/logout`           | Invalidate the session token.                            |

### Utility

| Method | Path      | Description                        |
|--------|-----------|------------------------------------|
| GET    | `/health` | Health check — returns: `{ status: "ok" }` |

## Deploying to Railway

1. Fork or push this repo to GitHub.
2. In Railway, click **New Project → Deploy from GitHub repo** and select the repo.
3. Railway will detect `package.json` and run `npm start` automatically.
4. Go to **Variables** and add at minimum `DATABASE_URL` and `API_SECRET`.
5. Add the remaining Steam variables if you want Steam login enabled.
6. Railway will redeploy on every push to the default branch.

## Local Development

```bash
npm install
npm run dev   # auto‑reload with nodemon
npm start     # production start
