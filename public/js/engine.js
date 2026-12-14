/* 回饋計算引擎：純函式、無 DOM，所有試算都在使用者瀏覽器本機完成（不消耗 Cloudflare 請求）。 */
(function (root) {
  "use strict";

  const GENERAL = { id: "__general__", name: "一般消費（未指定店家）", category: "__general__" };
  const DIRECT = "direct";

  const toArr = (v) => (v == null ? null : Array.isArray(v) ? v : [v]);
  const num = (v, d) => (typeof v === "number" && isFinite(v) ? v : d);
  const round2 = (v) => Math.round(v * 100) / 100;
  const unitValueOf = (rule) => num(rule.unitValue, 1);
  const valueRate = (rule) => num(rule.ratePercent, 0) * unitValueOf(rule);

  function taiwanToday() {
    return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }

  function roundBy(mode, v) {
    v = Math.round(v * 1e6) / 1e6;
    if (mode === "round") return Math.round(v);
    if (mode === "ceil") return Math.ceil(v);
    if (mode === "none") return Math.round(v * 100) / 100;
    return Math.floor(v);
  }

  function buildIndex(config) {
    const idx = { cardById: {}, payById: {}, merchantById: {}, categoryById: {}, restrictionByKey: {} };
    (config.cards || []).forEach((c) => (idx.cardById[c.id] = c));
    (config.paymentMethods || []).forEach((p) => (idx.payById[p.id] = p));
    (config.merchants || []).forEach((m) => (idx.merchantById[m.id] = m));
    (config.merchantCategories || []).forEach((c) => (idx.categoryById[c.id] = c));
    (config.paymentRestrictions || []).forEach((r) => {
      if (r && r.merchantId && r.paymentId) idx.restrictionByKey[r.merchantId + "::" + r.paymentId] = r;
    });
    return idx;
  }

  function isAccountOnlyNote(note) {
    const s = String(note || "");
    if (!s) return false;
    if (/不受理|未列入|未見官方|不收/.test(s)) return false;
    return /帳戶|餘額/.test(s);
  }

  function getRestriction(config, merchantId, paymentId, idx) {
    if (!merchantId || merchantId === GENERAL.id) return null;
    const map = idx || buildIndex(config);
    return map.restrictionByKey[merchantId + "::" + (paymentId || DIRECT)] || null;
  }

  function getAllowedCards(config, paymentId, merchantId, idx) {
    const map = idx || buildIndex(config);
    let allowed = (config.cards || []).map((c) => c.id);
    const pm = paymentId && paymentId !== DIRECT ? map.payById[paymentId] : null;
    let bindableSet = null;
    if (pm && Array.isArray(pm.bindableCards)) {
      bindableSet = new Set(pm.bindableCards);
      allowed = allowed.filter((id) => bindableSet.has(id));
    }
    const restriction = getRestriction(config, merchantId, paymentId || DIRECT, map);
    let restrictionSet = null;
    if (restriction && Array.isArray(restriction.allowedCards)) {
      restrictionSet = new Set(restriction.allowedCards);
      allowed = allowed.filter((id) => restrictionSet.has(id));
    }
    return {
      allowedCardIds: allowed,
      allowedSet: new Set(allowed),
      bindableSet,
      restrictionSet,
      restriction,
      restrictionEmpty: Boolean(restriction && Array.isArray(restriction.allowedCards) && restriction.allowedCards.length === 0),
      bindableNote: (pm && pm.bindableNote) || "",
      paymentNote: (pm && pm.note) || "",
    };
  }

  function checkCombination(config, input, idx) {
    const map = idx || buildIndex(config);
    const cardId = input && input.cardId ? input.cardId : null;
    const paymentId = input && input.paymentId && input.paymentId !== DIRECT ? input.paymentId : null;
    const merchantId = input && input.merchantId && input.merchantId !== GENERAL.id ? input.merchantId : null;
    const pm = paymentId ? map.payById[paymentId] : null;
    const restriction = getRestriction(config, merchantId, paymentId || DIRECT, map);
    const info = getAllowedCards(config, paymentId, merchantId, map);

    if (cardId) {
      if (pm && Array.isArray(pm.bindableCards) && !pm.bindableCards.includes(cardId)) {
        return {
          allowed: false,
          reasonType: "unbindable",
          title: `${pm.name} 無法綁定此信用卡`,
          note: pm.bindableNote || `${pm.name} 不支援綁定此張信用卡`,
          allowedCardIds: info.allowedCardIds,
          restriction,
          bindableNote: info.bindableNote,
          canUseAccountOnly: false,
        };
      }
      if (restriction && Array.isArray(restriction.allowedCards)) {
        if (restriction.allowedCards.length === 0) {
          return {
            allowed: false,
            reasonType: "restriction-empty",
            title: paymentId ? "此店家不支援此支付刷卡" : "此店家不支援直接刷此信用卡",
            note: restriction.note || "此組合不支援刷卡",
            allowedCardIds: [],
            restriction,
            bindableNote: info.bindableNote,
            canUseAccountOnly: Boolean(paymentId && isAccountOnlyNote(restriction.note)),
          };
        }
        if (!restriction.allowedCards.includes(cardId)) {
          return {
            allowed: false,
            reasonType: "restriction-card",
            title: paymentId ? "此店家使用此支付不支援該信用卡" : "此店家直接刷卡不支援該信用卡",
            note: restriction.note || "此店家搭配此支付方式不支援此張信用卡",
            allowedCardIds: info.allowedCardIds,
            restriction,
            bindableNote: info.bindableNote,
            canUseAccountOnly: Boolean(paymentId && /帳戶|餘額/.test(restriction.note || "")),
          };
        }
      }
      return { allowed: true, restriction, allowedCardIds: info.allowedCardIds, bindableNote: info.bindableNote };
    }

    if (paymentId) {
      if (restriction && Array.isArray(restriction.allowedCards) && restriction.allowedCards.length === 0) {
        if (isAccountOnlyNote(restriction.note)) {
          return { allowed: true, accountOnly: true, restriction, allowedCardIds: [], bindableNote: info.bindableNote };
        }
        return {
          allowed: false,
          reasonType: "restriction-empty",
          title: "此店家不受理此行動支付",
          note: restriction.note || "此店家不支援此支付方式",
          allowedCardIds: [],
          restriction,
          bindableNote: info.bindableNote,
          canUseAccountOnly: false,
        };
      }
      return { allowed: true, restriction, allowedCardIds: info.allowedCardIds, bindableNote: info.bindableNote };
    }

    return { allowed: true, restriction: null, allowedCardIds: info.allowedCardIds, bindableNote: "" };
  }

  function resolveOptions(card, selected) {
    const out = {};
    (card.options || []).forEach((opt) => {
      const values = (opt.choices || []).map((c) => c.value);
      const picked = selected && selected[opt.key];
      if (values.includes(picked)) out[opt.key] = picked;
      else if (values.includes(opt.default)) out[opt.key] = opt.default;
      else out[opt.key] = values[0];
    });
    return out;
  }

  function ruleMatches(rule, ctx) {
    if (rule.validFrom && ctx.today < rule.validFrom) return false;
    if (rule.validUntil && ctx.today > rule.validUntil) return false;
    const w = rule.when || {};
    const ms = toArr(w.merchants);
    const cs = toArr(w.categories);
    if (ms || cs) {
      const hit = (ms && ms.includes(ctx.merchant.id)) || (cs && cs.includes(ctx.merchant.category));
      if (!hit) return false;
    }
    const exM = toArr(w.excludeMerchants);
    const exC = toArr(w.excludeCategories);
    if (exM && exM.includes(ctx.merchant.id)) return false;
    if (exC && exC.includes(ctx.merchant.category)) return false;
    const pays = toArr(w.payments);
    const exP = toArr(w.excludePayments);
    if (pays && !pays.includes(ctx.paymentId)) return false;
    if (exP && exP.includes(ctx.paymentId)) return false;
    const cards = toArr(w.cards);
    if (cards && !ctx.ignoreCards && !(ctx.cardId && cards.includes(ctx.cardId))) return false;
    if (w.cardOptions) {
      for (const k of Object.keys(w.cardOptions)) {
        const allowed = toArr(w.cardOptions[k]);
        if (!allowed.includes(ctx.options ? ctx.options[k] : undefined)) return false;
      }
    }
    if (w.minAmount != null && ctx.amount > 0 && ctx.amount < w.minAmount) return false;
    return true;
  }

  // 單條規則套用金額：處理「每期回饋上限」與「消費上限」
  function applyRule(rule, amount) {
    const rate = num(rule.ratePercent, 0);
    let maxSpend = Infinity;
    if (rule.capSpend != null) maxSpend = rule.capSpend;
    if (rule.capReward != null && rate > 0) maxSpend = Math.min(maxSpend, Math.round((rule.capReward / (rate / 100)) * 1e4) / 1e4);
    const spend = Math.min(amount, maxSpend);
    let reward = roundBy(rule.rounding, (spend * rate) / 100);
    if (rule.capReward != null) reward = Math.min(reward, rule.capReward);
    return { spend, reward, capped: amount > maxSpend, maxSpend: isFinite(maxSpend) ? maxSpend : null };
  }

  function makeItem(rule, applied, extra) {
    return Object.assign(
      {
        name: rule.name,
        mode: rule.mode,
        ratePercent: num(rule.ratePercent, 0),
        spend: applied.spend,
        reward: applied.reward,
        capped: applied.capped,
        maxSpend: applied.maxSpend,
        capReward: rule.capReward == null ? null : rule.capReward,
        capSpend: rule.capSpend == null ? null : rule.capSpend,
        capPeriod: rule.capPeriod || "",
        unit: rule.rewardUnit || "現金回饋",
        unitValue: unitValueOf(rule),
        note: rule.note || "",
        requiresRegistration: !!rule.requiresRegistration,
        minAmount: rule.when && rule.when.minAmount != null ? rule.when.minAmount : null,
        validUntil: rule.validUntil || "",
        fallback: false,
      },
      extra || {}
    );
  }

  function pickBest(list) {
    return list.reduce((best, r) => (!best || valueRate(r) > valueRate(best) ? r : best), null);
  }

  // 計算一邊（信用卡或行動支付）的回饋
  function computeSide(rules, ctx) {
    const amount = ctx.amount;
    const side = { items: [], excluded: null, value: 0, nominalRate: 0, matched: 0 };
    const matched = (rules || []).filter((r) => ruleMatches(r, ctx));
    side.matched = matched.length;

    const excl = matched.find((r) => r.mode === "exclude");
    if (excl) {
      side.excluded = { name: excl.name, note: excl.note || "" };
      return side;
    }

    const base = pickBest(matched.filter((r) => r.mode === "base"));
    const over = pickBest(matched.filter((r) => r.mode === "override"));
    const primary = over || base;
    if (primary) {
      const applied = applyRule(primary, amount);
      side.items.push(makeItem(primary, applied));
      side.nominalRate += valueRate(primary);
      if (applied.capped && over && base) {
        const rest = amount - applied.spend;
        side.items.push(makeItem(base, applyRule(base, rest), { fallback: true }));
      }
    }

    const groups = {};
    matched
      .filter((r) => r.mode === "bonus")
      .forEach((r, i) => {
        const key = r.group ? "g:" + r.group : "i:" + i;
        if (!groups[key] || valueRate(r) > valueRate(groups[key])) groups[key] = r;
      });
    Object.keys(groups).forEach((k) => {
      const r = groups[k];
      side.items.push(makeItem(r, applyRule(r, amount)));
      side.nominalRate += valueRate(r);
    });

    side.value = round2(side.items.reduce((s, it) => s + it.reward * it.unitValue, 0));
    return side;
  }

  function paymentRules(pay, fundings, account) {
    return (pay.rules || []).filter((r) => {
      const f = r.fundingSource || "any";
      if (f === "any") return true;
      if (!fundings.includes(f)) return false;
      if (f === "account") return (r.requiredAccount || "指定帳戶") === account;
      return true;
    });
  }

  function accountNames(pay, ctx) {
    const names = [];
    (pay.rules || []).forEach((r) => {
      if (r.mode === "exclude") return;
      if ((r.fundingSource || "any") !== "account") return;
      if (!ruleMatches(r, ctx)) return;
      const n = r.requiredAccount || "指定帳戶";
      if (!names.includes(n)) names.push(n);
    });
    return names;
  }

  const score = (side, amount) => (amount > 0 ? side.value : side.nominalRate);
  const fmtRate = (v) => String(Math.round(v * 100) / 100);
  const fmtMoney = (v) => (Math.round(v * 100) / 100).toLocaleString("zh-TW");

  function finish(result, amount) {
    result.totalValue = round2(result.components.reduce((s, c) => s + c.side.value, 0));
    result.nominalRate = result.components.reduce((s, c) => s + c.side.nominalRate, 0);
    result.effectiveRate = amount > 0 ? (result.totalValue / amount) * 100 : result.nominalRate;
    return result;
  }

  function calculate(config, input) {
    const idx = buildIndex(config);
    const today = input.today || taiwanToday();
    const amount = Number(input.amount) > 0 ? Number(input.amount) : 0;
    const merchant = (input.merchantId && idx.merchantById[input.merchantId]) || GENERAL;
    const card = input.cardId ? idx.cardById[input.cardId] : null;
    const pay = input.paymentId ? idx.payById[input.paymentId] : null;
    if (!card && !pay) return { mode: "none" };

    const base = {
      merchant,
      card,
      payment: pay,
      amount,
      today,
      tips: [],
      scenarios: [],
      components: [],
      blocked: null,
      restrictionNote: "",
      bindableNote: "",
    };
    const options = card ? resolveOptions(card, input.options) : {};
    base.options = options;

    const compat = checkCombination(config, { cardId: card ? card.id : null, paymentId: pay ? pay.id : null, merchantId: merchant.id }, idx);
    base.bindableNote = compat.bindableNote || "";
    if (compat.restriction && compat.restriction.note) base.restrictionNote = compat.restriction.note;
    if (!compat.allowed) {
      base.mode = card && pay ? "card+payment" : card ? "card" : "payment";
      base.blocked = {
        reasonType: compat.reasonType,
        title: compat.title,
        note: compat.note,
        allowedCardIds: compat.allowedCardIds || [],
        canUseAccountOnly: !!compat.canUseAccountOnly,
      };
      base.totalValue = 0;
      base.nominalRate = 0;
      base.effectiveRate = 0;
      return base;
    }

    // 1) 只選信用卡 → 直接刷卡
    if (card && !pay) {
      const ctx = { merchant, amount, today, paymentId: DIRECT, cardId: card.id, options };
      base.mode = "card";
      base.components.push({ role: "card", title: `${card.bank} ${card.name}`, subtitle: "直接刷卡", side: computeSide(card.rules, ctx) });
      return finish(base, amount);
    }

    // 2) 信用卡 + 行動支付
    if (card && pay) {
      base.mode = "card+payment";
      const cardCtx = { merchant, amount, today, paymentId: pay.id, cardId: card.id, options };
      const cardSide = computeSide(card.rules, cardCtx);
      const payCtx = { merchant, amount, today, paymentId: pay.id, cardId: card.id, options };
      const paySide = computeSide(paymentRules(pay, ["card"]), payCtx);
      base.components.push({ role: "card", title: `${card.bank} ${card.name}`, subtitle: `綁定 ${pay.name} 付款`, side: cardSide });
      base.components.push({ role: "payment", title: pay.name, subtitle: "行動支付本身回饋", side: paySide });
      finish(base, amount);

      const currentScore = amount > 0 ? base.totalValue : base.nominalRate;
      const scoreLabel = amount > 0 ? "" : "（回饋率）";

      // 帳戶限定回饋提示
      accountNames(pay, payCtx).forEach((acc) => {
        const accSide = computeSide(paymentRules(pay, ["account"], acc), { merchant, amount, today, paymentId: pay.id, cardId: null, options: {} });
        if (accSide.excluded || accSide.nominalRate <= 0) return;
        const s = score(accSide, amount);
        const rateText = fmtRate(accSide.nominalRate) + "%";
        if (s > currentScore + 1e-9) {
          const gain = amount > 0 ? `，本筆約 ${fmtMoney(accSide.value)} 元，比目前多 ${fmtMoney(accSide.value - base.totalValue)} 元` : `，高於目前組合的 ${fmtRate(base.nominalRate)}%`;
          base.tips.push({
            type: "better",
            title: `帳戶回饋更划算${scoreLabel}`,
            text: `在「${merchant.name}」改用「${pay.name}」並連結「${acc}」付款（不刷信用卡）可享約 ${rateText}${gain}。`,
            side: accSide,
          });
        } else {
          base.tips.push({
            type: "info",
            title: "另有帳戶限定回饋",
            text: `「${pay.name}」連結「${acc}」付款另有約 ${rateText} 回饋（不含信用卡回饋），目前刷卡組合已不低於它。`,
            side: accSide,
          });
        }
      });

      // 指定信用卡綁定加碼提示（目前選的卡不在名單內）
      (pay.rules || []).forEach((r) => {
        if (r.mode === "exclude" || num(r.ratePercent, 0) <= 0) return;
        if ((r.fundingSource || "any") !== "card") return;
        const only = toArr(r.when && r.when.cards);
        if (!only || only.includes(card.id)) return;
        if (!ruleMatches(r, Object.assign({}, payCtx, { ignoreCards: true }))) return;
        const names = only.map((id) => (idx.cardById[id] ? `${idx.cardById[id].bank}${idx.cardById[id].name}` : id)).join("、");
        base.tips.push({
          type: "info",
          title: "綁定指定信用卡可再加碼",
          text: `「${pay.name}」的「${r.name}」（${fmtRate(num(r.ratePercent, 0))}%）需綁定：${names}。`,
        });
      });
      return base;
    }

    // 3) 只選行動支付 → 單查
    base.mode = "payment";
    const ctx = { merchant, amount, today, paymentId: pay.id, cardId: null, options: {}, ignoreCards: true };
    const mk = (key, label, desc, rules) => {
      const side = computeSide(rules, ctx);
      const total = side.value;
      return {
        key,
        label,
        desc,
        side,
        totalValue: total,
        nominalRate: side.nominalRate,
        effectiveRate: amount > 0 ? (total / amount) * 100 : side.nominalRate,
      };
    };
    base.scenarios.push(mk("any", "基本回饋（不限付款來源）", "不論用餘額或綁定帳戶／信用卡付款都適用", paymentRules(pay, [])));

    const cardRules = compat.accountOnly ? [] : paymentRules(pay, ["card"]).filter((r) => (r.fundingSource || "any") === "card");
    if (cardRules.some((r) => r.mode !== "exclude" && ruleMatches(r, ctx))) {
      const only = [];
      cardRules.forEach((r) => (toArr(r.when && r.when.cards) || []).forEach((id) => only.includes(id) || only.push(id)));
      const names = only.map((id) => (idx.cardById[id] ? `${idx.cardById[id].bank}${idx.cardById[id].name}` : id));
      base.scenarios.push(mk("card", "綁定信用卡付款", names.length ? `需綁定：${names.join("、")}` : "綁定信用卡付款時才有的回饋", paymentRules(pay, ["card"])));
    }
    accountNames(pay, ctx).forEach((acc, i) => {
      base.scenarios.push(mk("account" + i, `連結「${acc}」付款`, "需使用此類帳戶付款才享有此回饋", paymentRules(pay, ["account"], acc)));
    });

    const key = (s) => (amount > 0 ? s.totalValue : s.nominalRate);
    let best = base.scenarios[0];
    base.scenarios.forEach((s) => key(s) > key(best) + 1e-9 && (best = s));
    best.isBest = base.scenarios.length > 1 && !best.side.excluded && key(best) > 0;
    const first = base.scenarios[0];
    if (best !== first) {
      const more = amount > 0 ? `，本筆約 ${fmtMoney(best.totalValue)} 元（比基本多 ${fmtMoney(best.totalValue - first.totalValue)} 元）` : `（基本為 ${fmtRate(first.nominalRate)}%）`;
      base.tips.push({
        type: "better",
        title: "有更高回饋的付款方式",
        text: `在「${merchant.name}」使用「${pay.name}」，${best.label}最高約 ${fmtRate(best.nominalRate)}%${more}。${best.desc}。`,
      });
    }
    base.components.push({ role: "payment", title: pay.name, subtitle: "單查行動支付", side: first.side });
    base.totalValue = first.totalValue;
    base.nominalRate = first.nominalRate;
    base.effectiveRate = first.effectiveRate;
    return base;
  }

  function matchesQuery(haystack, query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return true;
    const h = String(haystack || "").toLowerCase();
    return q.split(/\s+/).every((t) => h.includes(t));
  }

  root.CardEngine = {
    calculate,
    buildIndex,
    resolveOptions,
    matchesQuery,
    taiwanToday,
    computeSide,
    getRestriction,
    getAllowedCards,
    checkCombination,
    GENERAL,
    DIRECT,
  };
})(typeof window !== "undefined" ? window : globalThis);
