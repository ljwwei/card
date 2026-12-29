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

  const WEEKDAY_NAMES = ["", "週一", "週二", "週三", "週四", "週五", "週六", "週日"];

  function parseDateParts(dateStr) {
    const s = String(dateStr || taiwanToday()).slice(0, 10);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) return null;
    const dt = new Date(s + "T00:00:00Z");
    if (Number.isNaN(dt.getTime())) return null;
    const dayJs = dt.getUTCDay(); // 0=Sun..6=Sat
    const weekday = dayJs === 0 ? 7 : dayJs; // 1=Mon..7=Sun
    return { date: s, weekday, dayOfMonth: Number(m[3]), isWeekend: dayJs === 0 || dayJs === 6 };
  }

  function isTaiwanWeekend(dateStr) {
    const p = parseDateParts(dateStr);
    return p ? p.isWeekend : false;
  }

  function isTaiwanHoliday(dateStr, config) {
    const p = parseDateParts(dateStr);
    if (!p) return false;
    if (p.isWeekend) return true;
    const holidays = config && config.meta && Array.isArray(config.meta.holidays) ? config.meta.holidays : [];
    return holidays.includes(p.date);
  }

  function hasActiveOn(rule) {
    return Boolean(rule && rule.activeOn && typeof rule.activeOn === "object" && Object.keys(rule.activeOn).length > 0);
  }

  function isActiveOnToday(activeOn, dateStr, config) {
    if (!activeOn || typeof activeOn !== "object") return true;
    const p = parseDateParts(dateStr);
    if (!p) return false;
    if (activeOn.birthdayMonth === true) return false;
    if (Array.isArray(activeOn.weekdays) && activeOn.weekdays.length) {
      if (!activeOn.weekdays.includes(p.weekday)) return false;
    }
    if (activeOn.dayOfMonthParity === "even" && p.dayOfMonth % 2 !== 0) return false;
    if (activeOn.dayOfMonthParity === "odd" && p.dayOfMonth % 2 !== 1) return false;
    if (Array.isArray(activeOn.daysOfMonth) && activeOn.daysOfMonth.length) {
      if (!activeOn.daysOfMonth.includes(p.dayOfMonth)) return false;
    }
    if (activeOn.dayOfMonthFrom != null && p.dayOfMonth < Number(activeOn.dayOfMonthFrom)) return false;
    if (activeOn.holiday === true && !isTaiwanHoliday(p.date, config)) return false;
    return true;
  }

  function describeActiveOn(activeOn) {
    if (!activeOn || typeof activeOn !== "object") return "";
    const parts = [];
    if (activeOn.birthdayMonth === true) parts.push("生日當月");
    if (activeOn.holiday === true) parts.push("節假日");
    if (Array.isArray(activeOn.weekdays) && activeOn.weekdays.length) {
      parts.push(activeOn.weekdays.map((d) => WEEKDAY_NAMES[d] || "").filter(Boolean).join("/"));
    }
    if (activeOn.dayOfMonthParity === "even") parts.push("偶數日");
    if (activeOn.dayOfMonthParity === "odd") parts.push("奇數日");
    if (Array.isArray(activeOn.daysOfMonth) && activeOn.daysOfMonth.length) {
      parts.push(`每月${activeOn.daysOfMonth.join("/")}日`);
    }
    if (activeOn.dayOfMonthFrom != null) parts.push(`每月${activeOn.dayOfMonthFrom}日起`);
    return parts.join("・");
  }

  function formatConditionNote(it, switchPlanLabel) {
    const cond = it.conditionLabel || describeActiveOn(it.activeOn) || "";
    const prefixParts = [];
    if (switchPlanLabel) prefixParts.push(`切${switchPlanLabel}`);
    if (cond) prefixParts.push(cond);
    const head = prefixParts.join("・");
    const minText = it.minAmount != null ? `單筆滿${fmtMoney(it.minAmount)}` : "";
    const actionVerb = it.mode === "override" ? "享" : "加碼";
    const rateText = `${actionVerb}${fmtRate(it.ratePercent)}%`;
    const details = [];
    if (it.capReward != null) details.push(`${it.capPeriod || ""}上限${fmtMoney(it.capReward)}`);
    else if (it.capSpend != null) details.push(`${it.capPeriod || ""}上限消費${fmtMoney(it.capSpend)}`);
    if (it.limited) details.push("限量");
    const main = `${head}${minText}${rateText}`;
    return details.length ? `${main}，${details.join("，")}` : main;
  }

  function isWeekdayLimited(rule) {
    return Boolean(rule && /週[一二三四五六日]+/.test(String(rule.name || "")));
  }

  function needsOptIn(rule) {
    if (!rule) return false;
    if (rule.requiresRegistration === true || rule.limited === true) return true;
    // 有 activeOn 時以 activeOn 判斷日期，不再靠規則名稱猜測星期限定
    if (hasActiveOn(rule)) return false;
    return isWeekdayLimited(rule);
  }

  function ruleOptInKey(scopeId, rule) {
    return [scopeId || "", rule.mode || "", rule.name || "", rule.validFrom || ""].join("::");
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
          const curCard = map.cardById[cardId] || null;
          return {
            allowed: false,
            reasonType: "restriction-card",
            title: paymentId ? "此店家使用此支付不支援該信用卡" : "此店家直接刷卡不支援該信用卡",
            note: restriction.note ? formatRestrictionNote(restriction.note, curCard) : "此店家搭配此支付方式不支援此張信用卡",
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

  function formatRestrictionNote(rawNote, card) {
    let s = String(rawNote || "").trim();
    if (!s) return "";
    const isHsbc = Boolean(card && /滙豐|匯豐|hsbc/i.test(`${card.bank || ""} ${card.id || ""}`));
    if (!card) {
      return s
        .replace(/[；;、,，\s]*滙豐不在名單/g, "")
        .replace(/[；;、,，\s]*滙豐可綁[^；。]*不支援/g, "")
        .replace(/、\s*滙豐不可用/g, "")
        .replace(/[；;]\s*滙豐不可用/g, "")
        .trim();
    }
    if (!isHsbc) {
      const bankShort = String(card.bank || "").replace(/商業銀行|銀行/g, "").trim() || card.bank || "此銀行";
      if (/滙豐不在名單/.test(s)) {
        s = s.replace(/滙豐不在名單/g, `${bankShort}不在名單`);
      }
      s = s
        .replace(/[；;、,，\s]*滙豐可綁[^；。]*不支援/g, "")
        .replace(/、\s*滙豐不可用/g, "")
        .replace(/[；;]\s*滙豐不可用/g, "")
        .trim();
    }
    if (/不可用|不收|不支援|不在名單/.test(s) === false && s.length > 0) {
      return `「${card.bank} ${card.name}」不支援此組合。${s}`;
    }
    return `「${card.bank} ${card.name}」不在支援名單內。${s}`;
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
    let rewardMaxSpend = Infinity;
    if (rule.capSpend != null) maxSpend = rule.capSpend;
    if (rule.capReward != null && rate > 0) {
      rewardMaxSpend = rule.capReward / (rate / 100);
      maxSpend = Math.min(maxSpend, Math.round(rewardMaxSpend * 1e4) / 1e4);
    }
    const spend = Math.min(amount, maxSpend);
    const hitRewardCap = rule.capReward != null && rate > 0 && amount >= rewardMaxSpend - 1e-9 && (rule.capSpend == null || rule.capSpend >= rewardMaxSpend - 1e-9);
    let reward = hitRewardCap ? rule.capReward : roundBy(rule.rounding, (spend * rate) / 100);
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
        group: rule.group || "",
        requiredAccount: rule.requiredAccount || "",
        unit: rule.rewardUnit || "現金回饋",
        unitValue: unitValueOf(rule),
        note: rule.note || "",
        requiresRegistration: !!rule.requiresRegistration,
        limited: rule.limited === true,
        weekdayLimited: isWeekdayLimited(rule),
        conditionLabel: rule.conditionLabel || "",
        activeOn: rule.activeOn || null,
        nonTodayCondition: false,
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
    const assumeActiveOn = Boolean(ctx.assumeActiveOn);
    const side = { items: [], optionalItems: [], excluded: null, value: 0, nominalRate: 0, matched: 0 };
    const matched = (rules || []).filter((r) => ruleMatches(r, ctx));
    side.matched = matched.length;

    const excl = matched.find((r) => r.mode === "exclude");
    if (excl) {
      side.excluded = { name: excl.name, note: excl.note || "" };
      return side;
    }

    const isCardOptionOptedIn = (r) => {
      const co = r && r.when && r.when.cardOptions;
      if (!co || !ctx.options) return false;
      for (const k of ["lpcoupon", "inscoupon", "insbonus"]) {
        const vals = toArr(co[k]);
        if (vals && vals.includes("yes") && ctx.options[k] === "yes") return true;
      }
      return false;
    };

    const useOptIn = ctx.optInKeys != null;
    const optInSet = useOptIn ? (ctx.optInKeys instanceof Set ? ctx.optInKeys : new Set(ctx.optInKeys)) : null;
    const scopeId = ctx.scopeId || "";
    const activeMatched = [];
    const optionalMatched = [];
    const nonTodaySet = new Set();

    matched.forEach((r) => {
      if (r.mode === "exclude") return;
      const hasAO = hasActiveOn(r);
      const aoActiveToday = !hasAO || isActiveOnToday(r.activeOn, ctx.today, ctx.config);
      const isReg = r.requiresRegistration === true;
      const isLim = r.limited === true;
      const optedIn = !useOptIn || isCardOptionOptedIn(r) || optInSet.has(ruleOptInKey(scopeId, r));

      if (hasAO) {
        // requiresRegistration 規則不論日期一律維持尚可爭取，不進假設括號
        if (useOptIn && isReg && !optedIn) {
          if (aoActiveToday) optionalMatched.push(r);
          else if (!assumeActiveOn) optionalMatched.push(r);
          return;
        }
        if (!aoActiveToday) {
          if (assumeActiveOn) {
            nonTodaySet.add(r);
            activeMatched.push(r);
          }
          // 今日不成立且非假設試算：不進主金額、不進尚可爭取（含 limited+activeOn）
          return;
        }
        // 今日成立：若 limited 且未勾選，維持尚可爭取
        if (useOptIn && isLim && !optedIn) {
          optionalMatched.push(r);
        } else {
          activeMatched.push(r);
        }
        return;
      }

      // 舊 JSON（無 activeOn）維持原行為，向下相容
      if (useOptIn && needsOptIn(r) && !optedIn) {
        optionalMatched.push(r);
      } else {
        activeMatched.push(r);
      }
    });

    const optMeta = (r) => {
      const extra = {};
      if (nonTodaySet.has(r)) extra.nonTodayCondition = true;
      if (useOptIn && needsOptIn(r) && !isCardOptionOptedIn(r) && !nonTodaySet.has(r)) {
        const key = ruleOptInKey(scopeId, r);
        extra.optInKey = key;
        extra.optedIn = optInSet.has(key);
      }
      return Object.keys(extra).length ? extra : null;
    };

    const base = pickBest(activeMatched.filter((r) => r.mode === "base"));
    const over = pickBest(activeMatched.filter((r) => r.mode === "override"));
    const primary = over || base;
    if (primary) {
      const applied = applyRule(primary, amount);
      side.items.push(makeItem(primary, applied, optMeta(primary)));
      side.nominalRate += valueRate(primary);
      if (applied.capped && over && base) {
        const rest = amount - applied.spend;
        side.items.push(makeItem(base, applyRule(base, rest), Object.assign({ fallback: true }, optMeta(base) || {})));
      }
    }

    const groups = {};
    activeMatched
      .filter((r) => r.mode === "bonus")
      .forEach((r, i) => {
        const key = r.group ? "g:" + r.group : "i:" + i;
        if (!groups[key] || valueRate(r) > valueRate(groups[key])) groups[key] = r;
      });
    Object.keys(groups).forEach((k) => {
      const r = groups[k];
      side.items.push(makeItem(r, applyRule(r, amount), optMeta(r)));
      side.nominalRate += valueRate(r);
    });

    optionalMatched.forEach((r) => {
      side.optionalItems.push(makeItem(r, applyRule(r, amount), { optInKey: ruleOptInKey(scopeId, r), optedIn: false }));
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

  function calculate(config, input, prebuiltIdx) {
    const idx = prebuiltIdx || buildIndex(config);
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
      holidayNote: "",
      couponNote: "",
    };
    const options = card ? resolveOptions(card, input.options) : {};
    base.options = options;

    // 台新 Richart 領券加碼需 LEVEL2（台新帳戶自動扣繳）
    if (card && card.id === "taishin-richart" && options.lpcoupon === "yes" && options.level !== "level2") {
      base.couponNote = "LINE Pay 領券加碼需 LEVEL2（台新帳戶自動扣繳），目前 LEVEL1 不適用。";
    }

    const assumeActiveOn = Boolean(input.assumeActiveOn);
    const hasJiariActiveOn = Boolean(
      card && card.id === "taishin-richart" && (card.rules || []).some((r) => {
        const schemeCond = r.when && r.when.cardOptions && toArr(r.when.cardOptions.scheme);
        return hasActiveOn(r) && ((schemeCond && schemeCond.includes("jiari")) || /^假日刷/.test(r.name || ""));
      })
    );

    // 台新 Richart 假日刷：舊版 JSON（無 activeOn）沿用原本依台灣週末/手動切換邏輯；新版交由 activeOn 判斷
    let effectiveCardRules = card ? card.rules : [];
    if (card && card.id === "taishin-richart" && options.scheme === "jiari" && !hasJiariActiveOn && !assumeActiveOn) {
      const holiday = typeof input.isHoliday === "boolean" ? input.isHoliday : isTaiwanWeekend(today);
      base.isHoliday = holiday;
      if (!holiday) {
        effectiveCardRules = (card.rules || []).filter((r) => {
          const schemeCond = r.when && r.when.cardOptions && toArr(r.when.cardOptions.scheme);
          if (r.mode === "override" && ((schemeCond && schemeCond.includes("jiari")) || /^假日刷/.test(r.name || ""))) {
            return false;
          }
          return true;
        });
        base.holidayNote = "假日刷僅節假日適用，平日不套用 2%／1.3%，改計一般消費基本回饋 0.3%。";
      }
    }

    const optInKeys = input.optInKeys != null ? input.optInKeys : null;
    const cardScope = card ? "card:" + card.id : "";
    const payScope = pay ? "pay:" + pay.id : "";
    base.potential = null;

    const attachPotential = (target) => {
      if (assumeActiveOn || input.skipPotential || target.blocked) return target;
      const hypo = calculate(
        config,
        Object.assign({}, input, { today, assumeActiveOn: true, skipPotential: true }),
        idx
      );
      if (!hypo || hypo.blocked) return target;
      const mainScore = amount > 0 ? target.totalValue : target.nominalRate;
      const hypoScore = amount > 0 ? hypo.totalValue : hypo.nominalRate;
      if (hypoScore <= mainScore + 1e-9) return target;
      const nonTodayItems = [];
      (hypo.components || []).forEach((comp) => {
        if (!comp.side || comp.side.excluded) return;
        (comp.side.items || []).forEach((it) => {
          if (!it.nonTodayCondition) return;
          const val = amount > 0 ? it.reward * it.unitValue : it.ratePercent;
          if (val > 0) nonTodayItems.push(Object.assign({ role: comp.role }, it));
        });
      });
      if (!nonTodayItems.length) return target;
      target.potential = {
        totalValue: hypo.totalValue,
        nominalRate: hypo.nominalRate,
        effectiveRate: hypo.effectiveRate,
        items: nonTodayItems,
        notes: nonTodayItems.map((it) => formatConditionNote(it, "")),
        switchPlanLabel: "",
      };
      return target;
    };

    const compat = checkCombination(config, { cardId: card ? card.id : null, paymentId: pay ? pay.id : null, merchantId: merchant.id }, idx);
    base.bindableNote = compat.bindableNote || "";
    if (compat.restriction && compat.restriction.note) {
      base.restrictionNote = formatRestrictionNote(compat.restriction.note, compat.allowed ? null : card);
    }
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
      const ctx = { config, merchant, amount, today, paymentId: DIRECT, cardId: card.id, options, optInKeys, scopeId: cardScope, assumeActiveOn };
      base.mode = "card";
      base.components.push({ role: "card", title: `${card.bank} ${card.name}`, subtitle: "直接刷卡", side: computeSide(effectiveCardRules, ctx) });
      finish(base, amount);
      return attachPotential(base);
    }

    // 2) 信用卡 + 行動支付
    if (card && pay) {
      base.mode = "card+payment";
      const cardCtx = { config, merchant, amount, today, paymentId: pay.id, cardId: card.id, options, optInKeys, scopeId: cardScope, assumeActiveOn };
      const cardSide = computeSide(effectiveCardRules, cardCtx);
      const payCtx = { config, merchant, amount, today, paymentId: pay.id, cardId: card.id, options, optInKeys, scopeId: payScope, assumeActiveOn };
      const paySide = computeSide(paymentRules(pay, ["card"]), payCtx);
      base.components.push({ role: "card", title: `${card.bank} ${card.name}`, subtitle: `綁定 ${pay.name} 付款`, side: cardSide });
      base.components.push({ role: "payment", title: pay.name, subtitle: "行動支付本身回饋", side: paySide });
      finish(base, amount);

      if (paySide.excluded) return base;
      attachPotential(base);

      const currentScore = amount > 0 ? base.totalValue : base.nominalRate;
      const scoreLabel = amount > 0 ? "" : "（回饋率）";

      // 帳戶限定回饋提示
      accountNames(pay, payCtx).forEach((acc) => {
        const accSide = computeSide(paymentRules(pay, ["account"], acc), { config, merchant, amount, today, paymentId: pay.id, cardId: null, options: {}, optInKeys, scopeId: payScope, assumeActiveOn });
        if (accSide.excluded || accSide.nominalRate <= 0) return;
        const s = score(accSide, amount);
        const accEff = amount > 0 ? (accSide.value / amount) * 100 : accSide.nominalRate;
        const accCapped = amount > 0 && Math.abs(accSide.nominalRate - accEff) > 0.01;
        if (s > currentScore + 1e-9) {
          let detail;
          if (amount > 0) {
            const diffText = `比目前多 ${fmtMoney(accSide.value - base.totalValue)} 元`;
            detail = accCapped
              ? `本筆實質約 ${fmtRate(accEff)}%（約 ${fmtMoney(accSide.value)} 元，原回饋率 ${fmtRate(accSide.nominalRate)}% 但已達上限；${diffText}）`
              : `可享約 ${fmtRate(accEff)}%（本筆約 ${fmtMoney(accSide.value)} 元，${diffText}）`;
          } else {
            detail = `可享約 ${fmtRate(accSide.nominalRate)}%，高於目前組合的 ${fmtRate(base.nominalRate)}%`;
          }
          base.tips.push({
            type: "better",
            title: `帳戶回饋更划算${scoreLabel}`,
            text: `在「${merchant.name}」改用「${pay.name}」並連結「${acc}」付款（不刷信用卡）${detail}。`,
            accountName: acc,
            side: accSide,
          });
        } else {
          let detail;
          if (amount > 0) {
            detail = accCapped
              ? `本筆實質約 ${fmtRate(accEff)}%（約 ${fmtMoney(accSide.value)} 元，原回饋率 ${fmtRate(accSide.nominalRate)}% 但已達上限；不含信用卡回饋）`
              : `另有約 ${fmtRate(accEff)}%（約 ${fmtMoney(accSide.value)} 元；不含信用卡回饋）`;
          } else {
            detail = `另有約 ${fmtRate(accSide.nominalRate)}% 回饋（不含信用卡回饋）`;
          }
          base.tips.push({
            type: "info",
            title: "另有帳戶限定回饋",
            text: `「${pay.name}」連結「${acc}」付款${detail}，目前刷卡組合已不低於它。`,
            accountName: acc,
            side: accSide,
          });
        }
      });

      // 指定信用卡綁定加碼提示（目前選的卡不在名單內，且未被排除）
      if (!cardSide.excluded) {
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
      }
      return base;
    }

    // 3) 只選行動支付 → 單查
    base.mode = "payment";
    const ctx = { config, merchant, amount, today, paymentId: pay.id, cardId: null, options: {}, ignoreCards: true, optInKeys, scopeId: payScope, assumeActiveOn };
    const mk = (key, label, desc, rules, evalCtx) => {
      const side = computeSide(rules, evalCtx || ctx);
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

    const cardOnlyRules = compat.accountOnly
      ? []
      : paymentRules(pay, ["card"]).filter((r) => (r.fundingSource || "any") === "card" && r.mode !== "exclude");
    const matchedCardRules = cardOnlyRules.filter((r) => ruleMatches(r, ctx));
    if (matchedCardRules.length) {
      const mentioned = [];
      let hasGeneric = false;
      matchedCardRules.forEach((r) => {
        const only = toArr(r.when && r.when.cards);
        if (!only || !only.length) hasGeneric = true;
        else only.forEach((id) => mentioned.includes(id) || mentioned.push(id));
      });

      const cardPool = paymentRules(pay, ["card"]);
      if (!mentioned.length) {
        base.scenarios.push(
          mk("card", "綁定信用卡付款", "綁定信用卡付款時才有的回饋", cardPool, { config, merchant, amount, today, paymentId: pay.id, cardId: null, options: {}, ignoreCards: false, optInKeys, scopeId: payScope, assumeActiveOn })
        );
      } else {
        const anySig = base.scenarios[0].side.items.map((it) => it.name + ":" + it.ratePercent).join("|");
        if (hasGeneric) {
          const genSc = mk("card-generic", "綁定一般信用卡付款", "綁定一般支援之信用卡付款時適用的回饋", cardPool, {
            config, merchant, amount, today, paymentId: pay.id, cardId: null, options: {}, ignoreCards: false, optInKeys, scopeId: payScope, assumeActiveOn,
          });
          const genSig = genSc.side.items.map((it) => it.name + ":" + it.ratePercent).join("|");
          if (genSig !== anySig) base.scenarios.push(genSc);
        }
        const bySig = new Map();
        mentioned.forEach((cid) => {
          if (!checkCombination(config, { cardId: cid, paymentId: pay.id, merchantId: merchant.id }, idx).allowed) return;
          const sc = mk("card-" + cid, "", "", cardPool, {
            config, merchant, amount, today, paymentId: pay.id, cardId: cid, options: {}, ignoreCards: false, optInKeys, scopeId: payScope, assumeActiveOn,
          });
          const sig = (sc.side.excluded ? "X:" + sc.side.excluded.name : sc.side.items.map((it) => it.name + ":" + it.ratePercent).join("|"));
          if (sig === anySig) return;
          const name = idx.cardById[cid] ? `${idx.cardById[cid].bank}${idx.cardById[cid].name}` : cid;
          if (bySig.has(sig)) bySig.get(sig).names.push(name);
          else bySig.set(sig, { sc, names: [name] });
        });
        bySig.forEach(({ sc, names }) => {
          sc.label = `綁定指定信用卡付款（${names.join("／")}）`;
          sc.desc = `需綁定：${names.join("、")}`;
          base.scenarios.push(sc);
        });
      }
    }

    accountNames(pay, ctx).forEach((acc, i) => {
      base.scenarios.push(mk("account" + i, `連結「${acc}」付款`, "需使用此類帳戶付款才享有此回饋", paymentRules(pay, ["account"], acc)));
    });

    const key = (s) => (amount > 0 ? s.totalValue : s.nominalRate);
    let best = base.scenarios[0];
    base.scenarios.forEach((s) => key(s) > key(best) + 1e-9 && (best = s));
    best.isBest = base.scenarios.length > 1 && !best.side.excluded && key(best) > 0;
    const first = base.scenarios[0];
    base.bestScenario = best !== first && best.isBest ? best : null;
    if (base.bestScenario) {
      let rateDetail;
      if (amount > 0) {
        const capped = Math.abs(best.nominalRate - best.effectiveRate) > 0.01;
        const moreText = `比基本多 ${fmtMoney(best.totalValue - first.totalValue)} 元`;
        rateDetail = capped
          ? `本筆實質約 ${fmtRate(best.effectiveRate)}%（約 ${fmtMoney(best.totalValue)} 元，原回饋率 ${fmtRate(best.nominalRate)}% 但已達上限；${moreText}）`
          : `本筆約 ${fmtRate(best.effectiveRate)}%（約 ${fmtMoney(best.totalValue)} 元，${moreText}）`;
      } else {
        rateDetail = `最高約 ${fmtRate(best.nominalRate)}%（基本為 ${fmtRate(first.nominalRate)}%）`;
      }
      base.tips.push({
        type: "better",
        title: "有更高回饋的付款方式",
        text: `在「${merchant.name}」使用「${pay.name}」，${best.label}${rateDetail}。${best.desc}。`,
      });
    }
    base.components.push({ role: "payment", title: pay.name, subtitle: "單查行動支付", side: first.side });
    base.totalValue = first.totalValue;
    base.nominalRate = first.nominalRate;
    base.effectiveRate = first.effectiveRate;
    return attachPotential(base);
  }

  function normalizeSearchText(s) {
    return String(s || "").trim().toLowerCase().replace(/臺/g, "台");
  }

  function matchesQuery(haystack, query) {
    const q = normalizeSearchText(query);
    if (!q) return true;
    const h = normalizeSearchText(haystack);
    return q.split(/\s+/).every((t) => h.includes(t));
  }

  root.CardEngine = {
    calculate,
    buildIndex,
    resolveOptions,
    matchesQuery,
    taiwanToday,
    isTaiwanWeekend,
    isTaiwanHoliday,
    hasActiveOn,
    isActiveOnToday,
    describeActiveOn,
    formatConditionNote,
    isWeekdayLimited,
    ruleOptInKey,
    computeSide,
    getRestriction,
    formatRestrictionNote,
    getAllowedCards,
    checkCombination,
    GENERAL,
    DIRECT,
  };
})(typeof window !== "undefined" ? window : globalThis);
