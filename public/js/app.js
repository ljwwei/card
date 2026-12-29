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

  const MERCHANT_BATCH = 80;
  const COMPARE_BATCH = 20;
  const MY_CARDS_KEY = "card-rewards-my-cards-v1";

  function sanitizePublicText(text) {
    let s = String(text || "").trim();
    if (!s) return "";
    s = s.replace(/防呆[：:][\s\S]*$/g, "");
    s = s.replace(/[；;、,，\s]*見\s*paymentRestrictions/gi, "");
    s = s.replace(/paymentMethods\.bindableCards|bindableCards|paymentRestrictions|allowedCards|limited\s*=\s*true|\blimited\b/gi, "");
    s = s.replace(/未確認細節已寫於各卡\/支付\s*note。?/gi, "未確認細節請參閱各卡／支付說明。");
    s = s.replace(/各卡\/支付\s*note/gi, "各卡／支付說明");
    s = s.replace(/\bnote\b/gi, "說明");
    s = s.replace(/前端顯示紅色「限量」標籤[。.]?/g, "");
    s = s.replace(/前端/g, "");
    s = s.replace(/[；;、,，]\s*([；;。])/g, "$1");
    s = s.replace(/[；;、,，\s]+$/g, "");
    return s.trim();
  }

  function extractWeekdayTags(names) {
    const tags = [];
    const seen = new Set();
    const re = /(週[一二三四五六日]+|偶數日)/g;
    (names || []).forEach((name) => {
      const m = String(name || "").match(re);
      if (!m) return;
      m.forEach((tok) => {
        const label = tok === "偶數日" ? "限偶數日" : `限${tok}`;
        if (!seen.has(label)) {
          seen.add(label);
          tags.push(label);
        }
      });
    });
    return tags;
  }

  function isSwitchablePlanOption(card, opt) {
    if (!card || !opt) return false;
    if (card.id === "cathay-cube" && opt.key === "plan") return true;
    if (card.id === "taishin-richart" && opt.key === "scheme") return true;
    return false;
  }

  function isPersistentOption(opt, card) {
    if (isSwitchablePlanOption(card, opt)) return false;
    return !/領券|登錄/.test(String((opt && opt.label) || ""));
  }

  function sanitizeMyCardOpts(cardId, opts) {
    if (!opts || typeof opts !== "object") return {};
    const out = {};
    Object.keys(opts).forEach((k) => {
      if (cardId === "cathay-cube" && k === "plan") return;
      if (cardId === "taishin-richart" && k === "scheme") return;
      out[k] = opts[k];
    });
    return out;
  }

  function loadMyCards() {
    try {
      const raw = localStorage.getItem(MY_CARDS_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.cards && typeof parsed.cards === "object") {
        const cleaned = {};
        Object.keys(parsed.cards).forEach((cid) => {
          cleaned[cid] = sanitizeMyCardOpts(cid, parsed.cards[cid]);
        });
        return cleaned;
      }
      return {};
    } catch {
      return {};
    }
  }

  function saveMyCards(cardsMap) {
    try {
      localStorage.setItem(MY_CARDS_KEY, JSON.stringify({ cards: cardsMap }));
    } catch {
      /* ignore quota / privacy mode errors */
    }
  }

  function defaultModeSnapshot() {
    return {
      merchantId: null,
      merchantQuery: "",
      merchantAutoResetMsg: "",
      merchantSearchNoResult: false,
      merchantRenderLimit: MERCHANT_BATCH,
      category: "",
      amount: 0,
      amountRaw: "",
      amountError: "",
    };
  }

  const state = {
    config: { cards: [], paymentMethods: [], merchants: [], merchantCategories: [], paymentRestrictions: [], meta: {} },
    idx: E.buildIndex({}),
    loading: true,
    mode: "calc",
    modeState: {
      calc: defaultModeSnapshot(),
      compare: defaultModeSnapshot(),
    },
    comparePaymentFilter: "__all__",
    myCards: loadMyCards(),
    myCardsQuery: "",
    compareExpanded: new Set(),
    compareOptExpanded: new Set(),
    calcOptExpanded: new Set(),
    compareAcctExpanded: new Set(),
    calcAcctExpanded: new Set(),
    compareLimit: COMPARE_BATCH,
    cardId: null,
    noCard: false,
    options: {},
    cardOptionsMap: {},
    isHoliday: null,
    optInRules: new Set(),
    paymentId: null,
    merchantId: null,
    amount: 0,
    amountError: "",
    cardQuery: "",
    merchantQuery: "",
    merchantAutoResetMsg: "",
    merchantSearchNoResult: false,
    merchantRenderLimit: MERCHANT_BATCH,
    merchantLastTotal: 0,
    category: "",
  };

  function renderSkeleton(widths) {
    return h("div", { class: "skeleton-wrap", "aria-busy": "true" },
      widths.map((w) => h("div", { class: "skeleton-pill", style: `width:${w}px` })));
  }

  function clearMerchantSearch(shouldRerender) {
    state.merchantQuery = "";
    state.merchantAutoResetMsg = "";
    state.merchantSearchNoResult = false;
    state.merchantRenderLimit = MERCHANT_BATCH;
    const input = $("merchantSearch");
    if (input) input.value = "";
    const clearBtn = $("merchantSearchClear");
    if (clearBtn) clearBtn.hidden = true;
    if (shouldRerender) rerenderAll();
  }

  function clearCardSearch() {
    state.cardQuery = "";
    const input = $("cardSearch");
    if (input) input.value = "";
  }

  function getHeldCardIds() {
    return Object.keys(state.myCards).filter((id) => Boolean(state.idx.cardById[id]));
  }

  function updateMyCardsBadge() {
    const count = getHeldCardIds().length;
    const badge = $("myCardsCount");
    if (badge) {
      badge.textContent = String(count);
      badge.hidden = count === 0;
    }
    const summary = $("myCardsSummary");
    if (summary) {
      summary.textContent = count > 0 ? `已設定 ${count} 張持有卡片` : "尚未勾選持有卡片";
    }
  }

  function rerenderAll() {
    updateMyCardsBadge();
    renderCards();
    renderCardOptions();
    renderPayments();
    renderMerchants();
    if (state.mode === "compare") {
      renderComparePayList();
      renderCompare();
    } else {
      renderResult();
    }
  }

  /* ------------------------------ 步驟 1：信用卡 ------------------------------ */

  function renderCards() {
    const box = $("cardList");
    box.replaceChildren();
    if (state.loading) {
      box.append(renderSkeleton([120, 88, 108, 96, 132, 84, 112, 92]));
      return;
    }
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
                reason = (allowed.restriction && allowed.restriction.note)
                  ? E.formatRestrictionNote(allowed.restriction.note, c)
                  : "所選店家／支付不支援此卡";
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
      noteEl = h("div", { id: "cardInlineNote", class: "inline-note-slot" });
      $("cardList").insertAdjacentElement("afterend", noteEl);
    }
    noteEl.replaceChildren();
    const curCard = state.cardId ? state.idx.cardById[state.cardId] : null;
    if (allowed.restriction && allowed.restriction.note && (allowed.restrictionEmpty || allowed.allowedCardIds.length < cards.length)) {
      const noteText = allowed.restrictionEmpty
        ? allowed.restriction.note
        : E.formatRestrictionNote(allowed.restriction.note, curCard && !allowed.allowedSet.has(curCard.id) ? curCard : null);
      noteEl.append(
        h("div", { class: "inline-note" + (allowed.restrictionEmpty ? " bad" : " warn") },
          (allowed.restrictionEmpty ? "🚫 " : "⚠️ ") + sanitizePublicText(noteText))
      );
    } else if (state.paymentId && allowed.bindableNote && allowed.bindableSet && allowed.bindableSet.size < cards.length) {
      noteEl.append(h("div", { class: "inline-note info" }, "ℹ️ " + sanitizePublicText(allowed.bindableNote)));
    }
  }

  function chooseCard(id, opts) {
    state.cardId = id;
    state.noCard = id === null;
    state.merchantAutoResetMsg = "";
    if (id || (opts && opts.clearCardSearch)) clearCardSearch();
    if (id) {
      const card = state.idx.cardById[id];
      const savedSession = state.cardOptionsMap[id] || {};
      const savedMy = sanitizeMyCardOpts(id, state.myCards[id] || {});
      const merged = Object.assign({}, savedSession, savedMy);
      state.options = card ? E.resolveOptions(card, merged) : {};
      state.cardOptionsMap[id] = Object.assign({}, state.options);
      // 切卡後若原本選的行動支付不可綁定新卡，立即切回直接刷卡避免殘留
      if (state.paymentId) {
        const pmCheck = E.checkCombination(state.config, { cardId: id, paymentId: state.paymentId, merchantId: null }, state.idx);
        if (!pmCheck.allowed && pmCheck.reasonType === "unbindable") {
          state.paymentId = null;
        }
      }
    } else {
      state.options = {};
    }
    // 切卡可保留店家，但搜尋框文字若與實際選定店家不一致則清空
    if (state.merchantQuery.trim()) {
      const curM = state.merchantId ? state.idx.merchantById[state.merchantId] : null;
      const matchesCur = curM && E.matchesQuery([curM.name].concat(curM.aliases || []).join(" "), state.merchantQuery);
      if (!matchesCur) clearMerchantSearch(false);
    }
    rerenderAll();
  }

  function renderCardOptions() {
    const box = $("cardOptions");
    box.replaceChildren();
    const card = state.cardId ? state.idx.cardById[state.cardId] : null;
    if (!card) return;
    const hasRichartJiariActiveOn = card.id === "taishin-richart" && (card.rules || []).some((r) => {
      const schemeCond = r.when && r.when.cardOptions && Array.isArray(r.when.cardOptions.scheme)
        ? r.when.cardOptions.scheme
        : (r.when && r.when.cardOptions && r.when.cardOptions.scheme ? [r.when.cardOptions.scheme] : null);
      return E.hasActiveOn(r) && ((schemeCond && schemeCond.includes("jiari")) || /^假日刷/.test(r.name || ""));
    });
    const isRichartHoliday = card.id === "taishin-richart" && state.options.scheme === "jiari" && !hasRichartJiariActiveOn;
    const isRichartLv1Coupon = card.id === "taishin-richart" && state.options.lpcoupon === "yes" && state.options.level !== "level2";
    if ((card.options && card.options.length) || isRichartHoliday) {
      const rows = (card.options || []).map((opt) =>
        h("div", {},
          h("div", { class: "opt-label" }, opt.label),
          h("div", { class: "pill-wrap" },
            opt.choices.map((ch) =>
              h("button", {
                class: "pill", type: "button",
                "aria-pressed": String(state.options[opt.key] === ch.value),
                onclick: () => {
                  state.options[opt.key] = ch.value;
                  state.cardOptionsMap[card.id] = Object.assign({}, state.options);
                  renderCardOptions();
                  renderResult();
                },
              }, ch.label))))
      );
      if (isRichartLv1Coupon) {
        rows.push(
          h("div", { class: "inline-note warn", style: "margin-top:0" },
            "⚠️ LINE Pay 領券加碼需 LEVEL2（台新帳戶自動扣繳），目前 LEVEL1 不適用。")
        );
      }
      if (isRichartHoliday) {
        const autoHoliday = E.isTaiwanWeekend(E.taiwanToday());
        const currentHoliday = state.isHoliday !== null ? state.isHoliday : autoHoliday;
        rows.push(
          h("div", {},
            h("div", { class: "opt-label" }, "消費日類型（假日刷僅節假日適用，預設依台灣日期）"),
            h("div", { class: "pill-wrap" },
              h("button", {
                class: "pill", type: "button",
                "data-holiday-choice": "weekday",
                "aria-pressed": String(!currentHoliday),
                onclick: () => {
                  state.isHoliday = false;
                  renderCardOptions();
                  renderResult();
                },
              }, "平日（僅基本 0.3%）"),
              h("button", {
                class: "pill", type: "button",
                "data-holiday-choice": "holiday",
                "aria-pressed": String(currentHoliday),
                onclick: () => {
                  state.isHoliday = true;
                  renderCardOptions();
                  renderResult();
                },
              }, "假日／節假日（適用假日刷）")))
        );
      }
      box.append(h("div", { class: "options-box" }, rows));
    }
    if (card.note) box.append(h("div", { class: "card-note" }, sanitizePublicText(card.note)));
  }

  /* ------------------------------ 步驟 2：行動支付 ------------------------------ */

  function renderPayments() {
    const box = $("payList");
    if (state.loading) {
      box.replaceChildren(renderSkeleton([152, 86, 78, 108, 88, 92, 76, 98]));
      return;
    }
    const directCheck = state.cardId
      ? E.checkCombination(state.config, { cardId: state.cardId, paymentId: null, merchantId: state.merchantId }, state.idx)
      : (() => {
          const r = E.getRestriction(state.config, state.merchantId, E.DIRECT, state.idx);
          if (r && Array.isArray(r.allowedCards) && r.allowedCards.length === 0) {
            return { allowed: false, note: r.note || "此店家不支援直接刷卡", reasonType: "restriction-empty" };
          }
          return { allowed: true, restriction: r };
        })();

    const directSelected = state.paymentId === null;
    const directRow = h("div", { class: "pay-primary-row one-col" },
      h("button", {
        class: "pill pay-primary-btn" + (directCheck.allowed ? "" : " blocked"),
        type: "button",
        title: directCheck.allowed ? null : directCheck.note,
        "aria-pressed": String(directSelected),
        onclick: () => choosePayment(null),
      }, "直接刷卡", !directCheck.allowed && h("span", { class: "pill-tag" }, "不可用"))
    );

    const pills = [];
    let anyBlocked = !directCheck.allowed;
    state.config.paymentMethods.forEach((p) => {
      const merchantCheck = E.checkCombination(state.config, { cardId: null, paymentId: p.id, merchantId: state.merchantId }, state.idx);
      const blocked = !merchantCheck.allowed;
      if (blocked) anyBlocked = true;
      const bindLabel = getBindableBankLabel(p);
      let tag = "";
      let tagClass = "pill-tag";
      if (blocked) {
        tag = "不受理";
      } else if (merchantCheck.accountOnly) {
        tag = "限帳戶";
        tagClass = "pill-tag warn";
      } else if (bindLabel) {
        tag = bindLabel;
      }
      const isSelected = state.paymentId === p.id;
      const titleText = blocked
        ? merchantCheck.note
        : (merchantCheck.accountOnly && merchantCheck.restriction
            ? E.formatRestrictionNote(merchantCheck.restriction.note, null)
            : p.bindableNote || null);
      pills.push(
        h("button", {
          class: "pill" + (blocked ? " blocked" : ""),
          type: "button",
          title: titleText,
          "aria-pressed": String(isSelected),
          onclick: () => choosePayment(p.id),
        }, p.name, tag && h("span", { class: tagClass }, tag))
      );
    });

    box.replaceChildren(...[directRow, pills.length > 0 && h("div", { class: "pill-wrap" }, pills)].filter(Boolean));

    // 行動支付區塊下方補充說明（綁卡／通路限制，固定最小高度避免版面跳動）
    let noteEl = $("payInlineNote");
    if (!noteEl) {
      noteEl = h("div", { id: "payInlineNote", class: "inline-note-slot" });
      $("stepPay").append(noteEl);
    }
    noteEl.replaceChildren();
    const selPm = state.paymentId ? state.idx.payById[state.paymentId] : null;
    const selRestriction = E.getRestriction(state.config, state.merchantId, state.paymentId || E.DIRECT, state.idx);
    const selCheck = E.checkCombination(state.config, { cardId: state.cardId, paymentId: state.paymentId, merchantId: state.merchantId }, state.idx);
    if (!selCheck.allowed && selCheck.note) {
      noteEl.append(h("div", { class: "inline-note bad" }, "🚫 " + sanitizePublicText(selCheck.note)));
    } else if (selRestriction && selRestriction.note) {
      noteEl.append(h("div", { class: "inline-note info" }, "ℹ️ " + sanitizePublicText(E.formatRestrictionNote(selRestriction.note, null))));
    } else if (selPm && selPm.bindableNote) {
      noteEl.append(h("div", { class: "inline-note info" }, "ℹ️ " + sanitizePublicText(selPm.bindableNote)));
    } else if (anyBlocked) {
      noteEl.append(h("div", { class: "inline-note muted-note" }, "灰底項目表示目前卡片或店家不支援，點選可查看原因。"));
    }
  }

  function choosePayment(id) {
    // 防止快速連點不小心取消已選的行動支付
    if (id !== null && id === state.paymentId) return;
    state.paymentId = id;
    state.merchantAutoResetMsg = "";
    rerenderAll();
  }

  /* ------------------------------ 步驟 3：店家 ------------------------------ */

  function renderMerchants() {
    const cfg = state.config;
    const box = $("merchantList");
    const catBox = $("categoryChips");
    const quickBox = $("merchantQuick");
    const hintEl = $("merchantSearchHint");
    if (state.loading) {
      box.replaceChildren(renderSkeleton([92, 108, 84, 120, 96, 78, 114, 88]));
      if (catBox) catBox.replaceChildren(renderSkeleton([52, 68, 74, 62, 70]));
      if (hintEl) hintEl.hidden = true;
      return;
    }

    const visibleMerchants = cfg.merchants.filter((m) => m.hidden !== true);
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
    const isCompareMode = state.mode === "compare";
    const cmpFilter = state.comparePaymentFilter || "__all__";
    const cmpHeldIds = isCompareMode ? getHeldCardIds() : [];
    const makeMerchantPill = (m, isQuick) => {
      let blocked = false;
      let reason = "";
      if (isCompareMode) {
        if (cmpFilter !== "__all__") {
          const cmpPid = cmpFilter === "direct" ? null : cmpFilter;
          if (cmpHeldIds.length > 0) {
            let anyAllowed = false;
            let firstNote = "";
            for (const cid of cmpHeldIds) {
              const c = E.checkCombination(state.config, { cardId: cid, paymentId: cmpPid, merchantId: m.id }, state.idx);
              if (c.allowed) {
                anyAllowed = true;
                break;
              }
              if (!firstNote) firstNote = c.note || "目前組合不支援此店家";
            }
            if (!anyAllowed) {
              blocked = true;
              reason = firstNote;
            }
          } else {
            const c = E.checkCombination(state.config, { cardId: null, paymentId: cmpPid, merchantId: m.id }, state.idx);
            if (!c.allowed) {
              blocked = true;
              reason = c.note || "目前支付不支援此店家";
            }
          }
        }
      } else if (state.cardId || state.paymentId) {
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

    if (quickBox) {
      const searching = Boolean(state.merchantQuery.trim());
      quickBox.hidden = searching;
      if (searching) {
        quickBox.replaceChildren();
      } else {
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
    }

    box.replaceChildren();
    const q = state.merchantQuery;
    const trimmedQ = q.trim();
    if (hintEl) {
      const showHint = Boolean(trimmedQ && state.merchantAutoResetMsg);
      hintEl.textContent = showHint ? state.merchantAutoResetMsg : "";
      hintEl.hidden = !showHint;
    }

    const list = visibleMerchants.filter(
      (m) => (!state.category || m.category === state.category) &&
        E.matchesQuery([m.name].concat(m.aliases || [], catName[m.category] || "").join(" "), q)
    );
    state.merchantLastTotal = list.length;
    const matchesGeneral = E.matchesQuery("一般消費 未指定店家 其他", q);
    if (!list.length) {
      state.merchantSearchNoResult = Boolean(trimmedQ && !matchesGeneral);
      if (state.category && trimmedQ) {
        const allCount = visibleMerchants.filter((m) =>
          E.matchesQuery([m.name].concat(m.aliases || [], catName[m.category] || "").join(" "), q)
        ).length;
        if (allCount > 0) {
          state.merchantSearchNoResult = false;
          box.append(
            h("div", { class: "empty-note" },
              `在「${catName[state.category] || state.category}」分類中找不到「${trimmedQ}」（其他分類共有 ${allCount} 筆）。`,
              h("button", { class: "btn small", type: "button", style: "margin-left:8px", onclick: () => setCategory("") }, "切回「全部」查看"))
          );
          return;
        }
      }
      if (matchesGeneral && trimmedQ) {
        box.append(h("div", { class: "empty-note" }, "請直接點選上方「一般消費（未指定店家）」。"));
        return;
      }
      box.append(h("div", { class: "empty-note" }, visibleMerchants.length ? `找不到符合「${trimmedQ}」的店家。` : "尚未匯入店家資料，可使用「一般消費」。"));
      return;
    }
    state.merchantSearchNoResult = false;

    const shownList = list.length > state.merchantRenderLimit ? list.slice(0, state.merchantRenderLimit) : list;
    const groups = new Map();
    shownList.forEach((m) => {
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
    if (list.length > shownList.length) {
      const remain = list.length - shownList.length;
      const nextStep = Math.min(MERCHANT_BATCH, remain);
      box.append(
        h("div", { class: "load-more-bar" },
          h("span", {}, `已顯示 ${shownList.length} / ${list.length} 家店家`),
          h("span", { class: "pill-wrap" },
            h("button", {
              class: "btn small", type: "button",
              onclick: () => {
                state.merchantRenderLimit += MERCHANT_BATCH;
                renderMerchants();
              },
            }, `再顯示 ${nextStep} 家`),
            remain > nextStep && h("button", {
              class: "btn small", type: "button",
              onclick: () => {
                state.merchantRenderLimit = list.length;
                renderMerchants();
              },
            }, "全部顯示")))
      );
    }
  }

  function setCategory(id) {
    state.category = id;
    state.merchantAutoResetMsg = "";
    state.merchantRenderLimit = MERCHANT_BATCH;
    renderMerchants();
  }

  function chooseMerchant(id) {
    if (id !== state.merchantId) {
      state.compareExpanded.clear();
      state.compareOptExpanded.clear();
      state.compareAcctExpanded.clear();
      state.calcOptExpanded.clear();
      state.calcAcctExpanded.clear();
    }
    state.merchantId = id;
    state.merchantAutoResetMsg = "";
    state.merchantSearchNoResult = false;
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

  function renderActiveView() {
    if (state.mode === "compare") renderCompare();
    else renderResult();
  }

  function setAmount(n, syncInput) {
    const input = $("amount");
    state.amount = n;
    applyAmountValidity(input, "");
    if (syncInput) input.value = n ? n.toLocaleString("en-US") : "";
    renderActiveView();
  }

  function initAmount() {
    const input = $("amount");
    input.addEventListener("input", () => {
      const raw = String(input.value || "").trim();
      if (!raw || raw === "-") {
        state.amount = 0;
        applyAmountValidity(input, "");
        renderActiveView();
        return;
      }
      const parsed = parseAmountInput(input.value);
      state.amount = parsed.valid ? parsed.value : 0;
      applyAmountValidity(input, parsed.error);
      renderActiveView();
    });
    input.addEventListener("blur", () => {
      const parsed = parseAmountInput(input.value);
      applyAmountValidity(input, parsed.error);
      if (parsed.valid && parsed.value > 0) {
        input.value = parsed.value.toLocaleString("en-US");
      }
      renderActiveView();
    });
    const q = $("quick");
    [100, 500, 1000, 3000, 5000, 10000, 30000].forEach((v) =>
      q.append(h("button", { class: "pill", type: "button", onclick: () => setAmount(v, true) }, v.toLocaleString("zh-TW")))
    );
    q.append(h("button", { class: "pill", type: "button", onclick: () => setAmount(0, true) }, "清除"));
  }

  /* ------------------------------ 結果 ------------------------------ */

  const MODE_LABEL = { base: "基本", override: "指定取代", bonus: "加碼" };

  function toggleOptIn(key, checked) {
    if (!key) return;
    if (checked) state.optInRules.add(key);
    else state.optInRules.delete(key);
    renderResult();
  }

  function renderItem(it, amount, isOptional) {
    const badges = [h("span", { class: "badge" }, it.fallback ? "超過上限改算基本" : MODE_LABEL[it.mode] || "")];
    if (it.nonTodayCondition) badges.push(h("span", { class: "badge warn" }, "非今日條件"));
    if (it.conditionLabel && it.nonTodayCondition) badges.push(h("span", { class: "badge" }, it.conditionLabel));
    if (it.capped) badges.push(h("span", { class: "badge warn" }, "已達上限"));
    if (it.requiresRegistration) badges.push(h("span", { class: "badge warn" }, "需登錄"));
    if (it.limited) badges.push(h("span", { class: "badge bad" }, "限量"));
    if (it.minAmount != null) badges.push(h("span", { class: "badge" }, `單筆滿 ${money(it.minAmount)} 元`));
    if (it.validUntil) badges.push(h("span", { class: "badge" }, `至 ${it.validUntil}`));
    extractWeekdayTags([it.name]).forEach((wt) => badges.push(h("span", { class: "badge" }, wt)));
    if (it.requiredAccount) badges.push(h("span", { class: "badge good" }, `帳戶：${it.requiredAccount}`));
    if (it.conflictLabel) badges.push(h("span", { class: "badge accent" }, it.conflictLabel));

    const capParts = [];
    if (it.capReward != null) capParts.push(`${money(it.capReward)} ${it.unit}`);
    if (it.capSpend != null) capParts.push(`消費 ${spendFmt(it.capSpend)} 元`);
    const capLine = capParts.length
      ? `${it.capPeriod || ""}上限 ${capParts.join("／")}` + (it.maxSpend != null ? `（約刷 ${spendFmt(it.maxSpend)} 元封頂）` : "")
      : "";

    const toggleEl = it.optInKey && !it.nonTodayCondition
      ? h("label", { class: "optin-toggle" },
          h("input", {
            type: "checkbox",
            checked: !isOptional,
            "data-optin-key": it.optInKey,
            onchange: (e) => toggleOptIn(it.optInKey, e.target.checked),
          }),
          h("span", {},
            it.weekdayLimited
              ? (isOptional ? "符合星期／已登錄資格（勾選後計入總額）" : "符合星期／已登錄資格（已計入總額）")
              : (isOptional ? "已登錄／符合資格（勾選後計入總額）" : "已登錄／符合資格（已計入總額）")))
      : null;

    const calcText = amount > 0
      ? (it.reward === 0 && it.ratePercent > 0
          ? `${isOptional ? "有機會再得：" : ""}${spendFmt(it.spend)} 元 × ${pct(it.ratePercent)} → 未達 1 ${it.unit}`
          : `${isOptional ? "有機會再得：" : ""}${spendFmt(it.spend)} 元 × ${pct(it.ratePercent)} = ${money(it.reward)} ${it.unit}`)
      : `回饋單位：${it.unit}`;

    return h("div", { class: "item" + (it.fallback ? " fallback" : "") + (isOptional ? " optional" : "") + (it.isAcctItem ? " acct-item" : "") + (it.nonTodayCondition ? " non-today" : "") },
      h("div", { class: "item-top" },
        h("div", { class: "item-name" }, it.name),
        h("div", { class: "item-rate" }, (isOptional ? "+" : "") + pct(it.ratePercent))),
      h("div", { class: "item-calc" }, calcText),
      h("div", { class: "item-badges" }, badges),
      capLine && h("div", { class: "item-note" }, capLine),
      it.note && h("div", { class: "item-note" }, sanitizePublicText(it.note)),
      toggleEl
    );
  }

  function renderAccountTipDetails(acctTips, amount, showSectionTitle) {
    const nodes = [];
    if (showSectionTitle) {
      nodes.push(h("div", { class: "detail-section-title acct" }, "帳戶付款更優惠明細（改用帳戶取代信用卡）"));
    }
    const seen = new Set();
    const hasAmount = amount > 0;
    acctTips.forEach((t) => {
      if (!t.side) return;
      const items = (t.side.items || []).concat(t.side.optionalItems || []).filter((it) =>
        hasAmount ? it.reward * it.unitValue > 0 : it.ratePercent > 0
      );
      if (!items.length) return;
      if (t.accountName) {
        const effRate = hasAmount ? (t.side.value / amount) * 100 : t.side.nominalRate;
        const summary = hasAmount
          ? `改用「${t.accountName}」：總回饋約 ${pct(effRate)}（約 NT$ ${money(t.side.value)}，取代信用卡）`
          : `改用「${t.accountName}」：總回饋約 ${pct(t.side.nominalRate)}（取代信用卡）`;
        nodes.push(h("div", { class: "acct-summary" }, summary));
      }
      items.forEach((it) => {
        const acc = it.requiredAccount || t.accountName || "";
        const dedupKey = `${it.name}::${acc}`;
        if (seen.has(dedupKey)) return;
        seen.add(dedupKey);
        nodes.push(
          renderItem(
            Object.assign({}, it, {
              optInKey: null,
              isAcctItem: true,
              requiredAccount: acc,
            }),
            amount,
            true
          )
        );
      });
    });
    return h("div", { class: "optin-detail-list" }, nodes);
  }

  function renderSide(side, amount, expandKey) {
    if (side.excluded) {
      return h("div", { class: "excl-note" }, `此情境不計回饋：${side.excluded.name}${side.excluded.note ? "（" + sanitizePublicText(side.excluded.note) + "）" : ""}`);
    }
    const out = [];
    if (!side.items.length) {
      out.push(h("div", { class: "zero-note" }, "沒有符合此店家／條件的回饋規則（以 0% 計算）。"));
    } else {
      side.items.forEach((it) => out.push(renderItem(it, amount, false)));
    }
    const hasAmount = amount > 0;
    const nonZeroOpt = (side.optionalItems || []).filter((it) =>
      hasAmount ? it.reward * it.unitValue > 0 : it.ratePercent > 0
    );
    if (nonZeroOpt.length) {
      const key = expandKey || "default";
      const isExpanded = state.calcOptExpanded.has(key);
      const count = nonZeroOpt.length;
      out.push(
        h("div", { class: "optin-section" },
          h("button", {
            class: "optin-expand-btn",
            type: "button",
            "data-calc-opt-toggle": key,
            "aria-expanded": String(isExpanded),
            onclick: () => {
              if (state.calcOptExpanded.has(key)) state.calcOptExpanded.delete(key);
              else state.calcOptExpanded.add(key);
              renderResult();
            },
          }, `尚可爭取（${count}項，未計入總額）${isExpanded ? " ▴" : " ▾"}`),
          isExpanded && h("div", { class: "optin-detail-list" },
            h("div", { class: "detail-section-title optin" }, "尚可爭取明細（未計入主金額）"),
            nonZeroOpt.map((it) => renderItem(it, amount, true))))
      );
    }
    return out;
  }

  const MODE_TEXT = { card: "信用卡・直接刷卡", "card+payment": "信用卡 + 行動支付", payment: "單查行動支付" };

  function renderResult() {
    const body = $("resultBody");
    const resultEl = $("result");
    body.replaceChildren();
    resultEl.classList.remove("is-blocked");
    resultEl.classList.toggle("is-error", Boolean(state.amountError));
    if (state.loading) {
      $("handleMain").textContent = "載入中…";
      $("handleSub").textContent = "正在取得最新回饋資料";
      body.append(h("div", { class: "res-empty" }, "正在載入最新回饋資料…"));
      return;
    }

    if (state.merchantSearchNoResult && state.merchantQuery.trim()) {
      const q = state.merchantQuery.trim();
      $("handleMain").textContent = "找不到店家";
      $("handleSub").textContent = `無符合「${q}」的店家`;
      body.append(
        h("div", { class: "res-empty" },
          h("div", { style: "font-weight:700;margin-bottom:6px;color:var(--text)" }, `找不到符合「${q}」的店家`),
          h("div", { class: "small", style: "margin-bottom:12px" }, "未套用上一筆店家結果，請修正關鍵字、清除搜尋或改選一般消費。"),
          h("div", { class: "pill-wrap", style: "justify-content:center" },
            h("button", { class: "btn small", type: "button", onclick: () => clearMerchantSearch(true) }, "清除搜尋"),
            h("button", { class: "btn small primary", type: "button", onclick: () => chooseMerchant(null) }, "改用一般消費")))
      );
      return;
    }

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
      isHoliday: state.isHoliday,
      optInKeys: state.optInRules,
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
                return c && h("button", { class: "pill", type: "button", onclick: () => chooseCard(cid, { clearCardSearch: true }) }, `${c.bank} ${c.name}`);
              })))
        );
      }
      const quickBtns = [];
      if (r.blocked.canUseAccountOnly && r.payment) {
        quickBtns.push(h("button", { class: "btn small", type: "button", onclick: () => chooseCard(null, { clearCardSearch: true }) }, `改單查 ${r.payment.name}（帳戶／餘額）`));
      }
      if (r.card && r.payment && r.merchant.id !== E.GENERAL.id) {
        const directOk = E.checkCombination(state.config, { cardId: r.card.id, paymentId: null, merchantId: r.merchant.id }, state.idx).allowed;
        if (directOk) {
          quickBtns.push(h("button", { class: "btn small", type: "button", onclick: () => choosePayment(null) }, `改為直接刷 ${r.card.name}`));
        }
      }
      if (r.merchant.id !== E.GENERAL.id) {
        quickBtns.push(h("button", {
          class: "btn small", type: "button",
          onclick: () => {
            clearMerchantSearch(true);
            const input = $("merchantSearch");
            if (input && typeof input.focus === "function") input.focus();
          },
        }, "改選其他店家"));
      }
      if (quickBtns.length) actions.push(h("div", { class: "blocked-actions pill-wrap" }, quickBtns));

      body.append(
        h("div", { class: "res-mode" }, `${MODE_TEXT[r.mode]}・${r.merchant.name}`),
        h("div", { class: "blocked-box" },
          h("div", { class: "blocked-title" }, "🚫 " + r.blocked.title),
          h("div", { class: "blocked-note" }, sanitizePublicText(r.blocked.note))),
        ...actions
      );
      return;
    }

    const hasAmount = r.amount > 0;
    const belowOnePoint = hasAmount && r.totalValue === 0 && r.nominalRate > 0;
    const bigText = hasAmount
      ? (belowOnePoint ? "未達 1 點" : `NT$ ${money(r.totalValue)}`)
      : pct(r.effectiveRate);
    const rateText = belowOnePoint
      ? `名目 ${pct(r.nominalRate)}`
      : `合計約 ${pct(r.effectiveRate)}`;
    const hasPotential = Boolean(
      r.potential && (
        hasAmount
          ? r.potential.totalValue > r.totalValue + 1e-9
          : r.potential.nominalRate > r.nominalRate + 1e-9
      )
    );
    const potentialText = hasPotential
      ? (hasAmount ? `（最高 NT$ ${money(r.potential.totalValue)}）` : `（最高 ${pct(r.potential.effectiveRate)}）`)
      : "";

    const handleEl = $("handleMain");
    if (state.amountError) {
      handleEl.textContent = "金額格式有誤";
    } else if (hasAmount) {
      const mainLabel = belowOnePoint
        ? `未達 1 點（名目 ${pct(r.nominalRate)}）`
        : hasPotential
          ? `預估回饋 NT$ ${money(r.totalValue)}`
          : `預估回饋 NT$ ${money(r.totalValue)}（${pct(r.effectiveRate)}）`;
      handleEl.replaceChildren(
        ...[mainLabel, hasPotential && h("span", { class: "handle-potential-bracket" }, potentialText)].filter(Boolean)
      );
    } else {
      const mainLabel = `回饋率 ${pct(r.effectiveRate)}`;
      handleEl.replaceChildren(
        ...[mainLabel, hasPotential && h("span", { class: "handle-potential-bracket" }, potentialText)].filter(Boolean)
      );
    }
    $("handleSub").textContent = `${MODE_TEXT[r.mode]}・${r.merchant.name}`;

    let subText = hasAmount
      ? (belowOnePoint ? "本筆金額依取整規則未達 1 點門檻（非 0% 回饋）" : "預估回饋（點數依設定折合現金）")
      : "合計回饋率；輸入消費金額後可試算實際回饋";
    if (r.mode === "payment" && r.bestScenario) {
      const bestSummary = hasAmount
        ? `NT$ ${money(r.bestScenario.totalValue)}（實質 ${pct(r.bestScenario.effectiveRate)}）`
        : pct(r.bestScenario.nominalRate);
      subText = `上方為基本回饋（不限付款來源）；改用「${r.bestScenario.label}」最高約 ${bestSummary}`;
    }

    body.append(
      ...[
        h("div", { class: "res-mode" }, `${MODE_TEXT[r.mode]}・${r.merchant.name}`),
        state.amountError && h("div", { class: "inline-note bad", style: "margin-top:8px" }, `⚠️ ${state.amountError}（目前僅顯示回饋率）`),
        h("div", { class: "res-total" },
          h("span", { class: "big" }, bigText),
          hasPotential && h("span", { class: "potential-bracket" }, potentialText),
          hasAmount && h("span", { class: "rate" }, rateText)),
        hasPotential && r.potential.notes && r.potential.notes.length > 0 &&
          h("div", { class: "potential-notes" },
            r.potential.notes.map((n) => h("div", { class: "potential-note-line" }, n))),
        h("div", { class: "res-sub" }, subText),
        r.card && r.card.id === "cathay-cube" && r.options && r.options.plan === "birthday" &&
          h("div", { class: "inline-note warn", style: "margin-top:10px" }, "⚠️ 慶生月限定：須為持卡人生日當月且已切換「慶生月」方案。"),
        r.card && r.card.id === "cathay-cube" && r.options && r.options.plan === "jcb-winter" &&
          h("div", { class: "inline-note warn", style: "margin-top:10px" }, "⚠️ 期間限定：須持 JCB 卡且已切換「JCB冬日遊」方案。"),
        r.couponNote && h("div", { class: "inline-note warn", style: "margin-top:10px" }, "⚠️ " + r.couponNote),
        r.holidayNote && h("div", { class: "inline-note info", style: "margin-top:10px" }, "ℹ️ " + r.holidayNote),
        r.restrictionNote && h("div", { class: "inline-note info", style: "margin-top:10px" }, "ℹ️ 使用條件：" + sanitizePublicText(r.restrictionNote)),
      ].filter(Boolean)
    );

    if (r.mode === "payment") {
      r.scenarios.forEach((s) => {
        const capped = hasAmount && Math.abs(s.nominalRate - s.effectiveRate) > 0.01;
        const nonTodayItems = s.key === "any" && hasPotential && r.potential.items
          ? r.potential.items.filter((it) => it.role === "payment")
          : [];
        body.append(
          h("div", { class: "scenario" + (s.isBest ? " best" : "") },
            h("div", { class: "scenario-head" },
              h("span", { class: "title" }, s.label, s.isBest && h("span", { class: "badge good", style: "margin-left:6px" }, "回饋最高")),
              h("span", { class: "comp-sum" }, hasAmount ? `約 NT$ ${money(s.totalValue)}（${capped ? "實質 " : ""}${pct(s.effectiveRate)}）` : pct(s.nominalRate))),
            h("div", { class: "desc" }, s.desc),
            renderSide(s.side, r.amount, `s:${r.payment ? r.payment.id : ""}:${r.merchant.id}:${s.key}`),
            nonTodayItems.length > 0 && h("div", { class: "non-today-list" },
              nonTodayItems.map((it) => renderItem(it, r.amount, false))))
        );
      });
    } else {
      r.components.forEach((c) => {
        const nonTodayItems = hasPotential && r.potential.items
          ? r.potential.items.filter((it) => it.role === c.role)
          : [];
        body.append(
          h("div", { class: "component" },
            h("div", { class: "comp-head" },
              h("div", {}, h("h3", {}, c.title), h("div", { class: "sub" }, c.subtitle)),
              h("div", { class: "comp-sum" }, hasAmount ? `約 NT$ ${money(c.side.value)}` : pct(c.side.nominalRate))),
            renderSide(c.side, r.amount, `c:${r.card ? r.card.id : ""}:${r.payment ? r.payment.id : "direct"}:${r.merchant.id}:${c.role}`),
            nonTodayItems.length > 0 && h("div", { class: "non-today-list" },
              nonTodayItems.map((it) => renderItem(it, r.amount, false))))
        );
      });
    }

    if (r.tips.length) {
      body.append(
        h("div", { class: "tips" },
          r.tips.map((t, ti) => {
            const hasDetails = Boolean(t.side && ((t.side.items && t.side.items.length) || (t.side.optionalItems && t.side.optionalItems.length)));
            const key = `tip:${r.card ? r.card.id : ""}:${r.payment ? r.payment.id : ""}:${r.merchant.id}:${t.accountName || ti}`;
            const isExpanded = hasDetails && state.calcAcctExpanded.has(key);
            const btnLabel = t.type === "better" ? "帳戶付款更優惠" : "帳戶付款明細";
            return h("div", { class: "tip " + t.type },
              h("div", { class: "tip-title" }, (t.type === "better" ? "💡 " : "ℹ️ ") + t.title),
              h("div", {}, t.text),
              hasDetails && h("button", {
                class: "acct-expand-btn",
                type: "button",
                "data-calc-acct-toggle": key,
                "aria-expanded": String(isExpanded),
                onclick: () => {
                  if (state.calcAcctExpanded.has(key)) state.calcAcctExpanded.delete(key);
                  else state.calcAcctExpanded.add(key);
                  renderResult();
                },
              }, `${btnLabel}${isExpanded ? " ▴" : " ▾"}`),
              isExpanded && renderAccountTipDetails([t], r.amount));
          }))
      );
    }

    const meta = state.config.meta || {};
    const [py, pm] = String(r.today || E.taiwanToday()).split("-");
    const periodLabel = `${py} Q${Math.floor((Number(pm) - 1) / 3) + 1}`;
    const cleanMetaNotice = sanitizePublicText(meta.notice);
    const notice = [`資料期別：${periodLabel}`, cleanMetaNotice].filter(Boolean).join("　");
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
    state.loading = true;
    rerenderAll();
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
      const visitEl = $("visitCount");
      if (visitEl) visitEl.textContent = typeof data.total === "number" ? data.total.toLocaleString("zh-TW") : "—";
      const verEl = $("dataVersion");
      if (verEl) verEl.textContent = data.version ? `v${data.version}` : "—";
      const discEl = $("footerDisclaimer");
      if (discEl) {
        const cleanNotice = sanitizePublicText(state.config.meta && state.config.meta.notice);
        discEl.textContent = cleanNotice || "本網站為非官方試算工具，實際回饋以各銀行與支付業者官方公告為準。";
      }
      if (!state.config.cards.length && !state.config.paymentMethods.length) {
        showBanner("尚未匯入回饋資料，請稍後再來。", false, false);
      }
    } catch {
      showBanner("資料載入失敗，請檢查網路後重試。", true, true);
      const visitEl = $("visitCount");
      if (visitEl) visitEl.textContent = "—";
    } finally {
      state.loading = false;
    }
    rerenderAll();
  }

  /* ------------------------------ 模式切換 ------------------------------ */

  function saveModeSnapshot(mode) {
    const amountEl = $("amount");
    state.modeState[mode] = {
      merchantId: state.merchantId,
      merchantQuery: state.merchantQuery,
      merchantAutoResetMsg: state.merchantAutoResetMsg,
      merchantSearchNoResult: state.merchantSearchNoResult,
      merchantRenderLimit: state.merchantRenderLimit,
      category: state.category,
      amount: state.amount,
      amountRaw: amountEl ? String(amountEl.value || "") : (state.amount ? state.amount.toLocaleString("en-US") : ""),
      amountError: state.amountError,
    };
  }

  function restoreModeSnapshot(mode) {
    const snap = state.modeState[mode] || defaultModeSnapshot();
    state.merchantId = snap.merchantId;
    state.merchantQuery = snap.merchantQuery;
    state.merchantAutoResetMsg = snap.merchantAutoResetMsg;
    state.merchantSearchNoResult = snap.merchantSearchNoResult;
    state.merchantRenderLimit = snap.merchantRenderLimit || MERCHANT_BATCH;
    state.category = snap.category;
    state.amount = snap.amount;
    state.amountError = snap.amountError;

    const mSearch = $("merchantSearch");
    if (mSearch) mSearch.value = snap.merchantQuery;
    const mClear = $("merchantSearchClear");
    if (mClear) mClear.hidden = !snap.merchantQuery.trim();
    const amountEl = $("amount");
    if (amountEl) {
      amountEl.value = snap.amountRaw;
      applyAmountValidity(amountEl, snap.amountError);
    }
  }

  function setMode(mode) {
    const nextMode = mode === "compare" ? "compare" : "calc";
    const prevMode = state.mode;
    if (nextMode !== prevMode) {
      saveModeSnapshot(prevMode);
      state.mode = nextMode;
      restoreModeSnapshot(nextMode);
    } else {
      state.mode = nextMode;
    }
    const isCompare = state.mode === "compare";
    const layout = $("layout");
    if (layout) layout.classList.toggle("mode-compare", isCompare);
    const calcBtn = $("modeCalcBtn");
    const cmpBtn = $("modeCompareBtn");
    if (calcBtn) {
      calcBtn.classList.toggle("active", !isCompare);
      calcBtn.setAttribute("aria-selected", String(!isCompare));
    }
    if (cmpBtn) {
      cmpBtn.classList.toggle("active", isCompare);
      cmpBtn.setAttribute("aria-selected", String(isCompare));
    }
    const stepCmpPay = $("stepComparePay");
    if (stepCmpPay) stepCmpPay.hidden = !isCompare;
    const cmpPanel = $("comparePanel");
    if (cmpPanel) cmpPanel.hidden = !isCompare;
    const mNum = $("merchantStepNum");
    const aNum = $("amountStepNum");
    if (mNum) mNum.textContent = isCompare ? "1" : "3";
    if (aNum) aNum.textContent = isCompare ? "3" : "4";
    const sub = $("topbarSub");
    if (sub) {
      sub.textContent = isCompare
        ? "依序選擇：店家 → 支付方式 → 消費金額，立即比較最佳回饋（CUBE／Richart 自動試遍所有方案）。"
        : "依序選擇：信用卡 → 行動支付 → 店家 → 消費金額，立即算出回饋。";
    }
    if (isCompare) {
      state.compareLimit = COMPARE_BATCH;
    }
    rerenderAll();
  }

  function getBindableBankLabel(pm) {
    if (!pm || !Array.isArray(pm.bindableCards) || !pm.bindableCards.length) return "";
    const totalCards = (state.config.cards || []).length;
    if (pm.bindableCards.length >= totalCards) return "";
    const banks = [];
    pm.bindableCards.forEach((cid) => {
      const card = state.idx.cardById[cid];
      if (!card || !card.bank) return;
      const short = String(card.bank).replace(/^(台北|高雄)/, "").replace(/銀行$/, "");
      if (short && !banks.includes(short)) banks.push(short);
    });
    return banks.length ? `限${banks.join("／")}卡` : "";
  }

  function renderComparePayList() {
    const box = $("comparePayList");
    if (!box) return;
    if (state.loading) {
      box.replaceChildren(renderSkeleton([120, 88, 78, 92, 108, 86]));
      return;
    }
    const primaryItems = [
      { value: "__all__", label: "★全部支付取最佳", isAll: true, bindLabel: "" },
      { value: "direct", label: "直接刷卡", isAll: false, bindLabel: "" },
    ];
    const checkPayBlocked = (val) => {
      if (val === "__all__" || !state.merchantId || state.merchantSearchNoResult) return { blocked: false, reason: "" };
      const pid = val === "direct" ? null : val;
      const c = E.checkCombination(state.config, { cardId: null, paymentId: pid, merchantId: state.merchantId }, state.idx);
      return c.allowed ? { blocked: false, reason: "" } : { blocked: true, reason: sanitizePublicText(c.note || "此店家不受理此支付") };
    };
    const mkBtn = (it, isPrimary) => {
      const isSelected = state.comparePaymentFilter === it.value;
      const text = it.label;
      const chk = checkPayBlocked(it.value);
      const tag = chk.blocked ? "不受理" : (it.bindLabel || "");
      return h("button", {
        class: "pill" + (isPrimary ? " pay-primary-btn" : "") + (chk.blocked ? " blocked" : ""),
        type: "button",
        title: chk.blocked ? chk.reason : (it.bindableNote || null),
        "data-compare-pay": it.value,
        "aria-pressed": String(isSelected),
        onclick: () => {
          if (state.comparePaymentFilter === it.value) return;
          state.comparePaymentFilter = it.value;
          renderComparePayList();
          renderMerchants();
          renderCompare();
        },
      }, text, tag && h("span", { class: "pill-tag" }, tag));
    };

    const primaryRow = h("div", { class: "pay-primary-row two-col" }, primaryItems.map((it) => mkBtn(it, true)));
    const mobileRow = h("div", { class: "pill-wrap" },
      state.config.paymentMethods.map((p) =>
        mkBtn({ value: p.id, label: p.name, isAll: false, bindLabel: getBindableBankLabel(p), bindableNote: p.bindableNote || "" }, false)
      )
    );
    box.replaceChildren(primaryRow, mobileRow);
  }

  function applyComboToCalc(cardId, paymentId, resolvedOptions) {
    // 保留 compare 目前狀態，並把此次套用的店家／金額寫入 calc 狀態且清除搜尋殘留
    saveModeSnapshot("compare");
    const cmpSnap = state.modeState.compare;
    state.modeState.calc = Object.assign(defaultModeSnapshot(), {
      merchantId: cmpSnap.merchantId,
      merchantQuery: "",
      amount: cmpSnap.amount,
      amountRaw: cmpSnap.amountRaw || (cmpSnap.amount ? cmpSnap.amount.toLocaleString("en-US") : ""),
      amountError: "",
    });
    clearCardSearch();
    state.cardId = cardId;
    state.noCard = false;
    state.paymentId = paymentId || null;
    if (resolvedOptions) {
      state.options = Object.assign({}, resolvedOptions);
      state.cardOptionsMap[cardId] = Object.assign({}, resolvedOptions);
    } else if (cardId) {
      const card = state.idx.cardById[cardId];
      state.options = card ? E.resolveOptions(card, sanitizeMyCardOpts(cardId, state.myCards[cardId] || {})) : {};
      state.cardOptionsMap[cardId] = Object.assign({}, state.options);
    }
    state.mode = "calc";
    restoreModeSnapshot("calc");
    setMode("calc");
    if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
      try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch { /* noop */ }
    }
  }

  /* ------------------------------ 我的卡片設定 ------------------------------ */

  function openMyCardsModal() {
    const modal = $("myCardsModal");
    if (!modal) return;
    modal.hidden = false;
    renderMyCardsModal();
  }

  function closeMyCardsModal() {
    const modal = $("myCardsModal");
    if (!modal) return;
    modal.hidden = true;
  }

  function syncCardIfSelected(cardId) {
    if (state.cardId === cardId) {
      const card = state.idx.cardById[cardId];
      if (card) {
        const merged = Object.assign({}, state.cardOptionsMap[cardId] || {}, sanitizeMyCardOpts(cardId, state.myCards[cardId] || {}));
        state.options = E.resolveOptions(card, merged);
        state.cardOptionsMap[cardId] = Object.assign({}, state.options);
      }
    }
  }

  function renderMyCardsModal() {
    updateMyCardsBadge();
    const listBox = $("myCardsList");
    if (!listBox) return;
    listBox.replaceChildren();
    if (state.loading) {
      listBox.append(renderSkeleton([180, 150, 200, 160]));
      return;
    }
    const q = state.myCardsQuery;
    const cards = state.config.cards.filter((c) =>
      E.matchesQuery([c.bank, c.name, c.bank + c.name].concat(c.aliases || []).join(" "), q)
    );
    if (!cards.length) {
      listBox.append(h("div", { class: "empty-note" }, "找不到符合的信用卡。"));
      return;
    }

    const groups = new Map();
    cards.forEach((c) => {
      if (!groups.has(c.bank)) groups.set(c.bank, []);
      groups.get(c.bank).push(c);
    });

    groups.forEach((cs, bank) => {
      listBox.append(h("div", { class: "mc-group-title" }, bank));
      cs.forEach((c) => {
        const held = Object.prototype.hasOwnProperty.call(state.myCards, c.id);
        const persistOpts = (c.options || []).filter((o) => isPersistentOption(o, c));
        const savedOpts = held ? sanitizeMyCardOpts(c.id, state.myCards[c.id] || {}) : {};
        const resolved = E.resolveOptions(c, savedOpts);

        const itemChildren = [
          h("label", { class: "mc-check" },
            h("input", {
              type: "checkbox",
              checked: held,
              "data-my-card-id": c.id,
              onchange: (e) => {
                if (e.target.checked) {
                  const defaults = {};
                  persistOpts.forEach((o) => { defaults[o.key] = resolved[o.key]; });
                  state.myCards[c.id] = defaults;
                } else {
                  delete state.myCards[c.id];
                }
                saveMyCards(state.myCards);
                syncCardIfSelected(c.id);
                renderMyCardsModal();
                renderActiveView();
              },
            }),
            h("span", {}, `${c.bank} ${c.name}`)),
        ];

        if (held && persistOpts.length) {
          itemChildren.push(
            h("div", { class: "mc-opts" },
              persistOpts.map((opt) =>
                h("div", {},
                  h("div", { class: "mc-opt-label" }, opt.label),
                  h("div", { class: "pill-wrap" },
                    (opt.choices || []).map((ch) =>
                      h("button", {
                        class: "pill",
                        type: "button",
                        "aria-pressed": String(resolved[opt.key] === ch.value),
                        onclick: () => {
                          if (!state.myCards[c.id]) state.myCards[c.id] = {};
                          state.myCards[c.id][opt.key] = ch.value;
                          saveMyCards(state.myCards);
                          syncCardIfSelected(c.id);
                          renderMyCardsModal();
                          renderActiveView();
                        },
                      }, ch.label))))))
          );
        }

        listBox.append(h("div", { class: "mc-item" + (held ? " checked" : "") }, itemChildren));
      });
    });
  }

  /* ------------------------------ 店家比回饋 ------------------------------ */

  function optionSummaryLabel(card, opts, isConfigured) {
    const persistOpts = (card.options || []).filter((o) => isPersistentOption(o, card));
    if (!persistOpts.length) return "";
    const parts = [];
    persistOpts.forEach((opt) => {
      const ch = (opt.choices || []).find((x) => x.value === opts[opt.key]);
      if (ch) parts.push(ch.label.replace(/（[^）]*）/g, "").trim());
    });
    if (!parts.length) return "";
    return `${isConfigured ? "我的設定" : "預設選項"}：${parts.join("／")}`;
  }

  function renderCompare() {
    const body = $("compareBody");
    if (!body) return;
    body.replaceChildren();
    if (state.loading) {
      body.append(h("div", { class: "res-empty" }, "正在載入最新回饋資料…"));
      return;
    }

    if (state.merchantSearchNoResult && state.merchantQuery.trim()) {
      const q = state.merchantQuery.trim();
      body.append(
        h("div", { class: "res-empty" },
          h("div", { style: "font-weight:700;margin-bottom:6px;color:var(--text)" }, `找不到符合「${q}」的店家`),
          h("div", { class: "small", style: "margin-bottom:12px" }, "請修正關鍵字、清除搜尋或改選一般消費。"),
          h("div", { class: "pill-wrap", style: "justify-content:center" },
            h("button", { class: "btn small", type: "button", onclick: () => clearMerchantSearch(true) }, "清除搜尋"),
            h("button", { class: "btn small primary", type: "button", onclick: () => chooseMerchant(null) }, "改用一般消費")))
      );
      return;
    }

    const merchant = (state.merchantId && state.idx.merchantById[state.merchantId]) || E.GENERAL;
    const hasAmount = state.amount > 0;
    const heldIds = getHeldCardIds();
    const useHeldOnly = heldIds.length > 0;
    const targetCards = useHeldOnly
      ? heldIds.map((id) => state.idx.cardById[id]).filter(Boolean)
      : state.config.cards;

    const pf = state.comparePaymentFilter || "__all__";
    const payFilterLabel =
      pf === "__all__"
        ? "全部支付取最佳"
        : pf === "direct"
          ? "直接刷卡"
          : (state.idx.payById[pf] ? state.idx.payById[pf].name : pf);

    const scopePlaceholder = h("div", { class: "compare-scope" + (useHeldOnly ? "" : " is-all") });
    body.append(
      h("div", { class: "compare-head" },
        h("div", {},
          h("h2", {}, `${merchant.name} 回饋排行`),
          h("div", { class: "sub" },
            hasAmount
              ? `消費金額 NT$ ${spendFmt(state.amount)}・支付方式：${payFilterLabel}（CUBE／Richart 自動試遍所有方案）`
              : `支付方式：${payFilterLabel}・未輸入金額時依名目回饋率排序（CUBE／Richart 自動試遍所有方案）`))),
      scopePlaceholder
    );

    if (!targetCards.length) {
      scopePlaceholder.append(h("span", {}, "共 0 張收錄卡，0 張可用"));
      body.append(h("div", { class: "res-empty" }, "目前沒有可比較的信用卡資料。"));
      return;
    }

    let rankCards = targetCards;
    if (pf !== "__all__" && pf !== "direct") {
      const pm = state.idx.payById[pf];
      const merchantCheck = E.checkCombination(state.config, { cardId: null, paymentId: pf, merchantId: state.merchantId }, state.idx);
      if (pm && Array.isArray(pm.bindableCards) && pm.bindableCards.length < state.config.cards.length && merchantCheck.allowed) {
        const bindableSet = new Set(pm.bindableCards);
        rankCards = targetCards.filter((c) => bindableSet.has(c.id));
        if (useHeldOnly && !rankCards.length) {
          const bindLabel = getBindableBankLabel(pm);
          scopePlaceholder.append(h("span", {}, `我的卡片（${heldIds.length} 張）無可綁「${pm.name}」的卡${bindLabel ? `（${bindLabel}）` : ""}`));
          body.append(
            h("div", { class: "res-empty" },
              h("div", { style: "font-weight:700;margin-bottom:6px;color:var(--text)" }, "我的卡片無可綁此支付的卡"),
              h("div", { class: "small" }, `「${pm.name}」${bindLabel ? `${bindLabel}，` : ""}目前「我的卡片」設定中沒有符合的卡片。`))
          );
          return;
        }
      }
    }

    const payCandidates =
      pf === "__all__"
        ? [null].concat(state.config.paymentMethods.map((p) => p.id))
        : pf === "direct"
          ? [null]
          : [pf];
    const validRows = [];
    const unavailableRows = [];
    const emptyOptIn = new Set();

    rankCards.forEach((card) => {
      const isConfigured = Object.prototype.hasOwnProperty.call(state.myCards, card.id);
      const baseOpts = E.resolveOptions(card, sanitizeMyCardOpts(card.id, isConfigured ? state.myCards[card.id] : {}));
      const planOpt = (card.options || []).find((o) => isSwitchablePlanOption(card, o));
      const planTrials = planOpt && Array.isArray(planOpt.choices) && planOpt.choices.length
        ? planOpt.choices.map((ch) => ({
            key: planOpt.key,
            value: ch.value,
            label: ch.label.replace(/（[^）]*）/g, "").trim(),
          }))
        : [null];

      const combos = [];
      let firstBlockedNote = "";

      payCandidates.forEach((pid) => {
        const compat = E.checkCombination(state.config, { cardId: card.id, paymentId: pid, merchantId: state.merchantId }, state.idx);
        if (!compat.allowed) {
          if (!firstBlockedNote) firstBlockedNote = sanitizePublicText(compat.note || compat.title);
          return;
        }
        const payLabel = pid ? (state.idx.payById[pid] ? state.idx.payById[pid].name : pid) : "直接刷卡";
        planTrials.forEach((planTrial) => {
          const trialOpts = planTrial
            ? Object.assign({}, baseOpts, { [planTrial.key]: planTrial.value })
            : baseOpts;
          const res = E.calculate(state.config, {
            cardId: card.id,
            options: trialOpts,
            paymentId: pid,
            merchantId: state.merchantId,
            amount: state.amount,
            isHoliday: state.isHoliday,
            optInKeys: emptyOptIn,
          }, state.idx);
          if (res.blocked) {
            if (!firstBlockedNote) firstBlockedNote = sanitizePublicText(res.blocked.note || res.blocked.title);
            return;
          }
          const cardComp = (res.components || []).find((c) => c.role === "card");
          const cardExcluded = Boolean(cardComp && cardComp.side && cardComp.side.excluded);
          const score = hasAmount ? res.totalValue : res.nominalRate;
          const rawScore = hasAmount ? (state.amount * res.nominalRate) / 100 : res.nominalRate;
          combos.push({
            pid,
            payLabel,
            planValue: planTrial ? planTrial.value : "",
            planLabel: planTrial ? planTrial.label : "",
            opts: trialOpts,
            res,
            score,
            rawScore,
            cardExcluded,
            exclReason: cardExcluded ? sanitizePublicText(cardComp.side.excluded.name + (cardComp.side.excluded.note ? "（" + cardComp.side.excluded.note + "）" : "")) : "",
          });
        });
      });

      if (!combos.length) {
        unavailableRows.push({ card, reason: firstBlockedNote || "此店家不支援此卡片與選定支付組合" });
        return;
      }

      combos.sort((a, b) => {
        if (Math.abs(b.score - a.score) > 1e-9) return b.score - a.score;
        if (Math.abs(b.rawScore - a.rawScore) > 1e-9) return b.rawScore - a.rawScore;
        if (a.pid === null && b.pid !== null) return -1;
        if (b.pid === null && a.pid !== null) return 1;
        const pCmp = a.payLabel.localeCompare(b.payLabel, "zh-Hant");
        if (pCmp !== 0) return pCmp;
        return a.planLabel.localeCompare(b.planLabel, "zh-Hant");
      });

      const bestCombo = combos[0];
      const isZeroNoReward = bestCombo.cardExcluded || (bestCombo.res.totalValue === 0 && bestCombo.res.nominalRate === 0);
      if (isZeroNoReward) {
        const reason = bestCombo.cardExcluded
          ? `不計回饋：${bestCombo.exclReason}`
          : "此店家／支付組合無回饋（0%）";
        unavailableRows.push({ card, reason });
        return;
      }

      // 假設試算（僅供括號與說明顯示，不影響主金額、可用張數與排行名次）
      let bestPotential = null;
      const mainScore = bestCombo.score;
      planTrials.forEach((planTrial) => {
        const trialOpts = planTrial
          ? Object.assign({}, baseOpts, { [planTrial.key]: planTrial.value })
          : baseOpts;
        const hypo = E.calculate(state.config, {
          cardId: card.id,
          options: trialOpts,
          paymentId: bestCombo.pid,
          merchantId: state.merchantId,
          amount: state.amount,
          isHoliday: state.isHoliday,
          optInKeys: emptyOptIn,
          assumeActiveOn: true,
          skipPotential: true,
        }, state.idx);
        if (!hypo || hypo.blocked) return;
        const hypoScore = hasAmount ? hypo.totalValue : hypo.nominalRate;
        if (hypoScore <= mainScore + 1e-9) return;
        const nonTodayItems = [];
        (hypo.components || []).forEach((comp) => {
          if (!comp.side || comp.side.excluded) return;
          (comp.side.items || []).forEach((it) => {
            if (!it.nonTodayCondition) return;
            const val = hasAmount ? it.reward * it.unitValue : it.ratePercent;
            if (val > 0) nonTodayItems.push(Object.assign({ role: comp.role }, it));
          });
        });
        if (!nonTodayItems.length) return;
        if (!bestPotential || hypoScore > bestPotential.score + 1e-9) {
          const switchedLabel = planTrial && planTrial.value !== bestCombo.planValue ? planTrial.label : "";
          bestPotential = {
            score: hypoScore,
            totalValue: hypo.totalValue,
            nominalRate: hypo.nominalRate,
            effectiveRate: hypo.effectiveRate,
            switchPlanLabel: switchedLabel,
            items: nonTodayItems,
            notes: nonTodayItems.map((it) => E.formatConditionNote(it, switchedLabel)),
          };
        }
      });

      validRows.push({
        card,
        isConfigured,
        best: bestCombo,
        potential: bestPotential,
        others: combos.slice(1).filter((o) => !o.cardExcluded || o.res.totalValue > 0 || o.res.nominalRate > 0),
        optSummary: optionSummaryLabel(card, baseOpts, isConfigured),
      });
    });

    scopePlaceholder.replaceChildren(
      h("span", {},
        `共 ${targetCards.length} 張${useHeldOnly ? "持有卡" : "收錄卡"}，${validRows.length} 張可用` +
        (useHeldOnly ? "" : "（可設定「我的卡片」縮小範圍）")),
      h("button", { class: "btn small", type: "button", onclick: openMyCardsModal },
        useHeldOnly ? "管理我的卡片" : "設定我的卡片")
    );

    validRows.sort((a, b) => {
      if (Math.abs(b.best.score - a.best.score) > 1e-9) return b.best.score - a.best.score;
      if (Math.abs(b.best.rawScore - a.best.rawScore) > 1e-9) return b.best.rawScore - a.best.rawScore;
      return `${a.card.bank} ${a.card.name}`.localeCompare(`${b.card.bank} ${b.card.name}`, "zh-Hant");
    });

    // 同額並列計算
    let currentRank = 1;
    validRows.forEach((row, i) => {
      if (i > 0 && Math.abs(row.best.score - validRows[i - 1].best.score) <= 1e-9) {
        row.rank = validRows[i - 1].rank;
      } else {
        row.rank = currentRank;
      }
      currentRank = i + 2;
    });
    const rankCounts = new Map();
    validRows.forEach((row) => rankCounts.set(row.rank, (rankCounts.get(row.rank) || 0) + 1));

    const listEl = h("div", { class: "rank-list" });
    const shownRows = validRows.length > state.compareLimit ? validRows.slice(0, state.compareLimit) : validRows;

    shownRows.forEach((row) => {
      const rank = row.rank;
      const isTied = (rankCounts.get(rank) || 0) > 1;
      const r = row.best.res;
      const belowOne = hasAmount && r.totalValue === 0 && r.nominalRate > 0;
      const valText = hasAmount ? (belowOne ? "未達 1 點" : `NT$ ${money(r.totalValue)}`) : pct(r.effectiveRate);
      const rateText = hasAmount
        ? (belowOne ? `名目 ${pct(r.nominalRate)}` : `約 ${pct(r.effectiveRate)}`)
        : "名目回饋率";

      const mainRuleNames = [];
      const optionalItems = [];
      (r.components || []).forEach((c) => {
        if (c.side.excluded) mainRuleNames.push(`${c.role === "card" ? "卡片" : "支付"}排除`);
        else {
          (c.side.items || []).forEach((it) => mainRuleNames.push(it.name));
          (c.side.optionalItems || []).forEach((it) => optionalItems.push(it));
        }
      });

      const tags = [];
      if (row.card.id === "cathay-cube" && row.best.planValue === "birthday") {
        tags.push(h("span", { class: "badge warn" }, "慶生月限定（持卡人生日當月且已切換方案）"));
      } else if (row.card.id === "cathay-cube" && row.best.planValue === "jcb-winter") {
        tags.push(h("span", { class: "badge warn" }, "期間限定（須持 JCB 卡且已切換方案）"));
      }
      const nonZeroOptItems = optionalItems.filter((it) =>
        hasAmount ? it.reward * it.unitValue > 0 : it.ratePercent > 0
      );
      const optNamesSet = new Set(nonZeroOptItems.map((it) => it.name));
      const weekdayTags = extractWeekdayTags(mainRuleNames.concat(nonZeroOptItems.map((it) => it.name)));
      weekdayTags.forEach((wt) => tags.push(h("span", { class: "badge" }, wt)));
      if (isTied) {
        tags.push(h("span", { class: "badge accent" }, "並列"));
      }
      let annotatedOptionalItems = nonZeroOptItems;
      let showOptBtn = false;
      let optExpanded = false;
      if (nonZeroOptItems.length) {
        const valOf = (it) => (hasAmount ? it.reward * it.unitValue : it.ratePercent);
        const byGroup = new Map();
        nonZeroOptItems.forEach((it) => {
          if (!it.group) return;
          if (!byGroup.has(it.group)) byGroup.set(it.group, []);
          byGroup.get(it.group).push(it);
        });
        const bestByGroup = new Map();
        let optMax = 0;
        nonZeroOptItems.forEach((it) => {
          if (!it.group) {
            optMax += valOf(it);
            return;
          }
          if (!bestByGroup.has(it.group) || valOf(it) > valOf(bestByGroup.get(it.group))) {
            bestByGroup.set(it.group, it);
          }
        });
        bestByGroup.forEach((bestIt) => {
          optMax += valOf(bestIt);
        });
        annotatedOptionalItems = nonZeroOptItems.map((it) => {
          if (!it.group) return it;
          const peers = (byGroup.get(it.group) || []).filter((x) => x !== it);
          if (!peers.length) return it;
          const peerNames = peers.map((x) => x.name).join("、");
          return Object.assign({}, it, { conflictLabel: `與「${peerNames}」擇優` });
        });
        // 尚可爭取 +0 / +0% 隱藏
        showOptBtn = optMax > 0;
        optExpanded = showOptBtn && state.compareOptExpanded.has(row.card.id);
        if (showOptBtn) {
          const optLabel = hasAmount
            ? `尚可爭取（${nonZeroOptItems.length}項）+${money(optMax)}${optExpanded ? " ▴" : " ▾"}`
            : `尚可爭取（${nonZeroOptItems.length}項）${optExpanded ? " ▴" : " ▾"}`;
          tags.push(
            h("button", {
              class: "optin-expand-btn",
              type: "button",
              "data-compare-opt-toggle": row.card.id,
              "aria-expanded": String(optExpanded),
              onclick: () => {
                if (state.compareOptExpanded.has(row.card.id)) state.compareOptExpanded.delete(row.card.id);
                else state.compareOptExpanded.add(row.card.id);
                renderCompare();
              },
            }, optLabel)
          );
        }
      }
      // 尚可爭取與帳戶付款更優惠同一活動不重複顯示
      const acctBetterTips = (r.tips || [])
        .filter((t) => t.type === "better" && t.side)
        .map((t) => {
          const uniqItems = (t.side.items || []).filter((it) => !optNamesSet.has(it.name));
          const uniqOpt = (t.side.optionalItems || []).filter((it) => !optNamesSet.has(it.name));
          if (!uniqItems.length && !uniqOpt.length) return null;
          return Object.assign({}, t, { side: Object.assign({}, t.side, { items: uniqItems, optionalItems: uniqOpt }) });
        })
        .filter(Boolean);
      const acctExpanded = acctBetterTips.length > 0 && state.compareAcctExpanded.has(row.card.id);
      if (acctBetterTips.length) {
        const acctLabel = acctBetterTips.length > 1
          ? `帳戶付款更優惠（${acctBetterTips.length}項）${acctExpanded ? " ▴" : " ▾"}`
          : `帳戶付款更優惠${acctExpanded ? " ▴" : " ▾"}`;
        tags.push(
          h("button", {
            class: "acct-expand-btn",
            type: "button",
            "data-compare-acct-toggle": row.card.id,
            "aria-expanded": String(acctExpanded),
            onclick: () => {
              if (state.compareAcctExpanded.has(row.card.id)) state.compareAcctExpanded.delete(row.card.id);
              else state.compareAcctExpanded.add(row.card.id);
              renderCompare();
            },
          }, acctLabel)
        );
      }
      if (r.holidayNote) {
        tags.push(h("span", { class: "badge" }, "平日僅基本 0.3%"));
      }

      const expanded = state.compareExpanded.has(row.card.id);
      const actionChildren = [
        h("button", {
          class: "btn small primary",
          type: "button",
          onclick: () => applyComboToCalc(row.card.id, row.best.pid, row.best.opts),
        }, "套用到綜合試算"),
      ];
      if (row.others.length) {
        actionChildren.push(
          h("button", {
            class: "btn small",
            type: "button",
            onclick: () => {
              if (state.compareExpanded.has(row.card.id)) state.compareExpanded.delete(row.card.id);
              else state.compareExpanded.add(row.card.id);
              renderCompare();
            },
          }, expanded ? "收合其他組合" : `其他組合（${row.others.length}）`)
        );
      }

      const displayTitle = row.best.planLabel
        ? `${row.card.bank} ${row.card.name}・${row.best.planLabel}`
        : `${row.card.bank} ${row.card.name}`;

      const potBracket = row.potential
        ? (hasAmount ? `（最高 NT$ ${money(row.potential.totalValue)}）` : `（最高 ${pct(row.potential.effectiveRate)}）`)
        : "";
      const cardChildren = [
        h("div", { class: "rank-top" },
          h("div", { class: "rank-num" }, String(rank)),
          h("div", { class: "rank-main" },
            h("div", { class: "rank-title" }, displayTitle),
            h("div", { class: "rank-meta" },
              h("span", { class: "badge accent" }, row.best.payLabel),
              row.optSummary && h("span", {}, row.optSummary))),
          h("div", { class: "rank-score" },
            h("div", { class: "rank-val" },
              valText,
              potBracket && h("span", { class: "rank-potential-bracket" }, potBracket)),
            h("div", { class: "rank-rate" }, rateText))),
        row.potential && row.potential.notes && row.potential.notes.length > 0 &&
          h("div", { class: "rank-potential-notes" },
            row.potential.notes.map((n) => h("div", { class: "potential-note-line" }, n))),
        mainRuleNames.length > 0 && h("div", { class: "rank-detail" }, mainRuleNames.join(" ＋ ")),
        tags.length > 0 && h("div", { class: "rank-tags" }, tags),
        optExpanded && h("div", { class: "optin-detail-list" },
          h("div", { class: "detail-section-title optin" }, "尚可爭取明細（未計入主金額）"),
          annotatedOptionalItems.map((it) => renderItem(Object.assign({}, it, { optInKey: null }), state.amount, true))),
        acctExpanded && renderAccountTipDetails(acctBetterTips, state.amount, true),
        h("div", { class: "rank-actions" }, actionChildren),
      ];

      if (expanded && row.others.length) {
        cardChildren.push(
          h("div", { class: "rank-other-list" },
            row.others.map((o) => {
              const oBelow = hasAmount && o.res.totalValue === 0 && o.res.nominalRate > 0;
              const oScoreText = hasAmount
                ? (oBelow ? `未達 1 點（名目 ${pct(o.res.nominalRate)}）` : `NT$ ${money(o.res.totalValue)}（${pct(o.res.effectiveRate)}）`)
                : pct(o.res.effectiveRate);
              const oLabel = o.planLabel
                ? (pf === "__all__" ? `${o.planLabel}・${o.payLabel}` : o.planLabel)
                : o.payLabel;
              return h("button", {
                class: "rank-other-row",
                type: "button",
                onclick: () => applyComboToCalc(row.card.id, o.pid, o.opts),
              },
              h("span", {}, oLabel),
              h("span", { style: "font-weight:700" }, oScoreText));
            }))
        );
      }

      listEl.append(h("div", { class: "rank-card" + (rank === 1 ? " top1" : "") }, cardChildren));
    });

    body.append(listEl);

    if (validRows.length > shownRows.length) {
      const remain = validRows.length - shownRows.length;
      body.append(
        h("div", { class: "load-more-bar" },
          h("span", {}, `已顯示 ${shownRows.length} / ${validRows.length} 張可用卡`),
          h("span", { class: "pill-wrap" },
            h("button", {
              class: "btn small", type: "button",
              onclick: () => {
                state.compareLimit += COMPARE_BATCH;
                renderCompare();
              },
            }, `顯示更多（剩餘 ${remain}）`),
            h("button", {
              class: "btn small", type: "button",
              onclick: () => {
                state.compareLimit = validRows.length;
                renderCompare();
              },
            }, "全部顯示")))
      );
    }

    if (unavailableRows.length) {
      unavailableRows.sort((a, b) =>
        `${a.card.bank} ${a.card.name}`.localeCompare(`${b.card.bank} ${b.card.name}`, "zh-Hant")
      );
      body.append(h("div", { class: "rank-section-title" }, `不可用／不計回饋於「${merchant.name}」（${unavailableRows.length} 張）`));
      const unList = h("div", { class: "rank-list" });
      unavailableRows.forEach((u) => {
        unList.append(
          h("div", { class: "rank-card is-unavailable" },
            h("div", { class: "rank-title" }, `${u.card.bank} ${u.card.name}`),
            h("div", { class: "rank-detail" }, `🚫 ${u.reason}`))
        );
      });
      body.append(unList);
    }
  }

  function init() {
    $("cardSearch").addEventListener("input", (e) => {
      state.cardQuery = e.target.value;
      renderCards();
    });
    const mSearch = $("merchantSearch");
    const mClear = $("merchantSearchClear");
    mSearch.addEventListener("input", (e) => {
      state.merchantQuery = e.target.value;
      state.merchantRenderLimit = MERCHANT_BATCH;
      const trimmed = state.merchantQuery.trim();
      if (mClear) mClear.hidden = !trimmed;
      if (trimmed && state.category) {
        const prev = state.idx.categoryById[state.category];
        state.category = "";
        state.merchantAutoResetMsg = `已自動切回「全部」分類搜尋${prev ? "（原篩選：" + prev.name + "）" : ""}`;
      } else if (!trimmed) {
        state.merchantAutoResetMsg = "";
      }
      renderMerchants();
      if (state.mode === "compare") renderComparePayList();
      renderActiveView();
    });
    if (mClear) {
      mClear.addEventListener("click", () => clearMerchantSearch(true));
    }
    const mList = $("merchantList");
    if (mList && typeof mList.addEventListener === "function") {
      mList.addEventListener("scroll", () => {
        if (state.merchantRenderLimit >= state.merchantLastTotal) return;
        if (mList.scrollTop + mList.clientHeight >= mList.scrollHeight - 80) {
          state.merchantRenderLimit += MERCHANT_BATCH;
          renderMerchants();
        }
      }, { passive: true });
    }
    $("resultHandle").addEventListener("click", () => {
      const box = $("result");
      const open = box.classList.toggle("open");
      $("resultHandle").setAttribute("aria-expanded", String(open));
    });

    const modeCalcBtn = $("modeCalcBtn");
    const modeCompareBtn = $("modeCompareBtn");
    if (modeCalcBtn) modeCalcBtn.addEventListener("click", () => setMode("calc"));
    if (modeCompareBtn) modeCompareBtn.addEventListener("click", () => setMode("compare"));

    const myCardsBtn = $("myCardsBtn");
    const myCardsModal = $("myCardsModal");
    const myCardsCloseBtn = $("myCardsCloseBtn");
    const myCardsDoneBtn = $("myCardsDoneBtn");
    const myCardsClearBtn = $("myCardsClearBtn");
    const myCardsSearch = $("myCardsSearch");
    if (myCardsBtn) myCardsBtn.addEventListener("click", openMyCardsModal);
    if (myCardsCloseBtn) myCardsCloseBtn.addEventListener("click", closeMyCardsModal);
    if (myCardsDoneBtn) myCardsDoneBtn.addEventListener("click", closeMyCardsModal);
    if (myCardsModal) {
      myCardsModal.addEventListener("click", (e) => {
        if (e.target === myCardsModal) closeMyCardsModal();
      });
    }
    if (myCardsClearBtn) {
      myCardsClearBtn.addEventListener("click", () => {
        state.myCards = {};
        saveMyCards(state.myCards);
        renderMyCardsModal();
        rerenderAll();
      });
    }
    if (myCardsSearch) {
      myCardsSearch.addEventListener("input", (e) => {
        state.myCardsQuery = e.target.value;
        renderMyCardsModal();
      });
    }

    initAmount();
    updateMyCardsBadge();
    load();
  }

  init();
})();
