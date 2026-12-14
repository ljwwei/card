# 信用卡回饋整理網站（建置中）

本專案採用 **GitHub + Cloudflare Workers（Static Assets + Git Builds）+ Cloudflare D1** 架構：

- **自動部署**：於 Cloudflare Worker `card` 的 **Settings → Builds** 連接 GitHub `ljwwei/card`（`main` 分支），每次推送即自動執行 `npx wrangler deploy` 部署。
- **設定檔**：`wrangler.jsonc`（Worker 名稱 `card`，靜態資源目錄 `public/`，API 入口 `src/worker.js`）。
- **資料庫**：Cloudflare D1（綁定變數名稱 `DB`，資料表定義見 `schema.sql`）。
  - 累計瀏覽人次統計（`site_stats`）
  - 單一 JSON 回饋規則設定檔（`site_config`）與歷史版本備份（`config_history`）
