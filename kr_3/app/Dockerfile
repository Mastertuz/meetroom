# ---------- Образ приложения MeetRoom 3.0 ----------
# Многоэтапная сборка: в финальный образ попадают только прод-зависимости и исходный код.
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:24-alpine
ARG APP_VERSION=dev
LABEL org.opencontainers.image.title="MeetRoom" \
      org.opencontainers.image.version="${APP_VERSION}"
ENV NODE_ENV=production \
    TZ=Europe/Moscow \
    PORT=3000 \
    DB_FILE=/data/meetroom.db \
    APP_VERSION=${APP_VERSION}
# npm/npx/corepack нужны только при сборке: в рантайме они лишь расширяют поверхность атаки
# (сканер Trivy находил HIGH-уязвимости именно в npm из базового образа, а не в коде приложения)
RUN apk add --no-cache tzdata \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* \
 && mkdir -p /data /backups && chown node:node /data /backups
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY scripts ./scripts
COPY public ./public
COPY docs ./docs
# запуск от непривилегированного пользователя
USER node
VOLUME ["/data"]
EXPOSE 3000
# readiness (а не просто liveness): контейнер считается здоровым, только если БД доступна и миграции применены
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/ready || exit 1
CMD ["node", "src/server.js"]
