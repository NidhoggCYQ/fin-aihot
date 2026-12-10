FROM node:24-slim

WORKDIR /app

# Copy application source (zero external npm build dependencies)
COPY package.json ./
COPY app ./app
COPY data ./data
COPY web ./web

ENV NODE_ENV=production
ENV FINHOT_HOST=0.0.0.0
ENV FINHOT_PORT=3210
ENV FINHOT_DATA_DIR=/app/.local
ENV FINHOT_AUTO_DEMO=1

EXPOSE 3210

VOLUME ["/app/.local"]

CMD ["node", "--no-warnings", "app/server.mjs"]
