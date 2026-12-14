function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

async function ensureStatsTable(db) {
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS site_stats (key TEXT PRIMARY KEY, value INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT (datetime('now')))"
    )
    .run();
}

async function handleHealth(env) {
  const db = env.DB;
  const result = {
    ok: true,
    runtime: "cloudflare-workers",
    d1Bound: Boolean(db),
    tablesReady: false,
    totalVisits: null,
    timestamp: new Date().toISOString(),
  };

  if (db) {
    try {
      const row = await db
        .prepare("SELECT value FROM site_stats WHERE key = 'total_visits'")
        .first();
      result.tablesReady = row !== null;
      result.totalVisits = row ? Number(row.value) : 0;
    } catch (err) {
      result.tablesReady = false;
      result.error = err?.message || "D1 query failed";
    }
  }

  return jsonResponse(result);
}

async function handleVisits(request, env) {
  const db = env.DB;
  if (!db) {
    return jsonResponse({ ok: false, reason: "DB_NOT_BOUND", total: null }, 503);
  }

  if (request.method === "GET") {
    try {
      await ensureStatsTable(db);
      const row = await db
        .prepare("SELECT value FROM site_stats WHERE key = 'total_visits'")
        .first();
      return jsonResponse({ ok: true, total: row ? Number(row.value) : 0 });
    } catch (err) {
      return jsonResponse(
        { ok: false, reason: "DB_ERROR", message: err?.message || "Query failed", total: null },
        500
      );
    }
  }

  if (request.method === "POST") {
    try {
      await ensureStatsTable(db);
      const row = await db
        .prepare(
          "INSERT INTO site_stats (key, value, updated_at) VALUES ('total_visits', 1, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = value + 1, updated_at = datetime('now') RETURNING value"
        )
        .first();
      return jsonResponse({ ok: true, total: row ? Number(row.value) : 1 });
    } catch (err) {
      return jsonResponse(
        { ok: false, reason: "DB_ERROR", message: err?.message || "Update failed", total: null },
        500
      );
    }
  }

  return jsonResponse({ ok: false, reason: "METHOD_NOT_ALLOWED" }, 405);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      if (request.method !== "GET") {
        return jsonResponse({ ok: false, reason: "METHOD_NOT_ALLOWED" }, 405);
      }
      return handleHealth(env);
    }

    if (url.pathname === "/api/visits") {
      return handleVisits(request, env);
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("Not Found", { status: 404 });
  },
};
