# Caddy with the rate-limit module (the stock image does not include one).
# Used by docker-compose.prod.yml; built once, then cached.
FROM caddy:2-builder AS build
RUN xcaddy build --with github.com/mholt/caddy-ratelimit

FROM caddy:2-alpine
COPY --from=build /usr/bin/caddy /usr/bin/caddy
