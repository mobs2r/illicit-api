# CrabCoin API

A currency system for [Crab Quest](https://crab.quest) — tracks player balances, exposes a leaderboard, handles Steam OpenID login, and links cbox.ws chat accounts. Built with Node.js, Express, and PostgreSQL (Supabase).

---

## Features

- Player balance tracking with full transaction history
- Top-100 leaderboard with hidden-player support
- Username + Steam ID search
- Steam OpenID authentication (optional — app starts without it)
- cbox.ws account linking
- Game-server API protected by a shared secret
- Website API protected by Origin allowlist

---

## Environment Variables

Set these in your Railway service's **Variables** tab.

| Variable           | Required | Description                                                                 |
|--------------------|----------|-----------------------------------------------------------------------------|
| `DATABASE_URL`     | ✅ Yes   | PostgreSQL connection string (e.g. from Supabase)                           |
| `API_SECRET`       | ✅ Yes   | Long random string used by game servers to authenticate private API calls   |
| `SESSION_SECRET`   | No       | Secret for Express sessions. Falls back to a random value if unset          |
| `STEAM_API_KEY`    | No       | Steam Web API key. If absent, `/auth/steam` returns 503 but the rest works  |
| `STEAM_CALLBACK_URL` | No     | Full URL Steam redirects to after login, e.g. `https://your-app.up.railway.app/auth/steam/callback` |
| `STEAM_REALM`      | No       | OpenID realm, e.g. `https://your-app.up.railway.app`                        |
| `FRONTEND_URL`     | No       | Where to redirect after successful Steam login, e.g. `https://crab.quest`  |

> `DATABASE_URL` and `API_SECRET` are the only variables required to start the server. All Steam-related variables are only needed if you want Steam login to work.

---

## API Endpoints

### Public — website origin required (checked via `Origin` header)

| Method | Path                              | Description                                      |
|--------|-----------------------------------|--------------------------------------------------|
| GET    | `/api/public/balance/:steamId`    | Get a player's balance and username              |
| GET    | `/api/public/leaderboard`         | Top 100 players by balance (hidden players excluded) |
| GET    | `/api/public/search/:query`       | Search players by username or Steam ID (max 20) |
| POST   | `/api/public/link-cbox`           | Link a cbox.ws account to the authenticated player |
| GET    | `/api/public/cbox-account/:steamId` | Get the linked cbox.ws account for a Steam ID  |

### Private — game server API key required (`X-Api-Key` header)

| Method | Path                              | Description                                      |
|--------|-----------------------------------|--------------------------------------------------|
| GET    | `/api/private/balance/:steamId`   | Get balance; auto-creates player if new          |
| POST   | `/api/private/add`                | Add CrabCoins to a player's balance              |
| POST   | `/api/private/deduct`             | Deduct CrabCoins (returns 400 if insufficient)   |
| POST   | `/api/private/hide-player`        | Hide a player from leaderboard and search        |
| POST   | `/api/private/unhide-player`      | Restore a hidden player to public visibility     |

### Authentication

| Method | Path                    | Description                                              |
|--------|-------------------------|----------------------------------------------------------|
| GET    | `/auth/steam`           | Redirect to Steam login (503 if `STEAM_API_KEY` not set) |
| GET    | `/auth/steam/callback`  | Steam redirects here after login                         |
| GET    | `/api/me`               | Get current user profile (requires session token)        |
| POST   | `/api/logout`           | Invalidate session token                                 |

### Utility

| Method | Path      | Description                        |
|--------|-----------|------------------------------------|
| GET    | `/health` | Health check — returns `{ status: "ok" }` |

---

## Database Schema

Run these statements in your Supabase SQL editor to create the required tables.

```sql
-- Players: core balance store
CREATE TABLE players (
  steam_id   TEXT PRIMARY KEY,
  username   TEXT,
  balance    NUMERIC(12, 2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Transactions: immutable audit log of every balance change
-- Positive amount = credit, negative amount = debit
CREATE TABLE transactions (
  id          SERIAL PRIMARY KEY,
  steam_id    TEXT NOT NULL REFERENCES players(steam_id),
  amount      NUMERIC(12, 2) NOT NULL,
  reason      TEXT,
  game_server TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Hidden players: excluded from leaderboard and search
CREATE TABLE hidden_players (
  steam_id  TEXT PRIMARY KEY,
  reason    TEXT,
  hidden_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Web sessions: token issued after Steam login, expires after 7 days
-- One active token per Steam account (upsert on login)
CREATE TABLE web_sessions (
  steam_id   TEXT PRIMARY KEY,
  token      TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- cbox.ws account links
CREATE TABLE cbox_accounts (
  steam_id      TEXT PRIMARY KEY,
  cbox_username TEXT NOT NULL,
  cbox_user_id  TEXT NOT NULL,
  verified      BOOLEAN NOT NULL DEFAULT TRUE,
  linked_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Admins: Steam IDs with elevated privileges (checked by /api/me)
CREATE TABLE admins (
  id        SERIAL PRIMARY KEY,
  steam_id  TEXT NOT NULL UNIQUE,
  added_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

---

## Deploying to Railway

1. Fork or push this repo to GitHub.
2. In Railway, click **New Project → Deploy from GitHub repo** and select the repo.
3. Railway will detect `package.json` and run `npm start` automatically.
4. Go to **Variables** and add at minimum `DATABASE_URL` and `API_SECRET`.
5. Add the remaining Steam variables if you want Steam login enabled.
6. Railway will redeploy on every push to the default branch.

---

## Local Development

```bash
# Install dependencies (including nodemon for dev)
npm install

# Copy and fill in your environment variables
cp .env.example .env   # or set them manually

# Start with auto-reload on file changes
npm run dev

# Or start without auto-reload
npm start
```

The server listens on `PORT` (default `3000`). You can hit `http://localhost:3000/health` to verify it's running.

> **Note:** The public endpoints check the `Origin` header, which browsers set automatically but `curl` does not. Add `-H "Origin: https://crab.quest"` to your curl commands when testing public routes locally.

---

## Testing with curl

```bash
# Health check
curl http://localhost:3000/health

# Leaderboard (requires Origin header)
curl -H "Origin: https://crab.quest" http://localhost:3000/api/public/leaderboard

# Player balance (public)
curl -H "Origin: https://crab.quest" http://localhost:3000/api/public/balance/76561198000000000

# Search players
curl -H "Origin: https://crab.quest" http://localhost:3000/api/public/search/alice

# Get balance from game server
curl -H "X-Api-Key: YOUR_API_SECRET" http://localhost:3000/api/private/balance/76561198000000000

# Add CrabCoins (game server)
curl -X POST http://localhost:3000/api/private/add \
  -H "X-Api-Key: YOUR_API_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"steam_id":"76561198000000000","amount":100,"reason":"quest_reward","game_server":"us-east-1","username":"Alice"}'

# Deduct CrabCoins (game server)
curl -X POST http://localhost:3000/api/private/deduct \
  -H "X-Api-Key: YOUR_API_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"steam_id":"76561198000000000","amount":50,"reason":"shop_purchase","game_server":"us-east-1"}'

# Get current user (website, after Steam login)
curl -H "Origin: https://crab.quest" \
     -H "Authorization: Bearer YOUR_SESSION_TOKEN" \
     http://localhost:3000/api/me

# Logout
curl -X POST http://localhost:3000/api/logout \
  -H "Origin: https://crab.quest" \
  -H "Authorization: Bearer YOUR_SESSION_TOKEN"
```

---

## Security Notes

- **`API_SECRET`** should be a long random string (32+ characters). Generate one with `openssl rand -hex 32`. Never expose it to the browser.
- **`SESSION_SECRET`** should also be a long random string. If not set, sessions won't survive process restarts.
- The CORS allowlist in `server.js` controls which websites can call public endpoints. Update `allowedDomains` when adding new frontend domains.
- Session tokens in `web_sessions` expire after 7 days. Old tokens are not automatically purged — consider adding a periodic cleanup job for the `web_sessions` table.
- Steam authentication uses OpenID 2.0 via `passport-steam`. The API key is only used server-side to verify the OpenID assertion; it is never sent to the browser.
