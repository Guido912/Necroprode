FROM node:22-alpine AS build

WORKDIR /app

RUN apk add --no-cache python3 make g++
COPY package*.json ./
RUN npm ci --omit=dev && \
    npm rebuild bcrypt --build-from-source

FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node . .

EXPOSE 3000

USER node

CMD ["npm", "start"]
