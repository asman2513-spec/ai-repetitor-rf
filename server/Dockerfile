FROM node:24-alpine
RUN apk add --no-cache poppler-utils python3 py3-pillow bubblewrap
WORKDIR /app
COPY *.mjs package.json plans.json *.py ./
COPY migrations/ ./migrations/
RUN mkdir -p /data && chown -R node:node /app /data
ENV NODE_ENV=production
ENV PORT=8787 HOST=0.0.0.0
ENV DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 8787
USER node
CMD ["node", "--disable-warning=ExperimentalWarning", "index.mjs"]
