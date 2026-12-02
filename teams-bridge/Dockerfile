FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
# The state volume takes this folder's owner when Docker creates it.
RUN mkdir -p /app/state && chown node:node /app/state
USER node
ENV STATE_FILE=/app/state/state.json PORT=3978
EXPOSE 3978
CMD ["node", "src/index.js"]
