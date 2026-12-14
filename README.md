# 信用卡回饋整理網站（建置中）

本專案採用 **GitHub + Cloudflare Pages + Pages Functions + Cloudflare D1** 架構：

- **自動部署**：推送至 GitHub `main` 分支即自動觸發 Cloudflare Pages 部署。
- **靜態資源目錄**：`public/`（免建置步驟，Build command 留空，Build output directory 設為 `public`）。
- **後端 API**：`functions/`（Cloudflare Pages Functions 自動路由）。
- **資料庫**：Cloudflare D1（綁定變數名稱 `DB`，資料表定義見 `schema.sql`）。
  - 累計瀏覽人次統計（`site_stats`）
  - 單一 JSON 回饋規則設定檔（`site_config`）與歷史版本備份（`config_history`）
