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

## JSON 綁卡與通路限制欄位
- `paymentMethods[].bindableCards`（選填）：該行動支付可綁定的信用卡 `id` 陣列（省略表示不限；可搭配 `bindableNote` 說明）。
- `paymentRestrictions`（頂層選填陣列）：店家 × 支付（`paymentId: "direct"` 為直接刷卡）的可用卡限制，格式為 `{ merchantId, paymentId, allowedCards, note }`。
  - 前端選支付時先以 `bindableCards` 過濾卡片，選店家後再與 `paymentRestrictions[].allowedCards` 取交集；不支援或 `allowedCards` 為空（`[]`）的組合會灰掉並顯示 `note`。

## 部署
推送到 `main` 即由 Cloudflare 自動建置部署。

## 後台密碼
Cloudflare → Workers & Pages → `card` → Settings → Variables and Secrets → 新增 **Secret**，名稱 `ADMIN_PASSWORD`。

## 更新卡片資料
`/管理` 登入 → 下載目前 JSON 與 AI 提示詞 → 交給 AI 整理 → 上傳並檢查 → 確認發佈（秒級生效，可從歷史還原）。
