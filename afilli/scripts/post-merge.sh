#!/bin/bash
set -e
pnpm install --frozen-lockfile
pnpm --filter @workspace/api-server exec tsx tools/apply-reading-position.ts
pnpm --filter @workspace/api-server exec tsx tools/apply-book-community.ts
pnpm --filter @workspace/api-server exec tsx tools/apply-direct-messages.ts
pnpm --filter @workspace/api-server exec tsx tools/apply-gif-library.ts
pnpm --filter db push
