# CrabCoin API

Global currency system for Crab Quest.

## Environment Variables Required (Set in Railway)

- `DATABASE_URL` - Supabase connection string
- `API_SECRET` - Long random string for game server auth
- `SESSION_SECRET` - Random string for sessions
- `STEAM_API_KEY` - From steamcommunity.com/dev/apikey
- `STEAM_CALLBACK_URL` - https://your-app.railway.app/auth/steam/callback
- `STEAM_REALM` - https://your-app.railway.app
- `FRONTEND_URL` - Your website URL

## Endpoints

### Public (Website)
- `GET /api/public/balance/:steamId` - Get player balance
- `GET /api/public/leaderboard` - Top 100 players
- `GET /api/public/search/:query` - Search players

### Private (Game Server)
- `GET /api/private/balance/:steamId` - Get balance (requires API key)
- `POST /api/private/add` - Add currency (requires API key)
- `POST /api/private/deduct` - Remove currency (requires API key)

### Auth
- `GET /auth/steam` - Steam login
- `GET /api/me` - Get current user
- `POST /api/logout` - Logout