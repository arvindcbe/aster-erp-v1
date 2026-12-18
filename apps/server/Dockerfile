# syntax=docker/dockerfile:1.7
FROM node:24-bookworm-slim AS builder

ARG TYPST_VERSION=0.13.1
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates xz-utils \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable && corepack prepare pnpm@9.15.0 --activate

# Bundle Typst CLI binary for Phase 1 PDF rendering (DC, Invoices, ERPMET certificates, labels)
RUN ARCH=$(uname -m) \
  && if [ "$ARCH" = "x86_64" ]; then TARGET="x86_64-unknown-linux-musl"; \
     elif [ "$ARCH" = "aarch64" ]; then TARGET="aarch64-unknown-linux-musl"; \
     else echo "Unsupported arch: $ARCH" && exit 1; fi \
  && curl -fsSL "https://github.com/typst/typst/releases/download/v${TYPST_VERSION}/typst-${TARGET}.tar.xz" -o /tmp/typst.tar.xz \
  && tar -xJf /tmp/typst.tar.xz -C /tmp \
  && mv "/tmp/typst-${TARGET}/typst" /usr/local/bin/typst \
  && chmod +x /usr/local/bin/typst \
  && rm -rf /tmp/typst*
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
WORKDIR /app
COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/ui/package.json packages/ui/
COPY packages/modules/identity/package.json packages/modules/identity/
COPY packages/modules/tenancy/package.json packages/modules/tenancy/
COPY packages/modules/files/package.json packages/modules/files/
COPY packages/plugins/storage-fs/package.json packages/plugins/storage-fs/
COPY packages/plugins/storage-s3/package.json packages/plugins/storage-s3/

RUN pnpm install --no-frozen-lockfile

COPY . .
RUN pnpm build

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY --from=builder /usr/local/bin/typst /usr/local/bin/typst
COPY --from=builder /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps/server ./apps/server
COPY --from=builder /app/apps/web/dist ./apps/web/dist

ENV WEB_DIST_DIR=/app/apps/web/dist
ENV PORT=3000

RUN mkdir -p /var/lib/aster/files && chown -R node:node /var/lib/aster/files
USER node

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "apps/server/dist/index.js"]
