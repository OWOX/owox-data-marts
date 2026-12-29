# Pinned to a specific patch: the floating `node:22-slim` tag shipped Node 22.23.0,
# whose http.Agent regression (https://github.com/nodejs/node/issues/63989) broke node-fetch@2/gaxios@6 with
# "Premature close", taking down C2C auth. Fixed in 22.23.1; check every bump against that issue.
FROM node:22.23.4-slim
ARG version=unknown

# Installed from tarballs packed by tools/pack-owox-image-packages.mjs instead of
# from the registry. npm can take upwards of fifteen minutes to serve a freshly
# published @owox/backend, and the build has no reason to wait for it. Third-party
# dependencies still resolve from npm as usual.
# ONNXRUNTIME_NODE_INSTALL=skip: search runs on the CPU, so the CUDA files from nuget.org are not needed.
WORKDIR /opt/owox
COPY docker-packages/image-package.json ./package.json
COPY docker-packages/*.tgz ./packages/
RUN npm install -g npm@11.21.0 --no-audit --no-fund \
  && ONNXRUNTIME_NODE_INSTALL=skip npm install --omit=dev --no-audit --no-fund \
  && ln -s /opt/owox/node_modules/.bin/owox /usr/local/bin/owox \
  && installed="$(node -p "require('/opt/owox/node_modules/owox/package.json').version")" \
  && { [ "$version" = "unknown" ] || [ "$installed" = "$version" ] || \
       { echo "tarballs ship owox@$installed but this image is tagged $version"; exit 1; }; } \
  && owox --version \
  && rm -rf ./packages \
  && npm cache clean --force \
  && rm -rf /root/.npm

LABEL org.opencontainers.image.version=$version

# The previous image set no WORKDIR, so the server ran with cwd=/. `.env`, the
# `-e` flag and a relative SQLITE_DB_PATH all resolve against cwd, so installing
# under /opt/owox must not move where the process starts.
WORKDIR /

ENV NODE_OPTIONS="--no-deprecation"
# Published ports reach the container's own interface, not its loopback; `-p` decides who can connect.
ENV HOST=0.0.0.0
ENTRYPOINT ["owox"]
CMD ["serve"]
