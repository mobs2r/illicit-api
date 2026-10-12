# Illicit onion gateway

This service gives each Illicit site its own Tor v3 `.onion` address: Omerta Chat, cod.city and gk.style. If a domain, registrar or certificate ever fails, people can still reach the sites through Tor Browser.

```
Tor Browser ──tor──▶ [ tor ─▶ caddy ] ──Railway private network──▶ omerta / cod.city / gk.style
                      this service
```

- **Tor** publishes one hidden service per site.
- **Caddy** forwards each hidden service to that site's Railway service over private networking.
  - It sets `X-Forwarded-Proto: https`. Tor Browser treats `.onion` pages as a secure context, so the apps keep their secure cookies and skip their HTTPS redirect.
- The sites never get a public port for this. The gateway opens no public port either.

## Deploy on Railway

1. **New service:** create it from this repo with root directory `services/tor-onion`. It uses the `Dockerfile` here.
2. **Volume:** mount one at `/var/lib/tor`.
   - The hidden-service keys live there, and **a key is the address**.
   - Back the volume up. Losing it means new `.onion` addresses.
3. **Variable:** set `ONION_TARGETS` to `name=host:port` pairs separated by spaces. Each pair points at a site's private-network host and port, for example:
   ```
   ONION_TARGETS=omerta=crabcoin-api.railway.internal:8080 codcity=cod-city.railway.internal:8080 gknuckle=gknuckle-portal.railway.internal:3100
   ```
   - Use each service's *Private Networking* hostname and the port it listens on (its `PORT` variable).
   - cod.city binds `0.0.0.0` when hosted. If the project's private network is IPv6-only (older Railway environments), set cod.city's `HOST=::`.
4. **Read the addresses:** deploy, then read the logs for lines like:
   ```
   onion-gateway: omerta -> http://abc…xyz.onion
   ```
5. **Advertise the addresses:** put each address in that site's `ONION_URL` variable, e.g. `ONION_URL=http://abc…xyz.onion`.
   - Every site then sends an `Onion-Location` header on its HTTPS pages, and Tor Browser offers the `.onion` version automatically.
   - gk.style also accepts its `.onion` origin for its own form posts.

## Notes

- **Steam sign-in** returns to the site's public domain, because Steam OpenID only knows that realm. Browsing, chat and play work on the `.onion` address. Signing in finishes on the clearnet domain.
- **Rate limits:** every Tor visitor reaches the apps from the gateway's address, so the apps' per-IP limits are shared by all Tor visitors.
- **Vanity addresses** (e.g. `omerta…onion`): generate a key with [mkp224o](https://github.com/cathugger/mkp224o). Copy `hs_ed25519_secret_key`, `hs_ed25519_public_key` and `hostname` into `/var/lib/tor/<name>/` on the volume, then redeploy.
