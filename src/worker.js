import { validateConfig, diffConfigs } from "./validate.js";
import { passwordMatches, createToken, verifyToken, getCookie } from "./auth.js";

const COOKIE_NAME = "card_admin";
const SESSION_SECONDS = 8 * 60 * 60;
const MAX_BODY_CHARS = 1_800_000;
const HISTORY_KEEP = 30;
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;

const EMPTY_CONFIG = {
  schemaVersion: 1,
  meta: {},
  merchantCategories: [],
  merchants: [],
  paymentMethods: [],
  cards: [],
  paymentRestrictions: [],
};

function json(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

let schemaReady = false;
async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare(
      "CREATE TABLE IF NOT EXISTS site_stats (key TEXT PRIMARY KEY, value INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT (datetime('now')))"
    ),
    db.prepare("INSERT OR IGNORE INTO site_stats (key, value) VALUES ('total_visits', 0)"),
    db.prepare(
      "CREATE TABLE IF NOT EXISTS site_config (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL DEFAULT 1, config_json TEXT NOT NULL, note TEXT DEFAULT '', updated_at TEXT NOT NULL DEFAULT (datetime('now')))"
    ),
    db.prepare(
      "CREATE TABLE IF NOT EXISTS config_history (id INTEGER PRIMARY KEY AUTOINCREMENT, version INTEGER NOT NULL, config_json TEXT NOT NULL, note TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')))"
    ),
    db.prepare(
      "CREATE TABLE IF NOT EXISTS admin_attempts (ip TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0)"
    ),
  ]);
  schemaReady = true;
}

// D1 的 datetime('now') 為 UTC，換算成台灣日期 YYYY/MM/DD
function toTaiwanDate(sqlUtc) {
  if (!sqlUtc) return null;
  const d = new Date(String(sqlUtc).replace(" ", "T") + "Z");
  if (Number.isNaN(d.getTime())) return null;
  const tw = new Date(d.getTime() + 8 * 3600 * 1000);
  return tw.toISOString().slice(0, 10).replaceAll("-", "/");
}

function toTaiwanDateTime(sqlUtc) {
  const d = new Date(String(sqlUtc).replace(" ", "T") + "Z");
  if (Number.isNaN(d.getTime())) return "";
  return new Date(d.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 16).replace("T", " ");
}

/* ------------------------------ 公開 API ------------------------------ */

async function handleHealth(env) {
  const result = { ok: true, runtime: "cloudflare-workers", d1Bound: Boolean(env.DB), tablesReady: false, adminPasswordSet: Boolean(env.ADMIN_PASSWORD) };
  if (env.DB) {
    try {
      await ensureSchema(env.DB);
      const row = await env.DB.prepare("SELECT value FROM site_stats WHERE key = 'total_visits'").first();
      result.tablesReady = row !== null;
      result.totalVisits = row ? Number(row.value) : 0;
    } catch (err) {
      result.error = err?.message || "D1 query failed";
    }
  }
  return json(result);
}

// 一次請求同時取得：回饋設定 JSON、資料更新日期、累計人次（POST 代表本次進站要計數）
async function handleBootstrap(request, env) {
  const db = env.DB;
  if (!db) return json({ ok: false, reason: "DB_NOT_BOUND" }, 503);
  if (request.method !== "GET" && request.method !== "POST") return json({ ok: false, reason: "METHOD_NOT_ALLOWED" }, 405);
  try {
    await ensureSchema(db);
    const statsStmt =
      request.method === "POST"
        ? db.prepare(
            "INSERT INTO site_stats (key, value, updated_at) VALUES ('total_visits', 1, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = value + 1, updated_at = datetime('now') RETURNING value"
          )
        : db.prepare("SELECT value FROM site_stats WHERE key = 'total_visits'");
    const [stats, cfg] = await db.batch([
      statsStmt,
      db.prepare("SELECT version, config_json, updated_at FROM site_config WHERE id = 1"),
    ]);
    const total = stats.results?.[0] ? Number(stats.results[0].value) : 0;
    const row = cfg.results?.[0];
    // config_json 已是驗證過的 JSON 字串，直接嵌入以節省 CPU
    const body = `{"ok":true,"total":${total},"version":${row ? Number(row.version) : 0},"updatedDate":${JSON.stringify(
      row ? toTaiwanDate(row.updated_at) : null
    )},"config":${row ? row.config_json : JSON.stringify(EMPTY_CONFIG)}}`;
    return new Response(body, {
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  } catch (err) {
    return json({ ok: false, reason: "DB_ERROR", message: err?.message || "Query failed" }, 500);
  }
}

/* ------------------------------ 後台 API ------------------------------ */

function clientIp(request) {
  return request.headers.get("cf-connecting-ip") || "unknown";
}

async function lockRemainingSeconds(db, ip) {
  const row = await db.prepare("SELECT locked_until FROM admin_attempts WHERE ip = ?").bind(ip).first();
  if (row && row.locked_until > Date.now()) return Math.ceil((row.locked_until - Date.now()) / 1000);
  return 0;
}

async function recordFailure(db, ip) {
  const now = Date.now();
  const row = await db.prepare("SELECT fails, updated_at FROM admin_attempts WHERE ip = ?").bind(ip).first();
  let fails = row && now - row.updated_at < 3600_000 ? row.fails + 1 : 1;
  let lockedUntil = 0;
  if (fails >= MAX_FAILS) {
    lockedUntil = now + LOCK_MS;
    fails = 0;
  }
  await db
    .prepare(
      "INSERT INTO admin_attempts (ip, fails, locked_until, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(ip) DO UPDATE SET fails = excluded.fails, locked_until = excluded.locked_until, updated_at = excluded.updated_at"
    )
    .bind(ip, fails, lockedUntil, now)
    .run();
  return { remaining: Math.max(0, MAX_FAILS - fails), locked: lockedUntil > 0 };
}

async function readJsonBody(request) {
  const text = await request.text();
  if (text.length > MAX_BODY_CHARS) throw Object.assign(new Error("檔案太大（上限約 1.8 MB）"), { status: 413 });
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error("送出的內容不是有效的 JSON"), { status: 400 });
  }
}

function sameOrigin(request, url) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === url.host;
  } catch {
    return false;
  }
}

async function loadCurrent(db) {
  const row = await db.prepare("SELECT version, config_json, updated_at FROM site_config WHERE id = 1").first();
  if (!row) return { version: 0, config: EMPTY_CONFIG, updatedDate: null, raw: null };
  return { version: row.version, config: JSON.parse(row.config_json), updatedDate: toTaiwanDate(row.updated_at), raw: row };
}

async function publishConfig(db, configText, note) {
  const cur = await db.prepare("SELECT version FROM site_config WHERE id = 1").first();
  const version = (cur ? cur.version : 0) + 1;
  await db.batch([
    db.prepare("INSERT INTO config_history (version, config_json, note) VALUES (?, ?, ?)").bind(version, configText, note),
    db
      .prepare(
        "INSERT INTO site_config (id, version, config_json, note, updated_at) VALUES (1, ?, ?, ?, datetime('now')) ON CONFLICT(id) DO UPDATE SET version = excluded.version, config_json = excluded.config_json, note = excluded.note, updated_at = excluded.updated_at"
      )
      .bind(version, configText, note),
    db
      .prepare(
        `DELETE FROM config_history WHERE id NOT IN (SELECT id FROM config_history ORDER BY id DESC LIMIT ${HISTORY_KEEP})`
      ),
  ]);
  const row = await db.prepare("SELECT updated_at FROM site_config WHERE id = 1").first();
  return { version, updatedDate: toTaiwanDate(row?.updated_at) };
}

async function handleAdmin(request, env, url, path) {
  const db = env.DB;
  if (!db) return json({ ok: false, message: "資料庫尚未綁定" }, 503);
  await ensureSchema(db);
  const secret = env.ADMIN_PASSWORD;

  if (path === "/api/admin/login") {
    if (request.method !== "POST") return json({ ok: false }, 405);
    if (!sameOrigin(request, url)) return json({ ok: false, message: "來源不被允許" }, 403);
    if (!secret) {
      return json({ ok: false, code: "NO_PASSWORD", message: "尚未設定 ADMIN_PASSWORD，請到 Cloudflare Worker 的 Settings → Variables and Secrets 新增名為 ADMIN_PASSWORD 的 Secret" }, 503);
    }
    const ip = clientIp(request);
    const wait = await lockRemainingSeconds(db, ip);
    if (wait > 0) return json({ ok: false, code: "LOCKED", message: `嘗試次數過多，請 ${Math.ceil(wait / 60)} 分鐘後再試` }, 429);
    let body;
    try {
      body = await readJsonBody(request);
    } catch (err) {
      return json({ ok: false, message: err.message }, err.status || 400);
    }
    if (typeof body?.password !== "string" || !(await passwordMatches(body.password, secret))) {
      const r = await recordFailure(db, ip);
      return json(
        { ok: false, code: r.locked ? "LOCKED" : "BAD_PASSWORD", message: r.locked ? "嘗試次數過多，已鎖定 15 分鐘" : `密碼錯誤（還可嘗試 ${r.remaining} 次）` },
        401
      );
    }
    await db.prepare("DELETE FROM admin_attempts WHERE ip = ?").bind(ip).run();
    const token = await createToken(secret, SESSION_SECONDS);
    return json({ ok: true }, 200, {
      "set-cookie": `${COOKIE_NAME}=${token}; Path=/api/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_SECONDS}`,
    });
  }

  if (path === "/api/admin/logout") {
    return json({ ok: true }, 200, {
      "set-cookie": `${COOKIE_NAME}=; Path=/api/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
    });
  }

  // 以下皆需登入
  const authed = await verifyToken(getCookie(request, COOKIE_NAME), secret);
  if (!authed) return json({ ok: false, code: "UNAUTHORIZED", message: "尚未登入或登入已逾時" }, 401);
  if (request.method !== "GET" && !sameOrigin(request, url)) return json({ ok: false, message: "來源不被允許" }, 403);

  try {
    if (path === "/api/admin/session") {
      const cur = await loadCurrent(db);
      return json({ ok: true, version: cur.version, updatedDate: cur.updatedDate });
    }

    if (path === "/api/admin/config") {
      const cur = await loadCurrent(db);
      return json({ ok: true, version: cur.version, updatedDate: cur.updatedDate, config: cur.config });
    }

    if (path === "/api/admin/validate" || path === "/api/admin/publish") {
      if (request.method !== "POST") return json({ ok: false }, 405);
      const body = await readJsonBody(request);
      const cfg = body?.config;
      const result = validateConfig(cfg);
      const cur = await loadCurrent(db);
      const diff = result.errors.length === 0 ? diffConfigs(cur.config, cfg) : null;
      if (path === "/api/admin/validate") {
        return json({ ok: true, valid: result.errors.length === 0, errors: result.errors, warnings: result.warnings, summary: result.summary, diff, current: { version: cur.version, updatedDate: cur.updatedDate } });
      }
      if (result.errors.length) return json({ ok: false, valid: false, errors: result.errors, warnings: result.warnings, message: "檢核未通過，未發佈" }, 422);
      const note = typeof body.note === "string" ? body.note.slice(0, 200) : "";
      const published = await publishConfig(db, JSON.stringify(cfg), note);
      return json({ ok: true, ...published, warnings: result.warnings });
    }

    if (path === "/api/admin/history") {
      const id = url.searchParams.get("id");
      if (id) {
        const row = await db.prepare("SELECT id, version, config_json, created_at FROM config_history WHERE id = ?").bind(Number(id)).first();
        if (!row) return json({ ok: false, message: "找不到該版本" }, 404);
        return json({ ok: true, version: row.version, createdAt: toTaiwanDateTime(row.created_at), config: JSON.parse(row.config_json) });
      }
      const { results } = await db
        .prepare("SELECT id, version, note, created_at, length(config_json) AS size FROM config_history ORDER BY id DESC")
        .all();
      const cur = await db.prepare("SELECT version FROM site_config WHERE id = 1").first();
      return json({
        ok: true,
        currentVersion: cur ? cur.version : 0,
        items: results.map((r) => ({ id: r.id, version: r.version, note: r.note || "", createdAt: toTaiwanDateTime(r.created_at), size: r.size })),
      });
    }

    if (path === "/api/admin/restore") {
      if (request.method !== "POST") return json({ ok: false }, 405);
      const body = await readJsonBody(request);
      const row = await db.prepare("SELECT version, config_json FROM config_history WHERE id = ?").bind(Number(body?.id)).first();
      if (!row) return json({ ok: false, message: "找不到該版本" }, 404);
      const published = await publishConfig(db, row.config_json, `還原自 v${row.version}`);
      return json({ ok: true, ...published });
    }
  } catch (err) {
    return json({ ok: false, message: err?.message || "伺服器錯誤" }, err?.status || 500);
  }

  return json({ ok: false, message: "找不到此 API" }, 404);
}

/* ------------------------------ 入口 ------------------------------ */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/health") return handleHealth(env);
    if (path === "/api/bootstrap") return handleBootstrap(request, env);
    if (path.startsWith("/api/admin/")) return handleAdmin(request, env, url, path);
    if (path.startsWith("/api/")) return json({ ok: false, message: "找不到此 API" }, 404);

    // 中文網址 /管理 → 後台頁面（實際檔案在 public/admin/）
    let decoded = path;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      /* 保持原樣 */
    }
    if (decoded === "/管理" || decoded === "/管理/") {
      const res = await env.ASSETS.fetch(new Request(new URL("/admin/", url), request));
      const headers = new Headers(res.headers);
      headers.set("X-Robots-Tag", "noindex, nofollow");
      return new Response(res.body, { status: res.status, headers });
    }

    return env.ASSETS.fetch(request);
  },
};
