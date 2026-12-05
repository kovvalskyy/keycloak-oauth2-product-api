FROM nginx/nginx-unprivileged:1.30.8-alpine
ARG BUILD_DATE=unknown
ARG VERSION=v1

LABEL org.opencontainers.image.created="${BUILD_DATE}" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.title="aw-oauth-nginx"

COPY html/ /usr/share/nginx/html/

USER 101

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/nginx-health || exit 1
