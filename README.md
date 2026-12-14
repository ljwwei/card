# 信用卡回饋計算網站

**GitHub + Cloudflare Workers（Static Assets＋Git 自動部署）+ Cloudflare D1**

| 路徑 | 說明 |
| --- | --- |
| `public/index.html`、`public/js/app.js` | 主網頁（信用卡 → 行動支付 → 店家 → 金額） |
| `public/js/engine.js` | 回饋計算引擎（純前端，不消耗 Worker 請求） |
| `public/admin/` | 後台頁面，網址 `/管理`（也可用 `/admin/`） |
| `public/ai-prompt.txt` | 給 Muse 等 AI 的格式規格與提示詞 |
| `src/worker.js` | API：`/api/bootstrap`、`/api/admin/*` |
| `src/validate.js` | 上傳 JSON 的驗證與差異比對 |
| `src/auth.js` | 後台登入（密碼讀自 Secret `ADMIN_PASSWORD`） |
| `wrangler.jsonc` | Worker 設定與 D1 綁定（`DB` → `card-db`） |

## 部署
推送到 `main` 即由 Cloudflare 自動建置部署。

## 後台密碼
Cloudflare → Workers & Pages → `card` → Settings → Variables and Secrets → 新增 **Secret**，名稱 `ADMIN_PASSWORD`。

## 更新卡片資料
`/管理` 登入 → 下載目前 JSON 與 AI 提示詞 → 交給 AI 整理 → 上傳並檢查 → 確認發佈（秒級生效，可從歷史還原）。
