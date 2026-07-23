# ChasterStrike internals

ChasterStrike is part of the existing Illicit Express app. It is not a second site or a Next.js service.

- `rules.js` contains the three expandable consequence presets and returns a transparent breakdown plus a small list of planned actions.
- `parse-demo-worker.cjs` loads `@laihoe/demoparser2` in a child process. A damaged native-parser input can terminate the worker without taking down the Railway web server.
- `rules.test.js` provides dependency-free checks and runs as part of `npm run check`.

The UI lives in the Counter-Strike 2 game detail inside `index.html`. The authenticated API routes live in `server.js`:

- `POST /api/chasterstrike/analyze`
- `GET /api/chasterstrike/history`
- `POST /api/chasterstrike/:analysisId/apply`

Analysis is deliberately separate from applying a consequence. The database row must still be `pending` before the server atomically claims it. An applied, partial, failed, or uncertain action is not retried automatically.

Direct `.dem` upload needs no extra environment variables. A raw Valve sharing code needs an external Steam Game Coordinator-aware resolver configured with `CS2_DEMO_RESOLVER_URL`; the resolver must return a public HTTPS URL to a decompressed `.dem` file.
