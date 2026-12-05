FROM node:22.14.0-alpine AS base
WORKDIR /app

# Install workspace dependencies using committed lockfile
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
RUN npm ci --workspace=@medibook/api --include-workspace-root

FROM base AS build
COPY apps/api ./apps/api
COPY db ./db
RUN npm run build -w apps/api

FROM node:22.14.0-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=base /app/node_modules ./node_modules
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/db ./db
COPY package.json ./package.json

USER node
EXPOSE 4000
CMD ["node", "apps/api/dist/server.js"]
