-- Cloudflare D1 資料表結構（參考用）
-- Worker 啟動時會自動 CREATE TABLE IF NOT EXISTS，一般不需要手動執行。
-- 綁定名稱：DB（見 wrangler.jsonc）

-- 1. 全站累計人次
CREATE TABLE IF NOT EXISTS site_stats (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO site_stats (key, value) VALUES ('total_visits', 0);

-- 2. 目前生效中的回饋設定檔（單一 JSON）；updated_at 為 UTC，主網頁顯示時換算為台灣日期
CREATE TABLE IF NOT EXISTS site_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL,
  note TEXT DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 3. 歷史版本（每次發佈或還原都新增一筆，保留最近 30 筆）
CREATE TABLE IF NOT EXISTS config_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version INTEGER NOT NULL,
  config_json TEXT NOT NULL,
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 4. 後台登入失敗次數（防暴力破解：連續 5 次錯誤鎖 15 分鐘）
CREATE TABLE IF NOT EXISTS admin_attempts (
  ip TEXT PRIMARY KEY,
  fails INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
