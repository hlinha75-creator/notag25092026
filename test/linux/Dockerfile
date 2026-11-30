FROM node:22-bookworm-slim
WORKDIR /notag
COPY package.json package-lock.json ./
RUN npm ci --engine-strict --no-audit --no-fund
COPY . .
ENV NODE_ENV=test
USER node
CMD ["npm", "test"]
