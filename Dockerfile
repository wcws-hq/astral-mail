# syntax=docker/dockerfile:1

# ---- builder: install everything, compile the server ----
FROM node:24-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY server ./server
RUN npm run build

# ---- runner: production dependencies, compiled server and static web files only ----
FROM node:24-alpine AS runner
ENV NODE_ENV=production \
    NODE_OPTIONS=--max-old-space-size=384
WORKDIR /app
RUN apk add --no-cache tini && rm -rf /var/cache/apk/*
COPY --chown=node:node package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --chown=node:node --from=builder /app/dist ./dist
COPY --chown=node:node web ./web
# Passkeys and the scheduled send queue (both optional) keep their files here. The directory is empty and owned by the non-root user; mount a volume on it.
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
VOLUME /data
# Signature pictures (see "Signature images" in docs/reference.md) are kept on the same volume. Set SIGNATURE_IMAGE_PATH to an empty value to turn uploads off.
ENV SIGNATURE_IMAGE_PATH=/data/signature-images
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/server/index.js"]
