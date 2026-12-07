FROM node:22-bookworm-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    NODE_ENV=production \
    PORT=3000

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-pip \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack enable \
    && corepack prepare pnpm@11.0.0 --activate \
    && pnpm install --frozen-lockfile --prod

COPY ml/requirements.txt ./ml/requirements.txt
RUN python3 -m pip install --break-system-packages --no-cache-dir -r ml/requirements.txt

COPY . .

EXPOSE 3000
CMD ["node", "server.js"]
