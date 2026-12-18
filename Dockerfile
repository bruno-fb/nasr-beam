# NASR Explorer — Node 22 on Debian slim (glibc, so better-sqlite3 uses prebuilt binaries)
FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production PORT=3000

COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

COPY . .
# Bundled ILS cycle, loaded automatically on first start (see docker-entrypoint.sh)
RUN mkdir -p /app/seed && cp -r data/raw/. /app/seed/ && rm -rf data/raw \
 && chmod +x docker-entrypoint.sh && chown -R node:node /app
USER node

EXPOSE 3000
VOLUME ["/app/data", "/app/datasets"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD node -e "fetch('http://localhost:'+process.env.PORT+'/api/datasets').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["./docker-entrypoint.sh"]
