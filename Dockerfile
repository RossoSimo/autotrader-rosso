FROM oven/bun:1.4.4

RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
RUN mkdir -p state logs /home/bun/.claude && chown -R bun:bun /app /home/bun

USER bun
# The image is rebuilt on every deploy, so Claude Code updates there and never in place.
ENV HOME=/home/bun \
    PATH=/home/bun/.local/bin:$PATH \
    CLAUDE_CONFIG_DIR=/home/bun/.claude \
    DISABLE_AUTOUPDATER=1
RUN curl -fsSL https://claude.ai/install.sh | bash && claude --version

# Zero dependencies: there is nothing to install, only the sources to copy.
COPY --chown=bun:bun package.json tsconfig.json ./
COPY --chown=bun:bun src ./src
COPY --chown=bun:bun dashboard ./dashboard

CMD ["bun", "src/cli.ts", "schedule"]
