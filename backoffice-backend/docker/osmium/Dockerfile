# syntax=docker/dockerfile:1
FROM debian:13-slim@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2 AS runtime
WORKDIR /data
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends osmium-tool=1.18.0-1
RUN chown 65534:65534 /data
LABEL org.opencontainers.image.description="Local OpenStreetMap road-data preparation with Osmium Tool"
USER 65534:65534
ENTRYPOINT ["osmium"]
CMD ["--version"]
