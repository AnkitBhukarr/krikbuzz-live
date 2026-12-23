# The Hugging Face Space runs this file. The Space holds only this file and README.md: it
# downloads the app from GitHub when it builds. To deploy a new push, use "Factory rebuild"
# in the Space's settings.
FROM node:24-slim
WORKDIR /app

# Docker downloads this again on every build, and reuses the steps below only if it is unchanged.
ADD https://github.com/AnkitBhukarr/krikbuzz-live/archive/refs/heads/feat/auth.tar.gz /tmp/app.tar.gz
RUN tar -xzf /tmp/app.tar.gz --strip-components=1 && rm /tmp/app.tar.gz

# The build tools are dev dependencies, so they are asked for.
RUN npm ci --include=dev && npm run build

ENV NODE_ENV=production
# Hugging Face runs the app as user 1000, which is "node" in this image.
USER node
EXPOSE 8080
CMD ["node", "server/index.ts"]
