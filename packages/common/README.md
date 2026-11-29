# common

Shared TypeScript utilities and types used across the monorepo.

## Usage

```typescript
import { logger } from '@ice-nine/common';

// Structured logging: fixed text + variable data in meta object
logger.info('User created', { userId: '123', email: 'user@example.com' });
logger.error('Failed to process', { error: err.message, jobId });
```

## What's Included

- **logger.ts** — Structured JSON logger with `LOG_LEVEL` env var support. Outputs `{ level, message, timestamp, data: {...} }` format.

## Adding Utilities

1. Create your file in `src/`
2. Export from `src/index.ts`

Keep this package lightweight — no heavy dependencies. Pure TypeScript utilities only.

## Scripts

| Command | Description |
|---------|-------------|
| `pnpm build` | Compile TypeScript |
| `pnpm clean` | Remove dist/ |
