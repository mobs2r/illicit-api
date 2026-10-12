#!/bin/sh
# Builds torrc and a Caddyfile from ONION_TARGETS, then runs both.
#
#   ONION_TARGETS="omerta=omerta.railway.internal:8080 codcity=codcity.railway.internal:8080"
#
# Each name gets its own hidden-service key in $TOR_DATA_DIR/<name>. Keep that
# directory on a Railway volume: the key IS the .onion address, so losing it
# means a new address.
set -eu

DATA="${TOR_DATA_DIR:-/var/lib/tor}"
TARGETS="${ONION_TARGETS:-}"
if [ -z "$TARGETS" ]; then
  echo "onion-gateway: set ONION_TARGETS, e.g. omerta=omerta.railway.internal:8080" >&2
  exit 1
fi

mkdir -p "$DATA/state" /etc/onion
TORRC=/etc/onion/torrc
CADDYFILE=/etc/onion/Caddyfile
printf 'DataDirectory %s/state\nSocksPort 0\nLog notice stdout\n' "$DATA" > "$TORRC"
# Caddy listens on loopback only; Tor is the only way in.
printf '{\n\tadmin off\n\tauto_https off\n\tpersist_config off\n}\n' > "$CADDYFILE"

port=18080
for target in $TARGETS; do
  case "$target" in *=*) ;; *) echo "onion-gateway: '$target' must be name=host:port" >&2; exit 1 ;; esac
  name="${target%%=*}"
  upstream="${target#*=}"
  case "$name" in ''|*[!a-z0-9-]*) echo "onion-gateway: bad name '$name' (use a-z, 0-9, -)" >&2; exit 1 ;; esac
  case "$upstream" in ''|*[!A-Za-z0-9.:_\[\]-]*|*=*) echo "onion-gateway: bad upstream for $name" >&2; exit 1 ;; esac
  mkdir -p "$DATA/$name"
  printf 'HiddenServiceDir %s/%s\nHiddenServicePort 80 127.0.0.1:%s\n' "$DATA" "$name" "$port" >> "$TORRC"
  # Tor visitors are in a secure context (Tor Browser treats .onion as one), so
  # the apps are told https: secure cookies are set and nothing redirects.
  cat >> "$CADDYFILE" <<CADDY
http://:$port {
	bind 127.0.0.1
	reverse_proxy $upstream {
		header_up X-Forwarded-Proto https
	}
}
CADDY
  port=$((port + 1))
done

chown -R tor "$DATA" /data /config 2>/dev/null || chown -R tor "$DATA"
chmod -R go-rwx "$DATA"

su-exec tor caddy run --config "$CADDYFILE" --adapter caddyfile &

# Print each address once Tor has written it, so it shows in the Railway logs.
(
  for name in $(for t in $TARGETS; do echo "${t%%=*}"; done); do
    tries=0
    while [ ! -s "$DATA/$name/hostname" ] && [ $tries -lt 60 ]; do sleep 1; tries=$((tries + 1)); done
    [ -s "$DATA/$name/hostname" ] && echo "onion-gateway: $name -> http://$(cat "$DATA/$name/hostname")"
  done
) &

exec su-exec tor tor -f "$TORRC"
