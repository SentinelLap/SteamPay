# syntax=docker/dockerfile:1

FROM node:22-alpine AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /app

# --- Dependencies ---
FROM base AS deps
COPY package.json pnpm-lock.yaml* pnpm-workspace.yaml* ./
# The root `postinstall` runs `prisma generate`, so the schema must be here.
COPY prisma ./prisma
RUN pnpm install --frozen-lockfile=false

# --- Build ---
FROM deps AS build
COPY . .
RUN pnpm build

# --- Runtime ---
FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/package.json ./package.json
EXPOSE 4200
CMD ["node", "dist/main"]
