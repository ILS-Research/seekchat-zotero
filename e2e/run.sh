#!/usr/bin/env bash
# E2E tests: builds the E2E variant of SeekChat (in the build container), then
# runs it in a real Zotero under Xvfb against a mock LLM. Headless, Docker only.
# Output (results.json, zotero.log, screenshots) lands in e2e/out/.
set -euo pipefail
cd "$(dirname "$0")/.."

# ZOTERO_VERSION: default = current release; "all" = newest build of every major (7 … current), one run each;
# "beta" / "dev" = the newest build of that channel (e.g. 11.0-beta.11+301205bfe, the next major before its release).
if [ "${ZOTERO_VERSION:-}" = all ]; then
  rc=0
  for v in $(e2e/zotero-versions.sh); do ZOTERO_VERSION=$v "$0" "$@" || rc=1; done
  exit $rc
fi
if [ "${ZOTERO_VERSION:-}" = beta ] || [ "${ZOTERO_VERSION:-}" = dev ]; then
  ZOTERO_VERSION=$(curl -fsSI "https://www.zotero.org/download/client/dl?channel=$ZOTERO_VERSION&platform=linux-x86_64" \
    | tr -d '\r' | sed -n 's#^[Ll]ocation:.*/\(beta\|dev\)/\([^/]*\)/.*#\2#p' | head -1 | sed 's/%2B/+/g')
  [ -n "$ZOTERO_VERSION" ] || { echo "cannot find the current Zotero beta/dev build" >&2; exit 1; }
fi
ZOTERO_VERSION=${ZOTERO_VERSION:-$(e2e/zotero-versions.sh latest)}

# Full output of every run goes to logs/e2e.log (line-buffered via tee),
# so a long build can be followed with `tail -f logs/e2e.log`.
mkdir -p logs
exec > >(tee logs/e2e.log) 2>&1
echo "== $(date -Is) $0 $*"

DOCKER=(docker)
if ! docker info >/dev/null 2>&1; then DOCKER=(sudo docker); fi

./build.sh e2e
"${DOCKER[@]}" build --progress=plain ${ZOTERO_VERSION:+--build-arg ZOTERO_VERSION="$ZOTERO_VERSION"} -t seekchat-e2e:latest e2e/
mkdir -p e2e/out test/assets

# Optional live scenarios against a real model server, e.g.
#   E2E_LIVE_URL=https://ollama.ils.local E2E_LIVE_MODEL=qwen3_8_27b_128k:latest ./e2e/run.sh
# (any OpenAI-compatible server: root or /v1 base; E2E_LIVE_API_KEY for servers that need a bearer key).
# E2E_USER_AGENT_TAG=name sets the User-Agent tag "SeekChatZot/<v> (name)" (default "e2e") for the server log.
# Without E2E_LIVE_URL they are skipped.
LIVE=()
# The portal (reverse proxy, certificate signed by the in-house CA) must be reachable by name in the container.
portal_ip=$(getent hosts zotero.ils.local | awk '{print $1; exit}')
[ -n "$portal_ip" ] && LIVE+=(--add-host "zotero.ils.local:$portal_ip" -e E2E_PORTAL=true)
if [ -n "${E2E_LIVE_URL:-}" ]; then
  LIVE=(-e E2E_LIVE_URL -e E2E_LIVE_MODEL -e E2E_LIVE_API_KEY -e E2E_USER_AGENT_TAG)
  # Resolve the host here, in case the container's DNS does not know internal names.
  live_host=$(echo "$E2E_LIVE_URL" | sed -E 's#^[a-z]+://([^/:]+).*#\1#')
  live_ip=$(getent hosts "$live_host" | awk '{print $1; exit}')
  [ -n "$live_ip" ] && LIVE+=(--add-host "$live_host:$live_ip")
fi

# Optional: SeekBook sideloaded as well (live scenario with a real book index), e.g.
#   E2E_SEEKBOOK_XPI=../seekbook-zotero_src/dist/seekbook-0.3.3.xpi E2E_LIVE_URL=… ./e2e/run.sh
if [ -n "${E2E_SEEKBOOK_XPI:-}" ]; then
  LIVE+=(-v "$(realpath "$E2E_SEEKBOOK_XPI")":/seekbook.xpi:ro)
fi

# Optional: further real plugins sideloaded (e.g. for the live tool scenarios), space-separated xpi paths:
#   E2E_PLUGINS="../zotero_selfhost_src/data/downloads/zotero-find-online-references/zotero-find-online-references-0.7.37.xpi …"
# Each is mounted as /plugins/<add-on id>.xpi (id read from its manifest here, the image has no unzip).
for xpi in ${E2E_PLUGINS:-}; do
  id=$(python3 -c 'import json,sys,zipfile; m=json.loads(zipfile.ZipFile(sys.argv[1]).read("manifest.json")); a=m.get("applications") or m.get("browser_specific_settings") or {}; print((a.get("zotero") or a.get("gecko") or {})["id"])' "$xpi")
  LIVE+=(-v "$(realpath "$xpi")":"/plugins/$id.xpi":ro)
done

# Real documents of zotero-reference's test set (CC-licensed papers, a thesis …) for the live tool scenarios.
REF_ASSETS=${E2E_REF_ASSETS:-../zotero-reference_src/test/assets}
[ -d "$REF_ASSETS" ] && LIVE+=(-v "$(realpath "$REF_ASSETS")":/refassets:ro)

"${DOCKER[@]}" run --rm -u "$(id -u):$(id -g)" \
  -v "$PWD/dist":/dist:ro -v "$PWD/e2e/out":/out \
  -v "$PWD/test/assets":/assets:ro \
  -e E2E_ONLY="${E2E_ONLY:-}" \
  -e E2E_TIMEOUT="${E2E_TIMEOUT:-$([ -n "${E2E_LIVE_URL:-}" ] && echo 2400 || echo 240)}" \
  "${LIVE[@]}" \
  seekchat-e2e:latest
