ARG NODE_IMAGE=node:24.24.0-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7
FROM ${NODE_IMAGE} AS node-runtime

FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS app-files
WORKDIR /release
COPY package.json LICENSE THIRD_PARTY_NOTICES.md ./
COPY src ./src
COPY public ./public
COPY scripts/healthcheck.js ./scripts/
RUN find /release -type d -exec chmod 0755 {} + \
    && find /release -type f -exec chmod 0644 {} +

FROM gcr.io/distroless/cc-debian13:nonroot@sha256:147226966a55b5d45e282d5c504872f2b0abcc2ef2a3a7eba44f8e175f872bdd
COPY --from=node-runtime --chown=0:0 --chmod=0755 /usr/local/bin/node /usr/local/bin/node
COPY --from=node-runtime --chown=0:0 --chmod=0644 /usr/local/LICENSE /usr/local/LICENSE
WORKDIR /opt/dhcp-monitor
COPY --from=app-files --chown=0:0 /release/ ./
USER 10001:10001
EXPOSE 3005
ENTRYPOINT ["node", "src/cli.js"]
CMD ["serve", "--config", "/etc/dhcp-monitor/config.json"]
