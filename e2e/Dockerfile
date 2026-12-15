# E2E image: a real Zotero under Xvfb (virtual X server, no display needed),
# plus Node for the mock LLM server and the fixture PDF.
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates libnss3-tools openssl curl xz-utils bzip2 xvfb xauth \
      libgtk-3-0 libegl1 libdbus-glib-1-2 libasound2 libx11-xcb1 libxtst6 libpci3 fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*

ARG ZOTERO_VERSION=10.0.6
# Zotero 7 ships as .tar.bz2, Zotero 8+ as .tar.xz.
# Beta and dev builds (e.g. 11.0-beta.11+301205bfe) live in their own channel, "+" URL-encoded.
RUN channel=release; case "$ZOTERO_VERSION" in *-beta*) channel=beta;; *-dev*) channel=dev;; esac \
 && v=$(echo "$ZOTERO_VERSION" | sed 's/+/%2B/g') \
 && base="https://download.zotero.org/client/$channel/$v/Zotero-${v}_linux-x86_64" \
 && (curl -fsSL "$base.tar.xz" | tar -xJ -C /opt || curl -fsSL "$base.tar.bz2" | tar -xj -C /opt) \
 && mv /opt/Zotero_linux-x86_64 /opt/zotero

# In-house CAs (e2e/certs/*.crt, e.g. ILS_GuM for ollama.ils.local): system store for curl/Node;
# Zotero has its own NSS store, run-in-container.sh adds them to the test profile.
COPY certs/ /usr/local/share/ca-certificates/inhouse/
RUN update-ca-certificates
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt

COPY make-pdf.mjs mock-llm.mjs run-in-container.sh /e2e/
RUN node /e2e/make-pdf.mjs /fixtures && chmod +x /e2e/run-in-container.sh

ENTRYPOINT ["/e2e/run-in-container.sh"]
