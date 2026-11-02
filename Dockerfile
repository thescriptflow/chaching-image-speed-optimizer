# Production image (used by Railway via railway.json). Debian slim so sharp's
# prebuilt linux-x64 binaries and Prisma's OpenSSL engine just work.
FROM node:22-bookworm-slim AS build
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json* ./
# All deps (vite/typescript are devDependencies and are needed to build).
RUN npm ci
COPY . .
RUN npx prisma generate && npm run build && npm prune --omit=dev && npm cache clean --force

FROM node:22-bookworm-slim
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app /app
EXPOSE 3000
# Applies pending Prisma migrations, then serves on $PORT (Railway sets it).
CMD ["npm", "run", "docker-start"]
