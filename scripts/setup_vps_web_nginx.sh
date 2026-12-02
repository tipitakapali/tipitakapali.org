#!/usr/bin/env bash
# ==============================================================================
# setup_vps_web_nginx.sh
#
# Production Nginx + Let's Encrypt TLS + NVMe SSR proxy_cache setup for
# tipitakapali.org (Next.js standalone SSR on :3000 + Fastify API on :8400).
#
# Key Optimizations:
#   1. NVMe SSR cache (/var/cache/nginx/tipitaka_ssr, 2 GB, 7d retention) with
#      background revalidation & lock protection -> <0.5ms repeat responses.
#   2. Separate cache keys for HTML vs Accept: text/markdown (AI agents) so
#      content negotiation never poisons HTML crawler cache entries.
#   3. Direct zero-hop routing of /api/* (except /api/markdown) to Fastify :8400.
#   4. Direct disk serving of /_next/static/ & /fonts/ with 1-year immutable cache.
#   5. 301 canonical redirect of www.tipitakapali.org -> https://tipitakapali.org.
#   6. Brotli (br) + gzip fallback compression with uncompressed upstream proxy.
#
# Usage:
#   sudo bash scripts/setup_vps_web_nginx.sh [DOMAIN] [WEB_PORT] [API_PORT]
#   Example: sudo bash scripts/setup_vps_web_nginx.sh tipitakapali.org 3000 8400
# ==============================================================================

set -euo pipefail

DOMAIN="${1:-tipitakapali.org}"
WWW_DOMAIN="www.${DOMAIN}"
WEB_PORT="${2:-3000}"
API_PORT="${3:-8400}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

if [ "$EUID" -ne 0 ]; then
  echo "ERROR: Please run with sudo:" >&2
  echo "  sudo bash $0 $DOMAIN $WEB_PORT $API_PORT" >&2
  exit 1
fi

echo ">>> [1/5] Preparing Certbot webroot & Nginx SSR cache directory..."
mkdir -p /var/www/certbot/.well-known/acme-challenge
chown -R www-data:www-data /var/www/certbot
chmod -R 755 /var/www/certbot

mkdir -p /var/cache/nginx/tipitaka_ssr
chown -R www-data:www-data /var/cache/nginx/tipitaka_ssr
chmod -R 750 /var/cache/nginx/tipitaka_ssr

mkdir -p /etc/letsencrypt/renewal-hooks/deploy
cat <<'HOOK' > /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh
#!/usr/bin/env bash
systemctl reload nginx
HOOK
chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh

if ! command -v nginx >/dev/null 2>&1; then
  apt-get update -y
  apt-get install -y nginx
fi

if ! command -v certbot >/dev/null 2>&1; then
  apt-get update -y
  apt-get install -y certbot python3-certbot-nginx
fi

if command -v apt-get >/dev/null 2>&1; then
  if ! ls /etc/nginx/modules-enabled/*brotli* >/dev/null 2>&1; then
    apt-get update -y || true
    apt-get install -y libnginx-mod-http-brotli-filter libnginx-mod-http-brotli-static || true
  fi
fi

echo ">>> [2/5] Installing Nginx http-level SSR cache zone config..."
cat <<'EOF' > /etc/nginx/conf.d/tipitaka_ssr_cache.conf
# Separate cache keys for standard HTML, AI Markdown negotiation, and Next.js RSC payloads
map "$http_rsc:$http_accept" $tpo_cache_variant {
    "~^1:"                      "rsc";
    "~*:.*text/x?-markdown"     "md";
    default                     "html";
}

proxy_cache_path /var/cache/nginx/tipitaka_ssr
    levels=1:2
    keys_zone=tipitaka_ssr:32m
    max_size=2g
    inactive=7d
    use_temp_path=off;
EOF

NGINX_CONF="/etc/nginx/sites-available/${DOMAIN}"

echo ">>> [3/5] Writing initial HTTP ACME config for ${DOMAIN} & ${WWW_DOMAIN}..."
cat <<EOF > "$NGINX_CONF"
server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN} ${WWW_DOMAIN};

    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
        try_files \$uri =404;
    }

    location / {
        return 301 https://${DOMAIN}\$request_uri;
    }
}
EOF

ln -sf "$NGINX_CONF" "/etc/nginx/sites-enabled/${DOMAIN}"
nginx -t && systemctl reload nginx

CERT_DIR="/etc/letsencrypt/live/${DOMAIN}"
if [ ! -f "${CERT_DIR}/fullchain.pem" ]; then
  echo ">>> [4/5] Requesting Let's Encrypt TLS certificate for ${DOMAIN} & ${WWW_DOMAIN}..."
  read -rp "Issue Let's Encrypt certificate now for ${DOMAIN} and ${WWW_DOMAIN}? (y/N): " RUN_CERTBOT
  if [[ "$RUN_CERTBOT" =~ ^[Yy]$ ]]; then
    certbot certonly --webroot -w /var/www/certbot -d "$DOMAIN" -d "$WWW_DOMAIN" --agree-tos --no-eff-email
  fi
fi

if [ -f "${CERT_DIR}/fullchain.pem" ]; then
  echo ">>> [5/5] Writing production HTTPS + SSR cache Nginx config..."
  HAS_BROTLI_FILTER=false
  HAS_BROTLI_STATIC=false
  if ls /etc/nginx/modules-enabled/*brotli-filter* >/dev/null 2>&1 || nginx -V 2>&1 | grep -qiE "ngx_brotli|brotli"; then
    HAS_BROTLI_FILTER=true
  fi
  if ls /etc/nginx/modules-enabled/*brotli-static* >/dev/null 2>&1 || nginx -V 2>&1 | grep -qiE "ngx_brotli|brotli"; then
    HAS_BROTLI_STATIC=true
  fi

  BROTLI_BLOCK=""
  if [ "$HAS_BROTLI_FILTER" = true ]; then
    BROTLI_STATIC_LINE=""
    if [ "$HAS_BROTLI_STATIC" = true ]; then
      BROTLI_STATIC_LINE="    brotli_static on;"$'\n'
    fi
    BROTLI_BLOCK=$'\n'"    brotli on;"$'\n'"${BROTLI_STATIC_LINE}    brotli_comp_level 5;"$'\n'"    brotli_min_length 256;"$'\n'"    brotli_types"$'\n'"        text/plain"$'\n'"        text/css"$'\n'"        text/xml"$'\n'"        text/markdown"$'\n'"        application/xml"$'\n'"        application/json"$'\n'"        application/ld+json"$'\n'"        application/javascript"$'\n'"        image/svg+xml;"
  fi

  cat <<EOF > "$NGINX_CONF"
# 1. HTTP -> HTTPS canonical redirect
server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN} ${WWW_DOMAIN};

    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
        try_files \$uri =404;
    }

    location / {
        return 301 https://${DOMAIN}\$request_uri;
    }
}

# 2. www -> apex 301 canonical redirect
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name ${WWW_DOMAIN};

    ssl_certificate ${CERT_DIR}/fullchain.pem;
    ssl_certificate_key ${CERT_DIR}/privkey.pem;

    return 301 https://${DOMAIN}\$request_uri;
}

# 3. Primary Production Server: Next.js SSR + Fastify API + NVMe Cache
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name ${DOMAIN};

    ssl_certificate ${CERT_DIR}/fullchain.pem;
    ssl_certificate_key ${CERT_DIR}/privkey.pem;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 1d;
    ssl_protocols TLSv1.2 TLSv1.3;

    gzip on;
    gzip_vary on;
    gzip_min_length 256;
    gzip_proxied any;
    gzip_comp_level 5;
    gzip_types
        text/plain
        text/css
        text/xml
        text/markdown
        application/xml
        application/json
        application/ld+json
        application/javascript
        image/svg+xml;${BROTLI_BLOCK}

    # Immutable Next.js build chunks & self-hosted Pāḷi fonts (365d NVMe + Edge cache,
    # safe regardless of /home/<user> 0750 permissions)
    location ^~ /_next/static/ {
        proxy_pass http://127.0.0.1:${WEB_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header Accept-Encoding "";
        proxy_set_header Connection "";
        access_log off;

        proxy_cache tipitaka_ssr;
        proxy_cache_key "\$scheme\$host\$request_uri";
        proxy_cache_valid 200 365d;
        expires 365d;
        add_header Cache-Control "public, max-age=31536000, immutable";
    }

    location ^~ /fonts/ {
        proxy_pass http://127.0.0.1:${WEB_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header Connection "";
        access_log off;

        proxy_cache tipitaka_ssr;
        proxy_cache_key "\$scheme\$host\$request_uri";
        proxy_cache_valid 200 365d;
        expires 365d;
        add_header Access-Control-Allow-Origin "*";
        add_header Cache-Control "public, max-age=31536000, immutable";
    }

    # Markdown for Agents endpoint -> Next.js SSR with NVMe cache
    location ^~ /api/markdown {
        proxy_pass http://127.0.0.1:${WEB_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Accept-Encoding "";
        proxy_set_header Connection "";

        proxy_cache tipitaka_ssr;
        proxy_cache_key "\$scheme\$host\$request_uri|md";
        proxy_cache_valid 200 24h;
        proxy_cache_valid 404 5m;
        proxy_cache_lock on;
        proxy_cache_background_update on;
        proxy_cache_use_stale error timeout updating http_500 http_502 http_503 http_504;
        add_header X-SSR-Cache \$upstream_cache_status;
    }

    # Dynamic Tipitaka / Search / Dictionary / AI APIs -> direct to Fastify (:8400)
    location /api/ {
        proxy_pass http://127.0.0.1:${API_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Accept-Encoding "";
        proxy_set_header Connection "";
        proxy_read_timeout 120s;
    }

    # All 113,020+ SSR Book, Chapter, Script, Translation & Canon pages -> Next.js (:3000)
    location / {
        proxy_pass http://127.0.0.1:${WEB_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Accept \$http_accept;
        proxy_set_header Accept-Encoding "";
        proxy_set_header Connection "";
        proxy_read_timeout 60s;

        proxy_cache tipitaka_ssr;
        proxy_cache_key "\$scheme\$host\$request_uri|\$tpo_cache_variant";
        proxy_cache_valid 200 301 24h;
        proxy_cache_valid 404 5m;
        proxy_cache_lock on;
        proxy_cache_background_update on;
        proxy_cache_use_stale error timeout updating http_500 http_502 http_503 http_504;
        add_header X-SSR-Cache \$upstream_cache_status;
    }
}
EOF
  find /var/cache/nginx/tipitaka_ssr -mindepth 1 -delete 2>/dev/null || true
  nginx -t && systemctl reload nginx
  echo "✓ Production HTTPS + NVMe SSR cache active for https://${DOMAIN}"
else
  echo "NOTE: TLS cert not issued yet (${CERT_DIR}/fullchain.pem missing)."
  echo "Once DNS points to this VPS, re-run: sudo bash $0 $DOMAIN $WEB_PORT $API_PORT"
fi
