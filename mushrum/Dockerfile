FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY certs ./certs
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "src/server.js"]
