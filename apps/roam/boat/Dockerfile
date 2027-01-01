FROM node:24-bookworm
RUN npm install --prefix /runtime --ignore-scripts --no-audit --no-fund node-linux-x64@26.15.1
ENV PATH="/runtime/node_modules/node-linux-x64/bin:${PATH}" PORT=8080
WORKDIR /app
RUN curl --retry 3 -fsSL https://codeload.github.com/earendil-works/pi/tar.gz/1b2b86ba26ee0624c9538c14824562798e45b07b -o /tmp/base.tgz && \
    echo "d850dc04d71ad6e4ef736527c8ee19cf1505830fea4df59c46a65a947000783b  /tmp/base.tgz" | sha256sum -c - && \
    tar -xf /tmp/base.tgz --strip-components=1 && rm /tmp/base.tgz
RUN node -v && npm ci --ignore-scripts --no-audit --no-fund
RUN npm run hydrate:model-data && npm run build:offline
COPY source/ ./
CMD ["node", "--conditions=source", "apps/roam/boat/hub.mjs"]
