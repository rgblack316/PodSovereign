# PodSovereign app image. Built by docker compose (see ../docker-compose.yml).
# whisper.cpp, built here so transcripts can be made on this server (Settings → Audio processing).
# Built for the machine doing the build, which is the machine that runs it.
FROM node:22-slim AS whisper
ARG WHISPER_CPP_REF=v1.9.6
RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake git ca-certificates \
 && git clone --depth 1 --branch ${WHISPER_CPP_REF} https://github.com/ggml-org/whisper.cpp /whisper \
 && cd /whisper \
 && cmake -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF \
 && cmake --build build -j"$(nproc)" --target whisper-cli

FROM node:22-slim

ENV NODE_ENV=production \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false

# ffmpeg for processing audio (libgomp1 is what whisper-cli needs to run) on this server (Settings → Audio processing).
# pg_dump for backups from the admin panel. Version 16 matches the database (postgres:16 in docker-compose.yml);
# Debian's own client is older and refuses to dump a newer server, so it comes from the PostgreSQL repository.
# (Slim images leave out the man-page folders, and the client's install step fails without them.)
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl ffmpeg libgomp1 \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && . /etc/os-release \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && mkdir -p /usr/share/man/man1 /usr/share/man/man7 \
 && apt-get install -y --no-install-recommends postgresql-client-16 \
 && apt-get purge -y curl && apt-get autoremove -y \
 && rm -rf /var/lib/apt/lists/*

COPY --from=whisper /whisper/build/bin/whisper-cli /usr/local/bin/whisper-cli

WORKDIR /app

# Dependencies first, so code changes don't reinstall them.
COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

COPY tsconfig.json ./
COPY src ./src
COPY web ./web

# Media and uploaded logos live in /data (mounted from the host).
RUN mkdir -p /data/media /data/site /data/whisper && chown -R node:node /data
USER node

ARG FEEDHOST_VERSION=dev
ENV FEEDHOST_VERSION=${FEEDHOST_VERSION} \
    HOST=0.0.0.0 \
    PORT=8080 \
    MEDIA_DIR=/data/media \
    SITE_DIR=/data/site

EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "--import", "tsx", "src/server.ts"]
