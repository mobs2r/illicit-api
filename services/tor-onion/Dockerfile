# Illicit onion gateway: one Tor process publishing a v3 onion address per
# site, with Caddy forwarding each address to that site's Railway service over
# private networking. See README.md.
FROM caddy:2.8.4-alpine
RUN apk add --no-cache tor su-exec
COPY entrypoint.sh /usr/local/bin/onion-gateway
RUN chmod 755 /usr/local/bin/onion-gateway
ENTRYPOINT ["/usr/local/bin/onion-gateway"]
