export async function onRequestGet(context) {
  const db = context.env.DB;
  const result = {
    ok: true,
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

  return new Response(JSON.stringify(result), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
