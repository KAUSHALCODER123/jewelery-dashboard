# The hosted app: the built site plus the server. Build from the repository root.
FROM node:24-slim AS site
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build:cloud

FROM node:24-slim
# Bills are dated in India's time, which needs the time zone files.
RUN apt-get update && apt-get install -y --no-install-recommends tzdata && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production TZ=Asia/Kolkata DATA_DIR=/data
WORKDIR /app/cloud
COPY cloud/package.json cloud/package-lock.json ./
RUN npm ci --omit=dev
WORKDIR /app
COPY package.json ./
COPY electron ./electron
COPY cloud/*.cjs ./cloud/
COPY --from=site /app/dist-cloud ./dist-cloud
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 8080
WORKDIR /app/cloud
HEALTHCHECK CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server.cjs"]
