# ---------- Образ приложения MeetRoom ----------
# Многоэтапная сборка: в финальный образ попадают только прод-зависимости.
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:24-alpine
ENV NODE_ENV=production \
    TZ=Europe/Moscow \
    PORT=3000 \
    DB_FILE=/data/meetroom.db
RUN apk add --no-cache tzdata \
 && mkdir -p /data && chown node:node /data
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY public ./public
COPY docs ./docs
# запуск от непривилегированного пользователя
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "src/server.js"]
