# Microsoft dev tunnel CLI (no official image exists), plus socat to forward
# the tunnel to the bridge, which runs in another container or on the host.
FROM debian:bookworm-slim
ARG TARGETARCH
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl libicu72 socat \
 && rm -rf /var/lib/apt/lists/* \
 && case "$TARGETARCH" in arm64) arch=arm64 ;; *) arch=x64 ;; esac \
 && curl -fsSL "https://aka.ms/TunnelsCliDownload/linux-$arch" -o /usr/local/bin/devtunnel \
 && chmod +x /usr/local/bin/devtunnel \
 && useradd -m -u 1000 tunnel
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
USER tunnel
WORKDIR /home/tunnel
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
