/**
 * Unified PM2 ecosystem config for Full VPS SSR + Fastify API
 * ===========================================================
 * Tuned specifically for a 2 vCPU / 4 GB RAM / no-swap VPS:
 *   - api.tipitakapali.org (Fastify + better-sqlite3 on :8400):
 *       2 cluster workers × 960 MB RSS cap (768 MB V8 heap) = 1.92 GB max
 *   - web.tipitakapali.org (Next.js standalone SSR on 127.0.0.1:3000):
 *       1 worker × 1000 MB RSS cap (640 MB V8 heap) = 1.00 GB max
 *   - Combined worst-case RSS: ~2.92 GB, leaving ~1.08 GB free for
 *     Linux kernel SQLite page cache, Nginx SSR disk cache, and OS buffers.
 *
 * Usage (via scripts/deploy_vps_ssr.sh or manually after build):
 *   bash scripts/deploy_vps_ssr.sh
 *   pm2 status
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname);
const API_DIR = path.join(ROOT_DIR, 'server_api');
const STANDALONE_DIR = path.join(ROOT_DIR, '.next', 'standalone');
const API_LOG_DIR = path.join(API_DIR, 'logs');
const WEB_LOG_DIR = path.join(ROOT_DIR, 'logs');

fs.mkdirSync(API_LOG_DIR, { recursive: true });
fs.mkdirSync(WEB_LOG_DIR, { recursive: true });

module.exports = {
  apps: [
    {
      name: 'api.tipitakapali.org',
      script: 'server.js',
      cwd: API_DIR,
      exec_mode: 'cluster',
      instances: 2,
      increment_var: 'INSTANCE_SEQ',
      env: {
        NODE_ENV: 'production',
        PORT: 8400,
        HOST: '0.0.0.0',
        LOG_LEVEL: 'warn',
        IPINFO_TOKEN: process.env.IPINFO_TOKEN || '20c2565b67da0e',
      },
      max_memory_restart: '960M',
      node_args: ['--max-old-space-size=768'],
      autorestart: true,
      watch: false,
      exp_backoff_restart_delay: 100,
      max_restarts: 16,
      min_uptime: '10s',
      kill_timeout: 10000,
      listen_timeout: 15000,
      out_file: path.join(API_LOG_DIR, 'out.log'),
      error_file: path.join(API_LOG_DIR, 'err.log'),
      merge_logs: true,
      time: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
    },
    {
      name: 'web.tipitakapali.org',
      script: 'server.js',
      cwd: STANDALONE_DIR,
      exec_mode: 'fork',
      instances: 1,
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
        HOSTNAME: '127.0.0.1',
        TIPITAKA_ROOT_DIR: ROOT_DIR,
        BACKEND_API_URL: 'http://127.0.0.1:8400',
        NEXT_PUBLIC_PREFER_VPS_API: 'true',
        NEXT_TELEMETRY_DISABLED: '1',
      },
      max_memory_restart: '1000M',
      node_args: ['--max-old-space-size=640'],
      autorestart: true,
      watch: false,
      exp_backoff_restart_delay: 100,
      max_restarts: 16,
      min_uptime: '10s',
      kill_timeout: 10000,
      listen_timeout: 15000,
      out_file: path.join(WEB_LOG_DIR, 'web-out.log'),
      error_file: path.join(WEB_LOG_DIR, 'web-err.log'),
      merge_logs: true,
      time: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
    },
  ],
};
