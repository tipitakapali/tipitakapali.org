# Complete Guide: Setting Up TipitakaPali.org on a New Ubuntu VPS

This guide walks through provisioning and migrating the full **TipitakaPali.org** production stack onto a brand-new Ubuntu VPS:

- **Next.js standalone SSR** (`web.tipitakapali.org` on `127.0.0.1:3000`)
- **Fastify + SQLite API** (`api.tipitakapali.org` on `0.0.0.0:8400`, 2 PM2 cluster workers)
- **Nginx reverse proxy** with **NVMe SSR cache** (`/var/cache/nginx/tipitaka_ssr`), **Brotli (`br`) + `gzip`** compression, and **Let's Encrypt TLS** auto-renewal
- **Linux TCP BBR** congestion control for fast international delivery without requiring Cloudflare Proxy

---

## Recommended VPS Specs & Region

- **OS:** Ubuntu 24.04 LTS or 26.04 LTS
- **CPU / RAM:** 2+ vCPU, 4 GB RAM (matching `ecosystem.vps.config.js`: ~2.92 GB max combined PM2 RSS cap)
- **Disk:** 60+ GB NVMe SSD (covers `server_api/db/` SQLite databases, Node/Next.js builds, logs, and the 2 GB Nginx SSR cache)
- **Region:** **Singapore (SG)** with a dedicated IPv4 address is strongly recommended if your visitors include **Myanmar, Vietnam, Thailand, and Sri Lanka** (~35–55 ms RTT without hitting Cloudflare shared-IP blocks in some countries).

---

## Step 1 — Base OS Setup, Firewall, Swap & TCP BBR

SSH into the new VPS as a `sudo`-capable user and run:

```bash
# 1. Update packages and install Node.js 22 LTS + build tools
sudo apt-get update && sudo apt-get upgrade -y
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs python3 build-essential git rsync curl ufw

# 2. Install PM2 globally
sudo npm install -g pm2

# 3. Configure UFW firewall (open SSH, HTTP, HTTPS)
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw --force enable
sudo ufw status
```

### Enable Swap (Recommended on 4 GB RAM VPS)

```bash
# Create an 8 GB swap file if `free -h` shows Swap: 0B
if [ ! -f /swapfile ]; then
  sudo fallocate -l 8G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
  echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-swappiness.conf
  echo 'vm.vfs_cache_pressure=50' | sudo tee -a /etc/sysctl.d/99-swappiness.conf
  sudo sysctl --system
fi
```

### Enable Linux TCP BBR (Persistent)

Switching from `cubic` to `bbr` + `fq` avoids severe throughput drops over high-latency or lossy international routes:

```bash
sudo tee /etc/sysctl.d/99-bbr.conf <<'EOF'
net.core.default_qdisc=fq
net.ipv4.tcp_congestion_control=bbr
EOF
sudo sysctl --system

# Verify both print `bbr` and `fq`
sysctl net.ipv4.tcp_congestion_control net.core.default_qdisc
```

*(If `bbr` fails to load on an older kernel, run `sudo modprobe tcp_bbr` and re-run `sudo sysctl --system`.)*

---

## Step 2 — Clone Repository & Migrate Git-Ignored Runtime Data

Clone the repo into your home directory (e.g., `/home/administrator/tipitakapali.org`):

```bash
cd ~
git clone https://github.com/tipitakapali/tipitakapali.org.git
cd tipitakapali.org
```

Copy the git-ignored databases and environment files from your **old VPS** (`OLD_VPS_USER@OLD_VPS_IP:/path/to/tipitakapali.org`):

```bash
# 1. Primary Tipiṭaka, FTS5, dictionary, and 23 translation SQLite DBs + dpd_goldendict.js
rsync -avz --progress OLD_VPS_USER@OLD_VPS_IP:/path/to/tipitakapali.org/server_api/db/ ./server_api/db/

# 2. Visitor logs database (optional, preserves historical /log data)
rsync -avz OLD_VPS_USER@OLD_VPS_IP:/path/to/tipitakapali.org/server_api/logs.db* ./server_api/ 2>/dev/null || true

# 3. Reader submissions database (optional, preserves community dictionary/feedback submissions)
mkdir -p ./server_api/user_submissions
rsync -avz OLD_VPS_USER@OLD_VPS_IP:/path/to/tipitakapali.org/server_api/user_submissions/ ./server_api/user_submissions/ 2>/dev/null || true

# 4. Backend environment file (see server_api/.env.example if creating fresh)
rsync -avz OLD_VPS_USER@OLD_VPS_IP:/path/to/tipitakapali.org/server_api/.env ./server_api/.env 2>/dev/null || true
```

Install Fastify API dependencies (compiles native `better-sqlite3` for the new VPS architecture/Node version):

```bash
(cd server_api && npm ci)
```

---

## Step 3 — Build Next.js SSR & Start PM2 Services

Run the unified deploy script from the repository root:

```bash
cd ~/tipitakapali.org
bash scripts/deploy_vps_ssr.sh
```

What `scripts/deploy_vps_ssr.sh` does automatically:
1. Generates `public/sitemap*.xml`, `public/robots.txt`, `public/llms.txt`, `public/llms-full.txt`, and `public/site.jsonld` (`generate_seo_ai_metadata.py --public-only`).
2. Installs root Next.js dependencies (`npm ci`) if `node_modules/.bin/next` is missing.
3. Builds the Next.js standalone SSR bundle (`NEXT_PUBLIC_PREFER_VPS_API=true npm run build`) while preserving previous chunks for rolling deploys.
4. Syncs `public/` and `.next/static/` into `.next/standalone/`.
5. Starts `api.tipitakapali.org` (`:8400`) and `web.tipitakapali.org` (`127.0.0.1:3000`) via `ecosystem.vps.config.js`, saves the PM2 process list, and verifies localhost SSR canonicals (`scripts/verify_sitemap_canonicals.py`).

Enable PM2 auto-start on server reboot:

```bash
pm2 startup
# Copy and run the `sudo env PATH=...` command printed by `pm2 startup`
pm2 save
```

Verify both local services are healthy before setting up Nginx:

```bash
pm2 status
curl -s -o /dev/null -w "Fastify :8400 -> %{http_code} (%{time_starttransfer}s)\n" http://127.0.0.1:8400/api/books
curl -s -o /dev/null -w "Next.js :3000 -> %{http_code} (%{time_starttransfer}s)\n" http://127.0.0.1:3000/book/s0101m.mul
```

---

## Step 4 — DNS Cutover (Choose Standard or Zero-Downtime)

Update the DNS `A` (and `AAAA`, if IPv6 is configured) records for all three hostnames to point to the **new VPS IP**:
- `tipitakapali.org`
- `www.tipitakapali.org`
- `api.tipitakapali.org`

> **Myanmar Accessibility Note:** Keep Cloudflare DNS records set to **DNS only (Grey Cloud)** if users in Myanmar access the site without a VPN, as Cloudflare's shared Anycast proxy IPs are frequently blocked or throttled by Myanmar ISPs.

### Option A — Standard Cutover (Simpler)
1. Point the 3 DNS records to the new VPS IP.
2. Wait until `dig +short tipitakapali.org` and `dig +short api.tipitakapali.org` return the new IP.
3. Proceed to **Step 5** and answer **`y`** when prompted to issue new Let's Encrypt certificates.

### Option B — Zero-Downtime SSL Cutover (Recommended)
1. **Before** changing DNS, copy existing Let's Encrypt certificates from the old VPS so HTTPS works on the new VPS immediately:
   ```bash
   sudo rsync -avz OLD_VPS_USER@OLD_VPS_IP:/etc/letsencrypt/ /etc/letsencrypt/
   ```
2. Run **Step 5** immediately (both scripts will detect existing `/etc/letsencrypt/live/*/fullchain.pem` files and configure HTTPS right away).
3. Test HTTPS directly against the new VPS IP before flipping DNS:
   ```bash
   curl -sI --resolve tipitakapali.org:443:NEW_VPS_IP https://tipitakapali.org/book/s0101m.mul
   curl -sI --resolve api.tipitakapali.org:443:NEW_VPS_IP https://api.tipitakapali.org/api/books
   ```
4. Once verified, switch DNS to `NEW_VPS_IP` with zero TLS downtime.

---

## Step 5 — Configure Nginx + SSL + Brotli + NVMe SSR Cache

Run **both** Nginx setup scripts from `~/tipitakapali.org`:

### 1. Primary Web + SSR + Brotli + NVMe Cache (`tipitakapali.org` & `www.tipitakapali.org`)

```bash
sudo bash scripts/setup_vps_web_nginx.sh tipitakapali.org 3000 8400
```

What `scripts/setup_vps_web_nginx.sh` configures:
- Installs `nginx`, `certbot`, `python3-certbot-nginx`, `libnginx-mod-http-brotli-filter`, and `libnginx-mod-http-brotli-static`.
- Creates `/var/cache/nginx/tipitaka_ssr` (2 GB, 7-day NVMe cache) with separate cache keys for HTML, Next.js RSC payloads, and AI `Accept: text/markdown`.
- Enables **Brotli (`br`, level 5) + `gzip` fallback**, passing `Accept-Encoding ""` to localhost upstreams so Nginx compresses cleanly per client.
- Routes `/api/*` (except `/api/markdown`) directly to Fastify `:8400`, `/_next/static/*` & `/fonts/*` with 1-year immutable caching, and all SSR pages to `:3000`.
- Adds `/etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh` to auto-reload Nginx after SSL renewals.

### 2. Dedicated API Reverse Proxy (`api.tipitakapali.org`)

Browsers and offline Flutter apps call `https://api.tipitakapali.org` directly for dictionary, search, inflection, and Ani AI endpoints, so set up its Nginx vhost and certificate as well:

```bash
sudo bash scripts/setup_vps_nginx_certbot.sh api.tipitakapali.org 8400
```

*(Note: If you used **Option B** and rsynced `/etc/letsencrypt/`, `setup_vps_nginx_certbot.sh` only writes the HTTPS `server` block if you answer **`y`** to the Certbot prompt — Certbot will simply confirm the synced certificate is not yet due for renewal and then write the HTTPS config.)*

### 3. Verify Certbot Auto-Renewal

```bash
sudo certbot renew --dry-run
```

---

## Step 6 — Post-Migration Verification Checklist

Run these checks from your local machine (Mac/PC):

```bash
# 1. Verify Brotli (`content-encoding: br`), NVMe SSR cache (`HIT`), and speed
for i in 1 2; do
  echo "=== Run $i ==="
  curl -s --compressed -o /dev/null -D - \
    -w "\nDNS: %{time_namelookup}s | Connect: %{time_connect}s | TLS: %{time_appconnect}s | TTFB: %{time_starttransfer}s | Total: %{time_total}s | Size: %{size_download}B\n" \
    https://tipitakapali.org/book/s0101m.mul | grep -iE "^(HTTP/|content-encoding|x-ssr-cache|cache-control|DNS:)"
done

# 2. Verify API endpoint
curl -s -o /dev/null -w "API -> %{http_code} (%{time_starttransfer}s)\n" https://api.tipitakapali.org/api/books

# 3. Verify Translation SSR, Canon hub, Sitemap & Markdown for Agents
curl -sI https://tipitakapali.org/translation/vi/s0101m.mul | head -n 5
curl -sI https://tipitakapali.org/canon | head -n 5
curl -sI https://tipitakapali.org/sitemap.xml | head -n 5
curl -sI -H "Accept: text/markdown" https://tipitakapali.org/book/s0101m.mul | grep -iE "^(HTTP/|content-type|x-markdown-tokens|vary)"
```

On the **new VPS**, watch PM2 for 10–15 minutes to confirm `0` restarts and healthy memory usage (`web.tipitakapali.org` well below `1000M`):

```bash
pm2 status
pm2 logs --lines 30 --nostream
free -h
```

---

## Step 7 — Routine Future Deploys & Quick Maintenance

### Standard Code Deploy
```bash
cd ~/tipitakapali.org
git pull origin main
# If server_api/package-lock.json changed:
# (cd server_api && npm ci)
bash scripts/deploy_vps_ssr.sh
```

### Useful Operations Commands
```bash
# Clear Nginx SSR cache manually (also cleared automatically by deploy_vps_ssr.sh)
sudo find /var/cache/nginx/tipitaka_ssr -mindepth 1 -delete

# Inspect PM2 logs
pm2 logs web.tipitakapali.org --lines 50 --nostream
pm2 logs api.tipitakapali.org --lines 50 --nostream

# Verify TCP BBR & Brotli are active
sysctl net.ipv4.tcp_congestion_control net.core.default_qdisc
ls /etc/nginx/modules-enabled/*brotli*
```
