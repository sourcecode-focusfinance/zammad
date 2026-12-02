FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
USER node
ENV STATE_FILE=/app/state/state.json PORT=3978
EXPOSE 3978
CMD ["node", "src/index.js"]
