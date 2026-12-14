#!/bin/sh
# Renderer entrypoint: start the loopback forwarder(s), then exec the renderer service.
# The print view (frontend-print) shares this container's network namespace, so Chrome opens
# http://127.0.0.1:3000/print/<id> (loopback: CSP "upgrade-insecure-requests" does not apply).
# frontend-print's own server-side calls go to http://127.0.0.1:4000 (its baked NEXT_PUBLIC_API_URL and
# API_INTERNAL_URL); deploy/docker/print-proxy.cjs forwards that loopback port to the API under test
# (PRINT_PROXY_TARGET, e.g. api-pool:4000). Restarted if it exits.
set -eu
if [ -n "${PRINT_PROXY_TARGET:-}" ]; then
  ( while :; do node /usr/local/lib/print-proxy.cjs || true; sleep 2; done ) &
fi
exec "$@"
