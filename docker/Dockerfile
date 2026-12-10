# Dev container for local Pi tests (Phase 0 onwards).
# Pi has no permission prompts and its extensions run with full access, so Pi runs ONLY in here,
# never on the Windows host. Keys come in at run time with --env-file .env; they are never baked in.
FROM node:22-bookworm-slim

ARG PI_VERSION=1.8.0

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates python3 jq \
 && rm -rf /var/lib/apt/lists/*

# Same install command Harbor 0.28.0's built-in pi agent uses, pinned to our version.
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent@${PI_VERSION}

# Run as a non-root user; /work is the mounted project scratch space.
RUN useradd -m dev && mkdir -p /work && chown dev:dev /work
USER dev
WORKDIR /work

CMD ["bash"]
