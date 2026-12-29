FROM node:24-alpine

WORKDIR /app
COPY package.json server.js db.js db-supabase.js importer.js supabase-schema.sql ./
COPY public ./public

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3033

EXPOSE 3033

CMD ["node", "server.js"]
