FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
COPY prisma ./prisma/

RUN npm ci

RUN npx prisma generate

COPY tsconfig.json ./
COPY src ./src/

RUN npm run build

ENV NODE_ENV=production

EXPOSE 3333

# exec: o node vira o processo principal e recebe o sinal do "docker stop".
CMD ["sh", "-c", "node prisma/deploy.mjs && exec node dist/server.js"]
