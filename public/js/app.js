(function () {
  "use strict";

  const E = window.CardEngine;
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

  const money = (v) => (Math.round(v * 100) / 100).toLocaleString("zh-TW");
  const pct = (v) => String(Math.round(v * 100) / 100) + "%";
  const spendFmt = (v) => Math.round(v).toLocaleString("zh-TW");

  const state = {
    config: { cards: [], paymentMethods: [], merchants: [], merchantCategories: [], paymentRestrictions: [], meta: {} },
    idx: E.buildIndex({}),
    cardId: null,
    noCard: false,
    options: {},
    paymentId: null,
    merchantId: null,
    amount: 0,
    amountError: "",
    cardQuery: "",
    merchantQuery: "",
    merchantAutoResetMsg: "",
    category: "",
  };

  function rerenderAll() {
    renderCards();
    renderCardOptions();
    renderPayments();
    renderMerchants();
    renderResult();
  }

  /* ------------------------------ 步驟 1：信用卡 ------------------------------ */

  function renderCards() {
    const box = $("cardList");
    box.replaceChildren();
    const cards = state.config.cards;
    if (!cards.length) {
      box.append(h("div", { class: "empty-note" }, "尚未匯入信用卡資料。"));
      return;
    }

    const allowed = E.getAllowedCards(state.config, state.paymentId, state.merchantId, state.idx);
    const list = cards.filter((c) => E.matchesQuery([c.bank, c.name, c.bank + c.name].concat(c.aliases || []).join(" "), state.cardQuery));

    const showNone = E.matchesQuery("不使用信用卡 只查行動支付", state.cardQuery);
    if (showNone) {
      box.append(
        h("div", { class: "pill-wrap" },
          h("button", { class: "pill", type: "button", "aria-pressed": String(state.noCard), onclick: () => chooseCard(null) }, "不使用信用卡（只查行動支付）"))
      );
    }
    if (!list.length) {
      box.append(h("div", { class: "empty-note" }, "找不到符合的信用卡。"));
      return;
    }

    const groups = new Map();
    list.forEach((c) => {
      if (!groups.has(c.bank)) groups.set(c.bank, []);
      groups.get(c.bank).push(c);
    });

    groups.forEach((cs, bank) => {
      box.append(
        h("div", { class: "group-title" }, bank),
        h("div", { class: "pill-wrap" },
          cs.map((c) => {
            const ok = allowed.allowedSet.has(c.id);
            let reason = "";
            let tag = "";
            if (!ok) {
              if (allowed.bindableSet && !allowed.bindableSet.has(c.id)) {
                reason = allowed.bindableNote || "所選行動支付無法綁定此卡";
                tag = "不可綁";
              } else {
                reason = (allowed.restriction && allowed.restriction.note) || "所選店家／支付不支援此卡";
                tag = "不可用";
              }
            }
            return h("button", {
              class: "pill" + (ok ? "" : " blocked"),
              type: "button",
              title: reason || null,
              "aria-pressed": String(state.cardId === c.id),
              onclick: () => chooseCard(c.id),
            }, c.name, tag && h("span", { class: "pill-tag" }, tag));
          }))
      );
    });

    let noteEl = $("cardInlineNote");
    if (!noteEl) {
      noteEl = h("div", { id: "cardInlineNote" });
      $("cardList").insertAdjacentElement("afterend", noteEl);
    }
    noteEl.replaceChildren();
    if (allowed.restriction && allowed.restriction.note && (allowed.restrictionEmpty || allowed.allowedCardIds.length < cards.length)) {
      noteEl.append(
        h("div", { class: "inline-note" + (allowed.restrictionEmpty ? " bad" : " warn") },
          (allowed.restrictionEmpty ? "🚫 " : "⚠️ ") + allowed.restriction.note)
      );
    } else if (state.paymentId && allowed.bindableNote && allowed.bindableSet && allowed.bindableSet.size < cards.length) {
      noteEl.append(h("div", { class: "inline-note info" }, "ℹ️ " + allowed.bindableNote));
    }
  }

  function chooseCard(id) {
    state.cardId = id;
    state.noCard = id === null;
    state.options = {};
    if (id) {
      const card = state.idx.cardById[id];
      if (card) state.options = E.resolveOptions(card, {});
    }
    rerenderAll();
  }

  function renderCardOptions() {
    const box = $("cardOptions");
    box.replaceChildren();
    const card = state.cardId ? state.idx.cardById[state.cardId] : null;
    if (!card) return;
    if (card.options && card.options.length) {
      box.append(
        h("div", { class: "options-box" },
          card.options.map((opt) =>
            h("div", {},
              h("div", { class: "opt-label" }, opt.label),
              h("div", { class: "pill-wrap" },
                opt.choices.map((ch) =>
                  h("button", {
                    class: "pill", type: "button",
                    "aria-pressed": String(state.options[opt.key] === ch.value),
                    onclick: () => {
                      state.options[opt.key] = ch.value;
                      renderCardOptions();
                      renderResult();
                    },
                  }, ch.label)))
            )))
      );
    }
    if (card.note) box.append(h("div", { class: "card-note" }, card.note));
  }

  /* ------------------------------ 步驟 2：行動支付 ------------------------------ */

  function renderPayments() {
    const box = $("payList");
    const directCheck = state.cardId
      ? E.checkCombination(state.config, { cardId: state.cardId, paymentId: null, merchantId: state.merchantId }, state.idx)
      : (() => {
          const r = E.getRestriction(state.config, state.merchantId, E.DIRECT, state.idx);
          if (r && Array.isArray(r.allowedCards) && r.allowedCards.length === 0) {
            return { allowed: false, note: r.note || "此店家不支援直接刷卡", reasonType: "restriction-empty" };
          }
          return { allowed: true, restriction: r };
        })();

    const pills = [
      h("button", {
        class: "pill" + (directCheck.allowed ? "" : " blocked"),
        type: "button",
        title: directCheck.allowed ? null : directCheck.note,
        "aria-pressed": String(state.paymentId === null),
        onclick: () => choosePayment(null),
      }, "不使用行動支付（直接刷卡）", !directCheck.allowed && h("span", { class: "pill-tag" }, "不可用")),
    ];

    let anyBlocked = !directCheck.allowed;
    state.config.paymentMethods.forEach((p) => {
      const check = E.checkCombination(state.config, { cardId: state.cardId, paymentId: p.id, merchantId: state.merchantId }, state.idx);
      const blocked = !check.allowed;
      if (blocked) anyBlocked = true;
      let tag = "";
      if (blocked) tag = check.reasonType === "unbindable" ? "不可綁此卡" : "不可用";
      else if (check.accountOnly) tag = "限帳戶";
      pills.push(
        h("button", {
          class: "pill" + (blocked ? " blocked" : ""),
          type: "button",
          title: blocked ? check.note : (check.accountOnly && check.restriction ? check.restriction.note : p.bindableNote || null),
          "aria-pressed": String(state.paymentId === p.id),
          onclick: () => choosePayment(p.id),
        }, p.name, tag && h("span", { class: "pill-tag" + (check.accountOnly && !blocked ? " warn" : "") }, tag))
      );
    });

    box.replaceChildren(...pills);

    // 行動支付區塊下方補充說明（綁卡／通路限制）
    let noteEl = $("payInlineNote");
    if (!noteEl) {
      noteEl = h("div", { id: "payInlineNote" });
      $("stepPay").append(noteEl);
    }
    noteEl.replaceChildren();
    const selPm = state.paymentId ? state.idx.payById[state.paymentId] : null;
    const selRestriction = E.getRestriction(state.config, state.merchantId, state.paymentId || E.DIRECT, state.idx);
    const selCheck = E.checkCombination(state.config, { cardId: state.cardId, paymentId: state.paymentId, merchantId: state.merchantId }, state.idx);
    if (!selCheck.allowed && selCheck.note) {
      noteEl.append(h("div", { class: "inline-note bad" }, "🚫 " + selCheck.note));
    } else if (selRestriction && selRestriction.note) {
      noteEl.append(h("div", { class: "inline-note info" }, "ℹ️ " + selRestriction.note));
    } else if (selPm && selPm.bindableNote) {
      noteEl.append(h("div", { class: "inline-note info" }, "ℹ️ " + selPm.bindableNote));
    } else if (anyBlocked) {
      noteEl.append(h("div", { class: "inline-note muted-note" }, "灰底項目表示目前卡片或店家不支援，點選可查看原因。"));
    }
  }

  function choosePayment(id) {
    state.paymentId = id;
    rerenderAll();
  }

  /* ------------------------------ 步驟 3：店家 ------------------------------ */

  function renderMerchants() {
    const cfg = state.config;
    const visibleMerchants = cfg.merchants.filter((m) => m.hidden !== true);
    const catBox = $("categoryChips");
    const usedCats = cfg.merchantCategories.filter((c) => visibleMerchants.some((m) => m.category === c.id));
    if (state.category && !usedCats.some((c) => c.id === state.category)) {
      state.category = "";
    }
    catBox.replaceChildren();
    if (usedCats.length > 1) {
      catBox.append(h("button", { class: "pill", type: "button", "aria-pressed": String(state.category === ""), onclick: () => setCategory("") }, "全部"));
      usedCats.forEach((c) => catBox.append(h("button", { class: "pill", type: "button", "aria-pressed": String(state.category === c.id), onclick: () => setCategory(c.id) }, c.name)));
    }

    const catName = {};
    cfg.merchantCategories.forEach((c) => (catName[c.id] = c.name));
    const checkMerchants = Boolean(state.cardId || state.paymentId);
    const makeMerchantPill = (m, isQuick) => {
      let blocked = false;
      let reason = "";
      if (checkMerchants) {
        const c = E.checkCombination(state.config, { cardId: state.cardId, paymentId: state.paymentId, merchantId: m.id }, state.idx);
        if (!c.allowed) {
          blocked = true;
          reason = c.note || "目前組合不支援此店家";
        }
      }
      return h("button", {
        class: "pill" + (blocked ? " blocked" : ""),
        type: "button",
        "data-quick-merchant": isQuick ? m.id : null,
        title: reason || null,
        "aria-pressed": String(state.merchantId === m.id),
        onclick: () => chooseMerchant(m.id),
      }, m.name, blocked && h("span", { class: "pill-tag" }, "不可用"));
    };

    const quickBox = $("merchantQuick");
    if (quickBox) {
      const quickPills = [
        h("button", {
          class: "pill",
          type: "button",
          "data-quick-merchant": "general",
          "aria-pressed": String(state.merchantId === null),
          onclick: () => chooseMerchant(null),
        }, "一般消費（未指定店家）"),
      ];
      const insMerchant = state.idx.merchantById["insurance-premium"];
      if (insMerchant) quickPills.push(makeMerchantPill(insMerchant, true));
      quickBox.replaceChildren(...quickPills);
    }

    const box = $("merchantList");
    box.replaceChildren();
    const q = state.merchantQuery;
    const hintEl = $("merchantSearchHint");
    if (hintEl) {
      hintEl.textContent = state.merchantAutoResetMsg;
      hintEl.hidden = !state.merchantAutoResetMsg;
    }

    const list = visibleMerchants.filter(
      (m) => (!state.category || m.category === state.category) &&
        E.matchesQuery([m.name].concat(m.aliases || [], catName[m.category] || "").join(" "), q)
    );
    const matchesGeneral = E.matchesQuery("一般消費 未指定店家 其他", q);
    if (!list.length) {
      if (state.category && q.trim()) {
        const allCount = visibleMerchants.filter((m) =>
          E.matchesQuery([m.name].concat(m.aliases || [], catName[m.category] || "").join(" "), q)
        ).length;
        if (allCount > 0) {
          box.append(
            h("div", { class: "empty-note" },
              `在「${catName[state.category] || state.category}」分類中找不到「${q.trim()}」（其他分類共有 ${allCount} 筆）。`,
              h("button", { class: "btn small", type: "button", style: "margin-left:8px", onclick: () => setCategory("") }, "切回「全部」查看"))
          );
          return;
        }
      }
      if (matchesGeneral && q.trim()) {
        box.append(h("div", { class: "empty-note" }, "請直接點選上方「一般消費（未指定店家）」。"));
        return;
      }
      box.append(h("div", { class: "empty-note" }, visibleMerchants.length ? "找不到符合的店家。" : "尚未匯入店家資料，可使用「一般消費」。"));
      return;
    }

    const groups = new Map();
    list.forEach((m) => {
      const key = catName[m.category] || "其他";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(m);
    });
    groups.forEach((ms, title) => {
      box.append(
        h("div", { class: "group-title" }, title),
        h("div", { class: "pill-wrap" }, ms.map((m) => makeMerchantPill(m, false)))
      );
    });
  }

  function setCategory(id) {
    state.category = id;
    state.merchantAutoResetMsg = "";
    renderMerchants();
  }

  function chooseMerchant(id) {
    state.merchantId = id;
    rerenderAll();
  }

  /* ------------------------------ 步驟 4：金額 ------------------------------ */

  function parseAmountInput(raw) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return { valid: true, value: 0, error: "" };
    const normalized = trimmed.replace(/[,\s，]/g, "");
    if (normalized.startsWith("-")) {
      return { valid: false, value: 0, error: "消費金額不可為負數，請輸入正整數。" };
    }
    if (normalized.includes(".")) {
      return { valid: false, value: 0, error: "請輸入整數金額（不支援小數點，未自動改寫）。" };
    }
    if (!/^\d+$/.test(normalized)) {
      return { valid: false, value: 0, error: "請輸入有效的正整數金額（僅限數字）。" };
    }
    if (normalized.length > 9) {
      return { valid: false, value: 0, error: "消費金額上限為 999,999,999 元。" };
    }
    const n = Number(normalized);
    if (!Number.isFinite(n) || n <= 0) {
      return { valid: false, value: 0, error: "請輸入大於 0 的消費金額。" };
    }
    return { valid: true, value: n, error: "" };
  }

  function applyAmountValidity(input, error) {
    state.amountError = error || "";
    input.setCustomValidity(state.amountError);
    input.classList.toggle("is-invalid", Boolean(state.amountError));
    input.setAttribute("aria-invalid", String(Boolean(state.amountError)));
    const msgEl = $("amountMsg");
    if (msgEl) {
      msgEl.textContent = state.amountError;
      msgEl.hidden = !state.amountError;
    }
  }

  function setAmount(n, syncInput) {
    const input = $("amount");
    state.amount = n;
    applyAmountValidity(input, "");
    if (syncInput) input.value = n ? n.toLocaleString("en-US") : "";
    renderResult();
  }

  function initAmount() {
    const input = $("amount");
    input.addEventListener("input", () => {
      const parsed = parseAmountInput(input.value);
      state.amount = parsed.valid ? parsed.value : 0;
      applyAmountValidity(input, parsed.error);
      renderResult();
    });
    input.addEventListener("blur", () => {
      const parsed = parseAmountInput(input.value);
      if (parsed.valid && parsed.value > 0) {
        input.value = parsed.value.toLocaleString("en-US");
      }
    });
    const q = $("quick");
    [100, 500, 1000, 3000, 5000, 10000, 30000].forEach((v) =>
      q.append(h("button", { class: "pill", type: "button", onclick: () => setAmount(v, true) }, v.toLocaleString("zh-TW")))
    );
    q.append(h("button", { class: "pill", type: "button", onclick: () => setAmount(0, true) }, "清除"));
  }

  /* ------------------------------ 結果 ------------------------------ */

  const MODE_LABEL = { base: "基本", override: "指定取代", bonus: "加碼" };

  function renderItem(it, amount) {
    const badges = [h("span", { class: "badge" }, it.fallback ? "超過上限改算基本" : MODE_LABEL[it.mode] || "")];
    if (it.capped) badges.push(h("span", { class: "badge warn" }, "已達上限"));
    if (it.requiresRegistration) badges.push(h("span", { class: "badge warn" }, "需登錄"));
    if (it.limited) badges.push(h("span", { class: "badge bad" }, "限量"));
    if (it.minAmount != null) badges.push(h("span", { class: "badge" }, `單筆滿 ${money(it.minAmount)} 元`));
    if (it.validUntil) badges.push(h("span", { class: "badge" }, `至 ${it.validUntil}`));

    const capParts = [];
    if (it.capReward != null) capParts.push(`${money(it.capReward)} ${it.unit}`);
    if (it.capSpend != null) capParts.push(`消費 ${spendFmt(it.capSpend)} 元`);
    const capLine = capParts.length
      ? `${it.capPeriod || ""}上限 ${capParts.join("／")}` + (it.maxSpend != null ? `（約刷 ${spendFmt(it.maxSpend)} 元封頂）` : "")
      : "";

    return h("div", { class: "item" + (it.fallback ? " fallback" : "") },
      h("div", { class: "item-top" },
        h("div", { class: "item-name" }, it.name),
        h("div", { class: "item-rate" }, pct(it.ratePercent))),
      h("div", { class: "item-calc" },
        amount > 0 ? `${spendFmt(it.spend)} 元 × ${pct(it.ratePercent)} = ${money(it.reward)} ${it.unit}` : `回饋單位：${it.unit}`),
      h("div", { class: "item-badges" }, badges),
      capLine && h("div", { class: "item-note" }, capLine),
      it.note && h("div", { class: "item-note" }, it.note)
    );
  }

  function renderSide(side, amount) {
    if (side.excluded) {
      return h("div", { class: "excl-note" }, `此情境不計回饋：${side.excluded.name}${side.excluded.note ? "（" + side.excluded.note + "）" : ""}`);
    }
    if (!side.items.length) return h("div", { class: "zero-note" }, "沒有符合此店家／條件的回饋規則（以 0% 計算）。");
    return side.items.map((it) => renderItem(it, amount));
  }

  const MODE_TEXT = { card: "信用卡・直接刷卡", "card+payment": "信用卡 + 行動支付", payment: "單查行動支付" };

  function renderResult() {
    const body = $("resultBody");
    const resultEl = $("result");
    body.replaceChildren();
    resultEl.classList.remove("is-blocked");
    resultEl.classList.toggle("is-error", Boolean(state.amountError));
    const hasChoice = state.cardId || state.paymentId;
    if (!hasChoice) {
      $("handleMain").textContent = "預估回饋";
      $("handleSub").textContent = "請先選擇信用卡或行動支付";
      body.append(h("div", { class: "res-empty" }, state.config.cards.length || state.config.paymentMethods.length
        ? "請先選擇信用卡或行動支付，再選店家與金額。"
        : "尚未匯入回饋資料。"));
      return;
    }

    const r = E.calculate(state.config, {
      cardId: state.cardId,
      options: state.options,
      paymentId: state.paymentId,
      merchantId: state.merchantId,
      amount: state.amount,
    });
    if (r.mode === "none") return;

    // 組合受限／不支援
    if (r.blocked) {
      resultEl.classList.add("is-blocked");
      $("handleMain").textContent = "此組合無法使用";
      $("handleSub").textContent = `${r.blocked.title}・${r.merchant.name}`;

      const actions = [];
      if (r.blocked.allowedCardIds.length) {
        actions.push(
          h("div", { class: "blocked-actions" },
            h("div", { class: "small muted" }, "可改選支援此組合的信用卡："),
            h("div", { class: "pill-wrap" },
              r.blocked.allowedCardIds.map((cid) => {
                const c = state.idx.cardById[cid];
                return c && h("button", { class: "pill", type: "button", onclick: () => chooseCard(cid) }, `${c.bank} ${c.name}`);
              })))
        );
      }
      const quickBtns = [];
      if (r.blocked.canUseAccountOnly && r.payment) {
        quickBtns.push(h("button", { class: "btn small", type: "button", onclick: () => chooseCard(null) }, `改單查 ${r.payment.name}（帳戶／餘額）`));
      }
      if (r.card && r.payment && r.merchant.id !== E.GENERAL.id) {
        const directOk = E.checkCombination(state.config, { cardId: r.card.id, paymentId: null, merchantId: r.merchant.id }, state.idx).allowed;
        if (directOk) {
          quickBtns.push(h("button", { class: "btn small", type: "button", onclick: () => choosePayment(null) }, `改為直接刷 ${r.card.name}`));
        }
      }
      if (quickBtns.length) actions.push(h("div", { class: "blocked-actions pill-wrap" }, quickBtns));

      body.append(
        h("div", { class: "res-mode" }, `${MODE_TEXT[r.mode]}・${r.merchant.name}`),
        h("div", { class: "blocked-box" },
          h("div", { class: "blocked-title" }, "🚫 " + r.blocked.title),
          h("div", { class: "blocked-note" }, r.blocked.note)),
        ...actions
      );
      return;
    }

    const hasAmount = r.amount > 0;
    const bigText = hasAmount ? `NT$ ${money(r.totalValue)}` : pct(r.effectiveRate);
    $("handleMain").textContent = state.amountError
      ? "金額格式有誤"
      : hasAmount
        ? `預估回饋 NT$ ${money(r.totalValue)}（${pct(r.effectiveRate)}）`
        : `回饋率 ${pct(r.effectiveRate)}`;
    $("handleSub").textContent = `${MODE_TEXT[r.mode]}・${r.merchant.name}`;

    let subText = hasAmount ? "預估回饋（點數依設定折合現金）" : "合計回饋率；輸入消費金額後可試算實際回饋";
    if (r.mode === "payment" && r.bestScenario) {
      const bestSummary = hasAmount
        ? `NT$ ${money(r.bestScenario.totalValue)}（實質 ${pct(r.bestScenario.effectiveRate)}）`
        : pct(r.bestScenario.nominalRate);
      subText = `上方為基本回饋（不限付款來源）；改用「${r.bestScenario.label}」最高約 ${bestSummary}`;
    }

    body.append(
      h("div", { class: "res-mode" }, `${MODE_TEXT[r.mode]}・${r.merchant.name}`),
      state.amountError && h("div", { class: "inline-note bad", style: "margin-top:8px" }, `⚠️ ${state.amountError}（目前僅顯示回饋率）`),
      h("div", { class: "res-total" },
        h("span", { class: "big" }, bigText),
        hasAmount && h("span", { class: "rate" }, `合計約 ${pct(r.effectiveRate)}`)),
      h("div", { class: "res-sub" }, subText),
      r.restrictionNote && h("div", { class: "inline-note info", style: "margin-top:10px" }, "ℹ️ 使用條件：" + r.restrictionNote)
    );

    if (r.mode === "payment") {
      r.scenarios.forEach((s) => {
        const capped = hasAmount && Math.abs(s.nominalRate - s.effectiveRate) > 0.01;
        body.append(
          h("div", { class: "scenario" + (s.isBest ? " best" : "") },
            h("div", { class: "scenario-head" },
              h("span", { class: "title" }, s.label, s.isBest && h("span", { class: "badge good", style: "margin-left:6px" }, "回饋最高")),
              h("span", { class: "comp-sum" }, hasAmount ? `約 NT$ ${money(s.totalValue)}（${capped ? "實質 " : ""}${pct(s.effectiveRate)}）` : pct(s.nominalRate))),
            h("div", { class: "desc" }, s.desc),
            renderSide(s.side, r.amount))
        );
      });
    } else {
      r.components.forEach((c) => {
        body.append(
          h("div", { class: "component" },
            h("div", { class: "comp-head" },
              h("div", {}, h("h3", {}, c.title), h("div", { class: "sub" }, c.subtitle)),
              h("div", { class: "comp-sum" }, hasAmount ? `約 NT$ ${money(c.side.value)}` : pct(c.side.nominalRate))),
            renderSide(c.side, r.amount))
        );
      });
    }

    if (r.tips.length) {
      body.append(
        h("div", { class: "tips" },
          r.tips.map((t) =>
            h("div", { class: "tip " + t.type },
              h("div", { class: "tip-title" }, (t.type === "better" ? "💡 " : "ℹ️ ") + t.title),
              h("div", {}, t.text))))
      );
    }

    const meta = state.config.meta || {};
    const [py, pm] = String(r.today || E.taiwanToday()).split("-");
    const periodLabel = `${py} Q${Math.floor((Number(pm) - 1) / 3) + 1}`;
    const notice = [`資料期別：${periodLabel}`, meta.notice].filter(Boolean).join("　");
    body.append(h("div", { class: "res-notice" }, notice || "實際回饋以各銀行與支付業者官方公告為準。"));
  }

  /* ------------------------------ 載入 ------------------------------ */

  function showBanner(text, isError, withRetry) {
    const inner = $("bannerInner");
    inner.className = "inner" + (isError ? " error" : "");
    inner.replaceChildren(text, withRetry ? h("button", { class: "btn small", type: "button", style: "margin-left:12px", onclick: load }, "重試") : "");
    $("banner").hidden = false;
  }

  function safeSession(op, key, val) {
    try {
      return op === "get" ? sessionStorage.getItem(key) : sessionStorage.setItem(key, val);
    } catch {
      return null;
    }
  }

  async function load() {
    $("banner").hidden = true;
    const counted = safeSession("get", "cardCounted") === "1";
    try {
      const res = await fetch("/api/bootstrap", { method: counted ? "GET" : "POST", cache: "no-store" });
      const data = await res.json();
      if (!data || !data.ok) throw new Error((data && data.reason) || "load failed");
      if (!counted) safeSession("set", "cardCounted", "1");
      const cfg = data.config || {};
      const merchants = (cfg.merchants || []).slice();
      const hasAnyData = (cfg.cards && cfg.cards.length) || (cfg.paymentMethods && cfg.paymentMethods.length);
      if (hasAnyData && !merchants.some((m) => m.id === "insurance-premium")) {
        merchants.push({ id: "insurance-premium", name: "保費", category: "insurance", hidden: true });
      }
      state.config = {
        meta: cfg.meta || {},
        cards: cfg.cards || [],
        paymentMethods: cfg.paymentMethods || [],
        merchants,
        merchantCategories: cfg.merchantCategories || [],
        paymentRestrictions: cfg.paymentRestrictions || [],
      };
      state.idx = E.buildIndex(state.config);
      $("updatedDate").textContent = data.updatedDate || "尚未更新";
      $("visitCount").textContent = typeof data.total === "number" ? data.total.toLocaleString("zh-TW") : "—";
      if (!state.config.cards.length && !state.config.paymentMethods.length) {
        showBanner("尚未匯入回饋資料，請稍後再來。", false, false);
      }
    } catch {
      showBanner("資料載入失敗，請檢查網路後重試。", true, true);
      $("visitCount").textContent = "—";
    }
    rerenderAll();
  }

  function init() {
    $("cardSearch").addEventListener("input", (e) => {
      state.cardQuery = e.target.value;
      renderCards();
    });
    $("merchantSearch").addEventListener("input", (e) => {
      state.merchantQuery = e.target.value;
      if (state.merchantQuery.trim() && state.category) {
        const prev = state.idx.categoryById[state.category];
        state.category = "";
        state.merchantAutoResetMsg = `已自動切回「全部」分類搜尋${prev ? "（原篩選：" + prev.name + "）" : ""}`;
      } else if (!state.merchantQuery.trim()) {
        state.merchantAutoResetMsg = "";
      }
      renderMerchants();
    });
    $("resultHandle").addEventListener("click", () => {
      const box = $("result");
      const open = box.classList.toggle("open");
      $("resultHandle").setAttribute("aria-expanded", String(open));
    });
    initAmount();
    load();
  }

  init();
})();
