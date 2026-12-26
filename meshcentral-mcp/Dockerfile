FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

# Only Node, its shared libraries and the application. No package manager or shell at runtime.
FROM scratch
COPY --from=build /lib/ld-musl-*.so.1 /lib/libc.musl-*.so.1 /lib/
COPY --from=build /usr/lib/libatomic.so.1* /usr/lib/libstdc++.so.6* /usr/lib/libgcc_s.so.1 /usr/lib/
COPY --from=build /usr/local/bin/node /usr/local/bin/node
ENV PATH=/usr/local/bin HOME=/tmp
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY package.json ./
COPY src/ ./src/
USER 1000:1000
ENTRYPOINT ["node", "src/backend.js"]
