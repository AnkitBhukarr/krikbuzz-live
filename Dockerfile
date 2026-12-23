# The server image. Railway builds this from the repository; it also runs anywhere with Docker.
FROM node:24-slim
WORKDIR /app

# The packages first, so a change to our code doesn't install them again.
# The build tools are dev dependencies, so they are asked for.
COPY package.json package-lock.json ./
RUN npm ci --include=dev

COPY . .
RUN npm run build

ENV NODE_ENV=production
# The server writes no files with a DATABASE_URL, so it doesn't need to run as root.
USER node
# The host says which port to use in PORT. Without it, the server uses 8080.
EXPOSE 8080
CMD ["node", "server/index.ts"]
