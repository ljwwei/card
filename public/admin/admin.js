(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    Object.keys(props || {}).forEach((k) => {
      const v = props[k];
      if (v == null || v === false) return;
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    });
    kids.flat(Infinity).forEach((c) => {
      if (c == null || c === false) return;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    });
    return el;
  }

  async function api(path, options) {
    const opts = Object.assign({ credentials: "same-origin", headers: {} }, options || {});
    if (opts.body !== undefined && typeof opts.body !== "string") {
      opts.body = JSON.stringify(opts.body);
      opts.headers["content-type"] = "application/json";
    }
    const res = await fetch(path, opts);
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = { ok: false, message: `伺服器回應異常（HTTP ${res.status}）` };
    }
    data._status = res.status;
    return data;
  }

  function setMsg(id, text, kind) {
    const el = $(id);
    el.textContent = text || "";
    el.className = "msg" + (kind ? " " + kind : "");
  }

  /* ------------------------------ 登入 ------------------------------ */

  function showLogin() {
    $("adminView").hidden = true;
    $("loginView").hidden = false;
    $("password").focus();
  }

  async function showAdmin(info) {
    $("loginView").hidden = true;
    $("adminView").hidden = false;
    $("curVersion").textContent = info.version ? "v" + info.version : "尚未發佈";
    $("curDate").textContent = info.updatedDate || "—";
    loadHistory();
  }

  async function checkSession() {
    const data = await api("/api/admin/session");
    if (data.ok) showAdmin(data);
    else showLogin();
  }

  $("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("loginBtn").disabled = true;
    setMsg("loginMsg", "登入中…");
    const data = await api("/api/admin/login", { method: "POST", body: { password: $("password").value } });
    $("loginBtn").disabled = false;
    if (data.ok) {
      $("password").value = "";
      setMsg("loginMsg", "");
      const s = await api("/api/admin/session");
      showAdmin(s.ok ? s : {});
    } else {
      setMsg("loginMsg", data.message || "登入失敗", "error");
    }
  });

  $("logoutBtn").addEventListener("click", async () => {
    await api("/api/admin/logout", { method: "POST", body: {} });
    showLogin();
  });

  /* ------------------------------ 分頁（手機） ------------------------------ */

  const grid = document.querySelector(".admin-grid");
  grid.className = "admin-grid t1";
  $("tabs").addEventListener("click", (e) => {
    const btn = e.target.closest(".tab");
    if (!btn) return;
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === btn));
    grid.className = "admin-grid t" + btn.dataset.tab;
  });

  /* ------------------------------ 上傳 / 驗證 / 發佈 ------------------------------ */

  let validatedText = null;

  function invalidate() {
    validatedText = null;
    $("publishBtn").disabled = true;
  }

  function readFile(file) {
    if (!file) return;
    if (file.size > 1_800_000) {
      setMsg("uploadMsg", "檔案超過 1.8 MB，請精簡後再上傳。", "error");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      $("jsonText").value = String(reader.result || "").replace(/^\uFEFF/, "");
      $("dropText").textContent = `已載入：${file.name}`;
      setMsg("uploadMsg", "檔案已載入，請按「檢查格式」。");
      invalidate();
    };
    reader.readAsText(file, "utf-8");
  }

  $("fileInput").addEventListener("change", (e) => readFile(e.target.files[0]));
  const dz = $("dropzone");
  ["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("drag"); }));
  ["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("drag"); }));
  dz.addEventListener("drop", (e) => readFile(e.dataTransfer.files[0]));
  $("jsonText").addEventListener("input", invalidate);

  function parseLocal(text) {
    const cleaned = text.replace(/^\uFEFF/, "").trim();
    if (!cleaned) throw new Error("內容是空的，請先載入或貼上 JSON。");
    // AI 有時會把 JSON 包在 ``` 程式碼區塊裡
    const fenced = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    const src = fenced ? fenced[1] : cleaned;
    try {
      return { obj: JSON.parse(src), text: src };
    } catch (err) {
      throw new Error("JSON 語法錯誤：" + err.message + "（常見原因：多餘或缺少逗號、引號、括號）");
    }
  }

  function renderResult(data) {
    const box = $("resultBox");
    box.className = "";
    box.replaceChildren();
    const out = h("div", { class: "res-block" });

    if (data.errors && data.errors.length) {
      out.append(
        h("div", { class: "status-line bad" }, `檢查未通過：${data.errors.length} 個錯誤`),
        h("div", {}, h("h3", {}, "錯誤（請修正後重新上傳，可整段貼回給 AI 要求修改）"), h("ul", { class: "res-list err" }, data.errors.map((x) => h("li", {}, x))))
      );
    } else {
      out.append(h("div", { class: "status-line ok" }, "檢查通過，可以發佈。"));
    }
    if (data.warnings && data.warnings.length) {
      out.append(h("div", {}, h("h3", {}, `提醒（${data.warnings.length}）— 不影響發佈，建議確認`), h("ul", { class: "res-list warn" }, data.warnings.map((x) => h("li", {}, x)))));
    }
    if (data.diff) {
      const names = {
        cards: "信用卡",
        paymentMethods: "行動支付",
        merchants: "店家",
        merchantCategories: "店家分類",
        paymentRestrictions: "通路支付限制",
      };
      const rows = Object.keys(names).filter((k) => data.diff[k]).map((k) => {
        const d = data.diff[k];
        const detail = [];
        if (d.added.length) detail.push("新增：" + d.added.slice(0, 12).join("、") + (d.added.length > 12 ? "…" : ""));
        if (d.removed.length) detail.push("移除：" + d.removed.slice(0, 12).join("、") + (d.removed.length > 12 ? "…" : ""));
        if (d.changed.length) detail.push("修改：" + d.changed.slice(0, 12).join("、") + (d.changed.length > 12 ? "…" : ""));
        return h("tr", {},
          h("td", {}, names[k]),
          h("td", {}, `${d.before} → ${d.after}`),
          h("td", { class: "diff-names" }, detail.length ? detail.map((t) => h("div", {}, t)) : "無變更"));
      });
      out.append(
        h("div", {},
          h("h3", {}, "與目前線上版本比較"),
          h("table", { class: "diff-table" }, h("thead", {}, h("tr", {}, h("th", {}, "項目"), h("th", {}, "數量"), h("th", {}, "異動"))), h("tbody", {}, rows)))
      );
    }
    box.append(out);
  }

  $("validateBtn").addEventListener("click", async () => {
    invalidate();
    let parsed;
    try {
      parsed = parseLocal($("jsonText").value);
    } catch (err) {
      setMsg("uploadMsg", err.message, "error");
      return;
    }
    setMsg("uploadMsg", "檢查中…");
    const data = await api("/api/admin/validate", { method: "POST", body: { config: parsed.obj } });
    if (data._status === 401) return showLogin();
    if (!data.ok) return setMsg("uploadMsg", data.message || "檢查失敗", "error");
    renderResult(data);
    if (data.valid) {
      validatedText = parsed.text;
      $("publishBtn").disabled = false;
      setMsg("uploadMsg", "檢查通過，請確認右側變更摘要後按「確認發佈」。", "ok");
    } else {
      setMsg("uploadMsg", "檢查未通過，請看右側錯誤清單。", "error");
    }
  });

  $("publishBtn").addEventListener("click", async () => {
    if (!validatedText) return;
    if (!confirm("確定要發佈嗎？發佈後主網頁會立即套用新資料（舊版本會保留在歷史中，可還原）。")) return;
    $("publishBtn").disabled = true;
    setMsg("uploadMsg", "發佈中…");
    const data = await api("/api/admin/publish", { method: "POST", body: { config: JSON.parse(validatedText), note: $("noteInput").value.trim() } });
    if (data._status === 401) return showLogin();
    if (!data.ok) {
      setMsg("uploadMsg", data.message || "發佈失敗", "error");
      if (data.errors) renderResult(data);
      return;
    }
    setMsg("uploadMsg", `已發佈為 v${data.version}，主網頁資料更新日期：${data.updatedDate}`, "ok");
    $("curVersion").textContent = "v" + data.version;
    $("curDate").textContent = data.updatedDate;
    $("noteInput").value = "";
    validatedText = null;
    loadHistory();
  });

  /* ------------------------------ 下載 / AI 範本 ------------------------------ */

  function downloadJson(obj, filename) {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
    const a = h("a", { href: URL.createObjectURL(blob), download: filename });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = h("textarea", { style: "position:fixed;opacity:0" });
      ta.value = text;
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    }
  }

  const stamp = () => new Date().toISOString().slice(0, 10).replaceAll("-", "");

  $("downloadCurrent").addEventListener("click", async () => {
    const data = await api("/api/admin/config");
    if (data._status === 401) return showLogin();
    if (!data.ok) return setMsg("aiMsg", data.message || "下載失敗", "error");
    downloadJson(data.config, `cards-config-${stamp()}.json`);
    setMsg("aiMsg", "已下載目前線上 JSON。", "ok");
  });

  $("copyCurrent").addEventListener("click", async () => {
    const data = await api("/api/admin/config");
    if (data._status === 401) return showLogin();
    if (!data.ok) return setMsg("aiMsg", data.message || "讀取失敗", "error");
    const ok = await copyText(JSON.stringify(data.config, null, 2));
    setMsg("aiMsg", ok ? "已複製目前線上 JSON。" : "複製失敗，請改用下載。", ok ? "ok" : "error");
  });

  let promptCache = null;
  async function getPrompt() {
    if (promptCache) return promptCache;
    const res = await fetch("/ai-prompt.txt", { cache: "no-store" });
    promptCache = await res.text();
    $("promptPreview").value = promptCache;
    return promptCache;
  }

  $("copyPrompt").addEventListener("click", async () => {
    try {
      const ok = await copyText(await getPrompt());
      setMsg("aiMsg", ok ? "已複製 AI 提示詞，可直接貼給 Muse 等 AI。" : "複製失敗，請改用「下載提示詞檔」。", ok ? "ok" : "error");
    } catch {
      setMsg("aiMsg", "讀取提示詞失敗。", "error");
    }
  });
  document.querySelector("details").addEventListener("toggle", (e) => e.target.open && getPrompt());

  /* ------------------------------ 歷史 ------------------------------ */

  async function loadHistory() {
    const box = $("historyBox");
    const data = await api("/api/admin/history");
    if (data._status === 401) return showLogin();
    if (!data.ok) {
      box.textContent = data.message || "載入失敗";
      return;
    }
    box.replaceChildren();
    if (!data.items.length) {
      box.textContent = "目前沒有歷史版本。第一次發佈後會出現在這裡。";
      return;
    }
    data.items.forEach((it) => {
      const isCurrent = it.version === data.currentVersion;
      box.append(
        h("div", { class: "hist-item" },
          h("div", { class: "meta" },
            h("div", {}, `v${it.version}　`, isCurrent && h("span", { class: "badge good" }, "目前線上")),
            h("div", { class: "sub" }, `${it.createdAt}（台灣時間）・${(it.size / 1024).toFixed(1)} KB${it.note ? "・" + it.note : ""}`)),
          h("div", { class: "hist-actions" },
            h("button", { class: "btn small", type: "button", onclick: () => downloadHistory(it) }, "下載"),
            !isCurrent && h("button", { class: "btn small danger", type: "button", onclick: () => restore(it) }, "還原此版本")))
      );
    });
  }

  async function downloadHistory(it) {
    const data = await api("/api/admin/history?id=" + it.id);
    if (!data.ok) return setMsg("historyMsg", data.message || "下載失敗", "error");
    downloadJson(data.config, `cards-config-v${it.version}.json`);
  }

  async function restore(it) {
    if (!confirm(`確定要還原到 v${it.version} 嗎？主網頁會立即套用該版本資料。`)) return;
    const data = await api("/api/admin/restore", { method: "POST", body: { id: it.id } });
    if (data._status === 401) return showLogin();
    if (!data.ok) return setMsg("historyMsg", data.message || "還原失敗", "error");
    setMsg("historyMsg", `已還原並發佈為 v${data.version}，資料更新日期：${data.updatedDate}`, "ok");
    $("curVersion").textContent = "v" + data.version;
    $("curDate").textContent = data.updatedDate;
    loadHistory();
  }

  checkSession();
})();
