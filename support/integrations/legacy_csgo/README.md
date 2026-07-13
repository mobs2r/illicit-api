# Legacy CS:GO integration

Legacy CS:GO community servers and custom GC-style stacks should call the
Railway API directly from whichever trusted server component already owns match
events. Do not run an extra bridge unless your server stack has no HTTP client.

## Event mapping

Map server events into private API calls:

- Kill reward: `POST /api/private/add`
- Match win: `POST /api/private/add`
- Entry fee: `POST /api/private/deduct`
- Skin unlock: `POST /api/private/add-inventory-item`
- Server-side loadout read: `GET /api/private/inventory/:steamId`

Skin metadata belongs in item definitions through `properties` and `color_data`;
per-player ownership belongs in `user_inventory` through
`/api/private/add-inventory-item`.

```json
{ "steam_id": "76561198000000000", "amount": 25, "reason": "legacy_csgo_match_win" }
```
