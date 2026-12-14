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

export async function onRequestGet(context) {
  const db = context.env.DB;
  if (!db) {
    return jsonResponse({ ok: false, reason: "DB_NOT_BOUND", total: null }, 503);
  }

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

export async function onRequestPost(context) {
  const db = context.env.DB;
  if (!db) {
    return jsonResponse({ ok: false, reason: "DB_NOT_BOUND", total: null }, 503);
  }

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
