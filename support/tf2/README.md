# TF2 match automation design

TF2 cannot use the CS2 resolver. Valve exposes no TF2 equivalent of a CS2 match sharing code plus Game Coordinator replay URL, so official Casual and Competitive demos cannot be fetched reliably by a web server from a Steam account alone.

The implementation is split into two sources:

1. `demos-tf.js` discovers public SourceTV demos for the linked SteamID64 through `api.demos.tf`, validates the download host, then requires the same SteamID64 in the full player list. This covers many serveme.tf and community competitive matches without installing anything. A listing timestamp is an upload time, not trusted proof of when the match began; the parsed demo header/timeline must still fall inside the active extension session before automatic Chaster actions are allowed.
2. `illicit-auto-record.cfg` uses TF2's built-in `ds_enable 2` recorder for matches absent from demos.tf. A future signed local companion should watch `tf/demos/illicit`, wait until a file stops changing and TF2 releases it, hash it, and upload it through a one-time paired device credential. It must never collect Steam passwords, Steam cookies, or Chaster tokens. Omerta should issue the device credential to the already authenticated wearer and bind it to their SteamID64.

The backend parser should run the Rust `tf-demo-parser` in a disposable worker, require the linked SteamID64 in the demo roster, record the demo SHA-256 for idempotency, and preserve the parsed judgement before applying anything. Community SourceTV demos can be strong evidence of participation. Local POV demos are user-controlled evidence, so relief should require manual approval by default; automatic penalties may be enabled explicitly by the extension configuration.

Recommended delivery order:

- Poll demos.tf by monotonically increasing demo ID for active TF2 extension sessions.
- Add a TF2 parser worker and game-specific consequence rules.
- Add device pairing and streaming upload with replay protection, byte limits, and stable-file detection.
- Package the companion for Windows and Steam Deck. Keep the cfg-only/manual upload path as the fallback.
