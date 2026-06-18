# Garry's Lock bridge

This addon displays the authoritative Locked Launch timer from CrabCoin API and
forwards a small set of Garry's Mod events. The API remains the source of truth;
the addon never receives Chaster OAuth credentials.

1. Copy the `garrys_lock` folder into `garrysmod/addons/`.
2. Start a Garry's Mod Locked Launch session from the web widget.
3. Put the returned session ID and bridge token in the server launch command:

```text
+garrys_lock_api "https://your-api.example" +garrys_lock_session "SESSION_ID" +garrys_lock_token "BRIDGE_TOKEN"
```

The bridge token is shown once when a session starts. Treat it like a temporary
server password. A new token is generated for every session.
