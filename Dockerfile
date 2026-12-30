# Override with a reviewed digest for a reproducible production base image.
ARG NODE_IMAGE=node:26-bookworm-slim@sha256:7aca44a7e957ff8170d0ea1fcfdc4c5828cd31927abd829007d4e5b668ad207e
FROM ${NODE_IMAGE} AS build
WORKDIR /app

COPY package.json bun.lock ./
# Optional BuildKit CA bundle for managed registries. Never disable TLS verification.
RUN --mount=type=secret,id=registry_ca \
    if [ -s /run/secrets/registry_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/registry_ca; fi; \
    npm install --global "$(node -p 'require("./package.json").packageManager')" && \
    bun install ${NODE_EXTRA_CA_CERTS:+--cafile="$NODE_EXTRA_CA_CERTS"} --frozen-lockfile --ignore-scripts

COPY . .
ENV DEPLOY_TARGET=node
RUN bun run prepare && bun run build
# The final image receives production dependencies only, without install hooks.
RUN --mount=type=secret,id=registry_ca \
    if [ -s /run/secrets/registry_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/registry_ca; fi; \
    rm -rf node_modules && bun install ${NODE_EXTRA_CA_CERTS:+--cafile="$NODE_EXTRA_CA_CERTS"} --production --frozen-lockfile --ignore-scripts

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
COPY --from=build --chown=node:node /app/build ./build
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/LICENSE ./LICENSE
USER node
EXPOSE 3000
CMD ["node", "build"]
