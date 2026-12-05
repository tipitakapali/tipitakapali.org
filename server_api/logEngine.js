'use strict';

// logEngine.js — visitor / request logger for the Tipiṭaka API.
//
// Adapted from ref/api.tipitakapali.org-main/appRouteHandler.js + dbOpener.js:
//   - saveLogToDatabase(reqBody, ip, logType)  -> INSERT INTO logs (logs.db)
//   - GET /log?filter=day|week|hour&timezone=... -> live HTML log viewer
//
// The heavy work (ipinfo.io lookup + SQLite INSERT) is deliberately scheduled with
// setImmediate() by logAsync() so it NEVER blocks the request/response path.
// logs.db is a separate writable database (all other DBs are opened read-only).

const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

// Allow operators to point the visitor log elsewhere (default: next to server.js,
// same layout as the reference api.tipitakapali.org which keeps logs.db at root).
const LOGS_DB_PATH = process.env.LOGS_DB_PATH || path.join(__dirname, 'logs.db');

let logsDb = null;
let stmtInsert = null;
let stmtPruneBatch = null;
let stmtGeoGet = null;
let stmtGeoUpsert = null;
let pruneTimer = null;

const ipCache = new Map();
const inFlightLookups = new Map();
const negativeCache = new Map();
const providerCooldownUntil = new Map();
const IP_CACHE_MAX = 8000;
const GEO_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const NEGATIVE_CACHE_TTL_MS = 5 * 60 * 1000;
const PROVIDER_429_COOLDOWN_MS = 15 * 60 * 1000;
const PROVIDER_ERR_COOLDOWN_MS = 2 * 60 * 1000;
const MAX_LOG_DATA = 4000; // truncate huge bodies (e.g. AI chat) so logs.db stays lean
const IPINFO_FETCH_TIMEOUT_MS = 4000;

const DEFAULT_LOG_LIMIT = 1000;
const MAX_LOG_LIMIT = 10000;
const LIMIT_PRESETS = [100, 500, 1000, 2000, 5000];
const DEFAULT_RETENTION_DAYS = 14;
const PRUNE_BATCH_SIZE = 5000;
const PRUNE_INITIAL_DELAY_MS = 10 * 1000;
const PRUNE_BURST_DELAY_MS = 2 * 1000;
const PRUNE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const FILTER_WINDOWS_MS = {
  hour: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
};

function getRetentionDays() {
  const raw = process.env.LOGS_RETENTION_DAYS;
  if (raw === undefined || raw === '') return DEFAULT_RETENTION_DAYS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : DEFAULT_RETENTION_DAYS;
}

function pruneOldLogs(retentionDays = getRetentionDays(), batchSize = PRUNE_BATCH_SIZE) {
  if (!logsDb || !stmtPruneBatch || !(retentionDays > 0)) return 0;
  const cutoffIso = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  try {
    const info = stmtPruneBatch.run(cutoffIso, batchSize);
    return info.changes || 0;
  } catch (err) {
    console.warn('[LogEngine] Retention prune warning:', err.message);
    return 0;
  }
}

function scheduleRetentionPrune(delayMs = PRUNE_INITIAL_DELAY_MS) {
  if (pruneTimer) {
    clearTimeout(pruneTimer);
    pruneTimer = null;
  }
  pruneTimer = setTimeout(() => {
    pruneTimer = null;
    if (!logsDb) return;
    const days = getRetentionDays();
    if (!(days > 0)) return;
    const deleted = pruneOldLogs(days, PRUNE_BATCH_SIZE);
    if (deleted > 0) {
      console.log(`[LogEngine] Pruned ${deleted} log rows older than ${days}d`);
    }
    const nextDelay = deleted >= PRUNE_BATCH_SIZE ? PRUNE_BURST_DELAY_MS : PRUNE_INTERVAL_MS;
    scheduleRetentionPrune(nextDelay);
  }, delayMs);
  if (typeof pruneTimer.unref === 'function') {
    pruneTimer.unref();
  }
}

function initLogEngine(dbPath = null, options = {}) {
  if (logsDb) return logsDb;
  const resolvedPath = dbPath || process.env.LOGS_DB_PATH || LOGS_DB_PATH;
  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  logsDb = new Database(resolvedPath); // writable by design
  logsDb.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 15000;
  `);
  logsDb.exec(`
    CREATE TABLE IF NOT EXISTS logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      type TEXT NOT NULL,
      data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON logs (timestamp DESC);
    CREATE TABLE IF NOT EXISTS ip_geo_cache (
      ip TEXT PRIMARY KEY,
      country TEXT NOT NULL,
      city TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  stmtInsert = logsDb.prepare('INSERT INTO logs (timestamp, type, data) VALUES (?, ?, ?)');
  stmtPruneBatch = logsDb.prepare(
    'DELETE FROM logs WHERE id IN (SELECT id FROM logs WHERE timestamp < ? ORDER BY timestamp ASC LIMIT ?)'
  );
  stmtGeoGet = logsDb.prepare('SELECT country, city, updated_at FROM ip_geo_cache WHERE ip = ?');
  stmtGeoUpsert = logsDb.prepare(
    'INSERT INTO ip_geo_cache (ip, country, city, updated_at) VALUES (?, ?, ?, ?) '
    + 'ON CONFLICT(ip) DO UPDATE SET country = excluded.country, city = excluded.city, updated_at = excluded.updated_at'
  );
  console.log(`[LogEngine] Visitor logs enabled at: ${resolvedPath}`);

  const isPrimaryWorker =
    process.env.NODE_APP_INSTANCE === undefined || process.env.NODE_APP_INSTANCE === '0';
  if (options?.enablePruneTimer !== false && getRetentionDays() > 0 && isPrimaryWorker) {
    scheduleRetentionPrune();
  }

  return logsDb;
}

function getCurrentTimestamp() {
  return new Date().toISOString();
}

function createTimeZoneFormatter(timeZone) {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch (_) {
    return null;
  }
}

function convertToTimeZone(utcTimestamp, timeZone, formatter = null) {
  const date = new Date(utcTimestamp);
  if (Number.isNaN(date.getTime())) return String(utcTimestamp);
  const activeFormatter = formatter || new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  return activeFormatter.format(date);
}

function normalizeIp(rawIp) {
  if (!rawIp) return '';
  const first = String(rawIp).split(',')[0].trim();
  if (!first) return '';
  return first.startsWith('::ffff:') ? first.slice(7) : first;
}

function isPrivateOrLocalIp(ip) {
  if (!ip) return true;
  const low = ip.toLowerCase();
  if (low === '::1' || low === 'localhost') return true;
  if (low.startsWith('127.') || low.startsWith('10.') || low.startsWith('192.168.') || low.startsWith('169.254.')) {
    return true;
  }
  if (low.startsWith('172.')) {
    const second = Number(low.split('.')[1]);
    if (second >= 16 && second <= 31) return true;
  }
  if (low.startsWith('fc') || low.startsWith('fd') || low.startsWith('fe80:')) return true;
  return false;
}

function sanitizeGeoHint(geoHints) {
  if (!geoHints || typeof geoHints !== 'object') return { country: '', city: '' };
  const rawCountry = String(geoHints.country || '').trim();
  const rawCity = String(geoHints.city || '').trim();
  const country = rawCountry && rawCountry !== 'XX' && rawCountry !== 'T1' ? rawCountry : '';
  const city = rawCity && rawCity.toLowerCase() !== 'unknown' ? rawCity : '';
  return { country, city };
}

function setMemoryIpCache(ip, info) {
  ipCache.set(ip, { ...info, updatedAt: Date.now() });
  if (ipCache.size > IP_CACHE_MAX) {
    ipCache.delete(ipCache.keys().next().value);
  }
}

async function fetchJsonWithTimeout(url) {
  const response = await Promise.race([
    fetch(url),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('geo lookup timeout')), IPINFO_FETCH_TIMEOUT_MS)
    ),
  ]);
  const data = await response.json().catch(() => null);
  return { ok: response.ok, status: response.status, data };
}

async function queryGeoProviders(ip) {
  const token = process.env.IPINFO_TOKEN || '';
  const providers = [
    {
      name: 'ipinfo',
      url: `https://ipinfo.io/${encodeURIComponent(ip)}/json${token ? `?token=${encodeURIComponent(token)}` : ''}`,
      parse: (d) => {
        if (!d || d.bogon) return null;
        const country = d.country ? String(d.country).trim() : '';
        const city = d.city ? String(d.city).trim() : '';
        return country || city ? { country: country || 'unknown', city: city || 'unknown' } : null;
      },
    },
    {
      name: 'ipwho',
      url: `https://ipwho.is/${encodeURIComponent(ip)}`,
      parse: (d) => {
        if (!d || d.success === false) return null;
        const country = d.country_code ? String(d.country_code).trim() : '';
        const city = d.city ? String(d.city).trim() : '';
        return country || city ? { country: country || 'unknown', city: city || 'unknown' } : null;
      },
    },
    {
      name: 'ipapi',
      url: `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,countryCode,city`,
      parse: (d) => {
        if (!d || d.status !== 'success') return null;
        const country = d.countryCode ? String(d.countryCode).trim() : '';
        const city = d.city ? String(d.city).trim() : '';
        return country || city ? { country: country || 'unknown', city: city || 'unknown' } : null;
      },
    },
  ];

  const now = Date.now();
  for (const p of providers) {
    const until = providerCooldownUntil.get(p.name) || 0;
    if (now < until) continue;
    try {
      const { ok, status, data } = await fetchJsonWithTimeout(p.url);
      if (status === 429) {
        providerCooldownUntil.set(p.name, Date.now() + PROVIDER_429_COOLDOWN_MS);
        console.warn(`[LogEngine] ${p.name} rate limited (429), cooling down 15m`);
        continue;
      }
      if (!ok) {
        providerCooldownUntil.set(p.name, Date.now() + PROVIDER_ERR_COOLDOWN_MS);
        continue;
      }
      const parsed = p.parse(data);
      if (parsed) return parsed;
    } catch (err) {
      providerCooldownUntil.set(p.name, Date.now() + PROVIDER_ERR_COOLDOWN_MS);
      console.warn(`[LogEngine] ${p.name} lookup failed:`, err.message || err);
    }
  }
  return null;
}

// Persistent SQLite-cached IP geolocation with in-flight deduplication and multi-provider fallback.
async function getIpInfo(ipAddress = null, geoHints = null) {
  const ip = normalizeIp(ipAddress);
  if (isPrivateOrLocalIp(ip)) {
    return { country: 'LOCAL', city: 'localhost' };
  }

  const hint = sanitizeGeoHint(geoHints);
  if (hint.country && hint.city) {
    return { country: hint.country, city: hint.city };
  }

  const now = Date.now();
  const mem = ipCache.get(ip);
  if (mem && now - mem.updatedAt < GEO_CACHE_TTL_MS) {
    return { country: mem.country, city: mem.city };
  }

  if (stmtGeoGet) {
    try {
      const row = stmtGeoGet.get(ip);
      if (row && now - row.updated_at < GEO_CACHE_TTL_MS) {
        const hit = { country: row.country, city: row.city };
        setMemoryIpCache(ip, hit);
        return hit;
      }
    } catch (_) {}
  }

  const negUntil = negativeCache.get(ip) || 0;
  if (now < negUntil) {
    return { country: hint.country || 'unknown', city: hint.city || 'unknown' };
  }

  if (inFlightLookups.has(ip)) {
    const res = await inFlightLookups.get(ip);
    return {
      country: res.country !== 'unknown' ? res.country : (hint.country || 'unknown'),
      city: res.city !== 'unknown' ? res.city : (hint.city || 'unknown'),
    };
  }

  const lookupPromise = (async () => {
    const resolved = await queryGeoProviders(ip);
    if (resolved) {
      setMemoryIpCache(ip, resolved);
      if (stmtGeoUpsert) {
        try {
          stmtGeoUpsert.run(ip, resolved.country, resolved.city, Date.now());
        } catch (_) {}
      }
      return resolved;
    }
    negativeCache.set(ip, Date.now() + NEGATIVE_CACHE_TTL_MS);
    return { country: 'unknown', city: 'unknown' };
  })();

  inFlightLookups.set(ip, lookupPromise);
  try {
    const res = await lookupPromise;
    return {
      country: res.country !== 'unknown' ? res.country : (hint.country || 'unknown'),
      city: res.city !== 'unknown' ? res.city : (hint.city || 'unknown'),
    };
  } finally {
    inFlightLookups.delete(ip);
  }
}

async function saveLogToDatabase(reqBody, ip = '127.0.0.1', logType = 'OK', geoHints = null) {
  if (!logsDb) initLogEngine();

  let type = logType === 'OK' ? '' : ` ${logType}`;
  let data;
  try {
    data = typeof reqBody === 'string' ? reqBody : JSON.stringify(reqBody);
  } catch (_) {
    data = String(reqBody);
  }
  if (data.length > MAX_LOG_DATA) data = `${data.slice(0, MAX_LOG_DATA)}…[truncated]`;

  try {
    const ipInfo = await getIpInfo(ip, geoHints);
    const location = `${ipInfo.country}-${ipInfo.city}`;
    stmtInsert.run(getCurrentTimestamp(), location + type, data);
  } catch (err) {
    console.error('[LogEngine] Error saving log to database:', err.message);
  }
}

// Non-blocking entry point — schedule the logging work with setImmediate so the
// request can finish first (this is the pattern from the reference backend:
//   setImmediate(() => saveLogToDatabase(req.body, req.ip, "OK")) )
function logAsync(reqBody, ip = '127.0.0.1', logType = 'OK', geoHints = null) {
  setImmediate(() => saveLogToDatabase(reqBody, ip, logType, geoHints));
}

// The reference interpolates raw request data into the HTML page; escape it here
// so search terms / visitor-supplied strings can never break out of the markup.
function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function buildLogUrl({ filter, timezone, status, limit, page }) {
  const params = new URLSearchParams();
  params.set('filter', filter);
  params.set('timezone', timezone);
  if (status) params.set('status', status);
  if (limit && limit !== DEFAULT_LOG_LIMIT) params.set('limit', String(limit));
  if (page && page > 1) params.set('page', String(page));
  return `/log?${params.toString()}`;
}

function registerLogRoutes(fastify) {
  fastify.get('/log', async (req, reply) => {
    const rawFilter = String(req.query.filter || 'day').trim().toLowerCase();
    const filter = FILTER_WINDOWS_MS[rawFilter] ? rawFilter : 'day';
    const timezone = String(req.query.timezone || 'Asia/Bangkok');
    const rawStatus = String(req.query.status || '').trim().toLowerCase();
    const statusFilter = /^\d{3}$/.test(rawStatus) || rawStatus === 'error' ? rawStatus : '';
    const parsedLimit = parseInt(req.query.limit, 10);
    const limit =
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(parsedLimit, MAX_LOG_LIMIT)
        : DEFAULT_LOG_LIMIT;
    const parsedPage = parseInt(req.query.page, 10);
    const requestedPage = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;

    const cutoffIso = new Date(Date.now() - FILTER_WINDOWS_MS[filter]).toISOString();
    let whereClause = 'timestamp >= ?';
    const params = [cutoffIso];

    if (statusFilter === 'error') {
      whereClause += " AND type LIKE '% Error'";
    } else if (statusFilter) {
      whereClause += ' AND (data LIKE ? OR data LIKE ?)';
      params.push(`%"status":${statusFilter},%`, `%"status":${statusFilter}}%`);
    }

    try {
      if (!logsDb) initLogEngine();
      const countRow = logsDb
        .prepare(`SELECT COUNT(*) AS total FROM logs WHERE ${whereClause}`)
        .get(...params);
      const totalEvents = countRow ? countRow.total : 0;
      const totalPages = Math.max(1, Math.ceil(totalEvents / limit));
      const page = Math.min(requestedPage, totalPages);
      const offset = (page - 1) * limit;

      const rows = logsDb
        .prepare(
          `SELECT id, timestamp, type, data FROM logs WHERE ${whereClause} ORDER BY timestamp DESC LIMIT ? OFFSET ?`
        )
        .all(...params, limit, offset);

      const formatter = createTimeZoneFormatter(timezone);
      const logItems = rows.map((row) => {
        let localizedTime;
        try {
          localizedTime = formatter
            ? convertToTimeZone(row.timestamp, timezone, formatter)
            : row.timestamp;
        } catch (_) {
          localizedTime = row.timestamp; // invalid timezone from the URL -> show UTC ISO
        }
        return `<li>[${localizedTime}] (${escapeHtml(row.type)}): ${escapeHtml(row.data)}</li>`;
      });

      const statusPresets = [
        { value: '', label: 'All' },
        { value: '404', label: '404 (Not Found)' },
        { value: 'error', label: 'All Errors (>=400)' },
        { value: '200', label: '200 (OK)' },
        { value: '400', label: '400 (Bad Request)' },
        { value: '500', label: '500 (Server Error)' },
      ];
      if (statusFilter && !statusPresets.some((p) => p.value === statusFilter)) {
        statusPresets.push({ value: statusFilter, label: statusFilter });
      }
      const statusOptionsHtml = statusPresets
        .map(
          (p) =>
            `<option value="${escapeHtml(p.value)}"${p.value === statusFilter ? ' selected' : ''}>${escapeHtml(p.label)}</option>`
        )
        .join('');

      const limitOptions = LIMIT_PRESETS.includes(limit)
        ? LIMIT_PRESETS
        : [...LIMIT_PRESETS, limit].sort((a, b) => a - b);
      const limitOptionsHtml = limitOptions
        .map(
          (n) =>
            `<option value="${n}"${n === limit ? ' selected' : ''}>${n}</option>`
        )
        .join('');

      const statusLabel = statusFilter ? ` (status: ${escapeHtml(statusFilter)})` : '';
      const headingSummary =
        totalEvents === 0
          ? `Showing 0 events${statusLabel} from the past 1 ${escapeHtml(filter.toUpperCase())}.`
          : `Showing ${offset + 1}–${offset + rows.length} of ${totalEvents} events${statusLabel} from the past 1 ${escapeHtml(filter.toUpperCase())} (Page ${page} of ${totalPages}).`;

      const navLink = (label, targetPage, disabled) =>
        disabled
          ? `<span style="color:#888">${label}</span>`
          : `<a href="${escapeHtml(buildLogUrl({ filter, timezone, status: statusFilter, limit, page: targetPage }))}">${label}</a>`;

      const paginationHtml =
        totalPages > 1
          ? `<p class="pagination">${navLink('« First', 1, page <= 1)} | ${navLink('‹ Prev', page - 1, page <= 1)} | <strong>Page ${page} of ${totalPages}</strong> | ${navLink('Next ›', page + 1, page >= totalPages)} | ${navLink('Last »', totalPages, page >= totalPages)}</p>`
          : '';

      const hourHref = escapeHtml(buildLogUrl({ filter: 'hour', timezone, status: statusFilter, limit, page: 1 }));
      const dayHref = escapeHtml(buildLogUrl({ filter: 'day', timezone, status: statusFilter, limit, page: 1 }));
      const weekHref = escapeHtml(buildLogUrl({ filter: 'week', timezone, status: statusFilter, limit, page: 1 }));
      const notFoundHref = escapeHtml(buildLogUrl({ filter, timezone, status: '404', limit, page: 1 }));

      const html = `
      <!DOCTYPE html>
      <html lang="en">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Tipiṭaka API Dictionary Log</title>
        <script>
          function updateTimezone() {
            const selectedTimezone = document.getElementById("timezoneSelect").value;
            const urlParams = new URLSearchParams(window.location.search);
            urlParams.set("timezone", selectedTimezone);
            window.location.search = urlParams.toString();
          }
          function updateStatus() {
            const selectedStatus = document.getElementById("statusSelect").value;
            const urlParams = new URLSearchParams(window.location.search);
            if (selectedStatus) {
              urlParams.set("status", selectedStatus);
            } else {
              urlParams.delete("status");
            }
            urlParams.delete("page");
            window.location.search = urlParams.toString();
          }
          function updateLimit() {
            const selectedLimit = document.getElementById("limitSelect").value;
            const urlParams = new URLSearchParams(window.location.search);
            urlParams.set("limit", selectedLimit);
            urlParams.delete("page");
            window.location.search = urlParams.toString();
          }
        </script>
      </head>
      <body>
        <p>Filter by:
          <a href="${hourHref}">Hour</a> |
          <a href="${dayHref}">Day</a> |
          <a href="${weekHref}">Week</a> |
          <a href="${notFoundHref}">404 Only</a> |
          <label for="statusSelect">Status:</label>
          <select id="statusSelect" onchange="updateStatus()">${statusOptionsHtml}</select> |
          <label for="limitSelect">Per page:</label>
          <select id="limitSelect" onchange="updateLimit()">${limitOptionsHtml}</select> |
          <label for="timezoneSelect">Select Time Zone:</label>
          <select id="timezoneSelect" onchange="updateTimezone()">
          </select>
        </p>

        <h1>Timestamps are in ${escapeHtml(timezone)}. ${headingSummary}</h1>
        ${paginationHtml}
        <ol start="${offset + 1}">${logItems.join('')}</ol>
        ${paginationHtml}

        <script>
          const timezones = Intl.supportedValuesOf("timeZone");
          const timezoneSelect = document.getElementById("timezoneSelect");
          const currentTimezone = new URLSearchParams(window.location.search).get("timezone") || "Asia/Bangkok";
          timezones.forEach((tz) => {
            const option = document.createElement("option");
            option.value = tz;
            option.textContent = tz;
            if (tz === currentTimezone) {
              option.selected = true;
            }
            timezoneSelect.appendChild(option);
          });
        </script>
      </body>
      </html>

    `;
      // Return the string instead of reply.send(...) + nulling the local afterwards.
      // Fastify serves handler-returned values (& its own JSON endpoints) through a
      // working compression path; an explicitly `send()`n string combined with late
      // `html = null` triggered an empty gzip body through @fastify/compress's stream
      // pipeline, which is what broke /log in production (200 with 0 bytes).
      reply.type('text/html; charset=utf-8');
      return html;
    } catch (err) {
      reply.status(500).send(`Error fetching logs: ${err.message}`);
    }
  });
}

function closeLogDb() {
  if (pruneTimer) {
    clearTimeout(pruneTimer);
    pruneTimer = null;
  }
  stmtInsert = null;
  stmtPruneBatch = null;
  stmtGeoGet = null;
  stmtGeoUpsert = null;
  ipCache.clear();
  inFlightLookups.clear();
  negativeCache.clear();
  providerCooldownUntil.clear();
  if (logsDb && typeof logsDb.close === 'function') {
    try {
      logsDb.close();
    } catch (_) {}
    logsDb = null;
  }
}

module.exports = {
  initLogEngine,
  saveLogToDatabase,
  logAsync,
  registerLogRoutes,
  closeLogDb,
  getIpInfo,
  pruneOldLogs,
  createTimeZoneFormatter,
  normalizeIp,
  isPrivateOrLocalIp,
};
