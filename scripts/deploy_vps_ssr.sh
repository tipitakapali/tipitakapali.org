#!/usr/bin/env bash
# ==============================================================================
# deploy_vps_ssr.sh
#
# One-command production build, zero-downtime PM2 reload, and live canonical SEO
# verification for TipitakaPali.org (Full VPS Next.js SSR + Fastify API).
#
# Usage:
#   bash scripts/deploy_vps_ssr.sh
#   bash scripts/deploy_vps_ssr.sh --submit-indexnow
# ==============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
SUBMIT_INDEXNOW=false

for arg in "$@"; do
  case "$arg" in
    --submit-indexnow)
      SUBMIT_INDEXNOW=true
      ;;
  esac
done

cd "$ROOT_DIR"

echo ">>> [1/5] Generating full 40-sitemap XML index, robots.txt, llms.txt & site.jsonld..."
python3 generate_seo_ai_metadata.py --public-only

if [ ! -x "node_modules/.bin/next" ]; then
  echo ">>> Installing root Next.js dependencies (first-time VPS setup)..."
  npm ci || npm install
fi

echo ">>> [2/5] Building Next.js standalone SSR bundle (NEXT_PUBLIC_PREFER_VPS_API=true)..."
# Preserve previous immutable JS/CSS chunks for 1 rolling deploy so CDN-cached HTML never hits ChunkLoadError
PREV_CHUNKS_TMP=""
if [ -d ".next/static/chunks" ]; then
  PREV_CHUNKS_TMP="$(mktemp -d)"
  cp -R .next/static/chunks "${PREV_CHUNKS_TMP}/chunks"
fi

NEXT_PUBLIC_PREFER_VPS_API=true NEXT_TELEMETRY_DISABLED=1 npm run build

if [ -n "$PREV_CHUNKS_TMP" ] && [ -d "${PREV_CHUNKS_TMP}/chunks" ]; then
  cp -Rn "${PREV_CHUNKS_TMP}/chunks/." .next/static/chunks/ 2>/dev/null || true
  rm -rf "$PREV_CHUNKS_TMP"
fi

echo ">>> [3/5] Syncing public/ and .next/static/ into .next/standalone/..."
mkdir -p .next/standalone/.next
rm -rf .next/standalone/public .next/standalone/.next/static
cp -R public .next/standalone/public
cp -R .next/static .next/standalone/.next/static

# Clear local Nginx SSR cache so fresh HTML/static pages are served immediately
if [ -d "/var/cache/nginx/tipitaka_ssr" ]; then
  if [ -w "/var/cache/nginx/tipitaka_ssr" ]; then
    find /var/cache/nginx/tipitaka_ssr -mindepth 1 -delete 2>/dev/null || true
  else
    echo ">>> Clearing Nginx SSR cache (/var/cache/nginx/tipitaka_ssr)..."
    sudo find /var/cache/nginx/tipitaka_ssr -mindepth 1 -delete 2>/dev/null || true
  fi
fi

echo ">>> [4/5] Reloading PM2 services (api.tipitakapali.org + web.tipitakapali.org)..."
if command -v pm2 >/dev/null 2>&1; then
  # First-time migration: replace legacy server_api-only PM2 entry cleanly; subsequent runs zero-downtime reload
  if ! pm2 describe web.tipitakapali.org >/dev/null 2>&1; then
    pm2 delete api.tipitakapali.org 2>/dev/null || true
  fi
  pm2 startOrReload ecosystem.vps.config.js --update-env
  pm2 save

  # Wait up to 15s for Next.js SSR on 127.0.0.1:3000
  for _ in $(seq 1 30); do
    if curl -sf http://127.0.0.1:3000/canon >/dev/null 2>&1; then
      break
    fi
    sleep 0.5
  done

  echo ">>> [5/5] Verifying live SSR self-canonicals across sitemap-main & 39 child sitemaps..."
  python3 scripts/verify_sitemap_canonicals.py http://127.0.0.1:3000 --main-limit 35 --sample 20
else
  echo "WARN: pm2 not installed on this machine — build & standalone bundle ready at .next/standalone/server.js"
fi

if [ "$SUBMIT_INDEXNOW" = true ]; then
  echo ">>> Submitting updated book & hub URLs to IndexNow..."
  python3 scripts/submit_indexnow.py --only-books
fi

echo "=============================================================================="
echo " ✓ TipitakaPali.org VPS SSR Deployment Complete!"
echo "=============================================================================="
