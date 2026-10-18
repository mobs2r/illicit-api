# Build from the repository root:
#   docker build -f services/tf2-demo-parser/Dockerfile -t peen-fortress-parser .
FROM rust:1.91-bookworm AS parser
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates pkg-config \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY services/tf2-demo-parser/rust/Cargo.toml services/tf2-demo-parser/rust/Cargo.lock ./
COPY services/tf2-demo-parser/rust/src ./src
ENV CARGO_NET_GIT_FETCH_WITH_CLI=true
RUN cargo build --release --locked

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=parser /build/target/release/peen-fortress-parse /usr/local/bin/peen-fortress-parse
WORKDIR /app
COPY services/tf2-demo-parser/package.json services/tf2-demo-parser/server.js services/tf2-demo-parser/parse.js ./
COPY support/tf2/summary.js support/tf2/logs-tf.js support/tf2/steam-id.js ./vendor/
ENV NODE_ENV=production
ENV TF2_DEMO_PARSER_BIN=/usr/local/bin/peen-fortress-parse
EXPOSE 3000
USER node
CMD ["node", "server.js"]
