FROM node:20-bullseye AS base

# Install dependencies only when needed
FROM base AS deps
WORKDIR /app

# Install pnpm and dependencies
RUN npm install -g pnpm@9.15.4
COPY packages/system-tests/package.json ./packages/system-tests/package.json
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

FROM base AS runner
RUN apt-get update \
 && apt-get install -y chromium \
    fonts-ipafont-gothic fonts-wqy-zenhei fonts-thai-tlwg fonts-kacst fonts-freefont-ttf libxss1 \
    --no-install-recommends \
 && rm -rf /var/lib/apt/lists/*

# Install Playwright browsers
RUN npx playwright install --with-deps chromium

WORKDIR /app/packages/system-tests

USER node

COPY --from=deps --chown=node /app/packages ../
COPY --from=deps --chown=node /app/node_modules ../../node_modules
COPY --from=deps --chown=node /app/pnpm-lock.yaml /app/package.json ../../
COPY --from=deps --chown=node /app/pnpm-workspace.yaml ../../

WORKDIR /app

COPY --chown=node packages/system-tests ./packages/system-tests
COPY --chown=node packages/tsconfig.base.json ./packages/tsconfig.base.json

WORKDIR /app/packages/system-tests
