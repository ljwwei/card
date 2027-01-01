// 回饋設定檔（JSON）驗證器：發佈前檢查格式與欄位參照，回傳中文錯誤／警告與摘要。

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_\-.]*$/;
const MODES = ["base", "override", "bonus", "exclude"];
const FUNDING = ["any", "card", "account"];
const ROUNDING = ["floor", "round", "ceil", "none"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WHEN_KEYS = [
  "merchants",
  "categories",
  "excludeMerchants",
  "excludeCategories",
  "payments",
  "excludePayments",
  "cards",
  "cardOptions",
  "minAmount",
];
const ACTIVE_ON_KEYS = [
  "weekdays",
  "dayOfMonthParity",
  "daysOfMonth",
  "dayOfMonthFrom",
  "holiday",
  "birthdayMonth",
];
const RULE_KEYS = [
  "name",
  "mode",
  "when",
  "ratePercent",
  "capReward",
  "capSpend",
  "capPeriod",
  "rewardUnit",
  "unitValue",
  "rounding",
  "group",
  "note",
  "requiresRegistration",
  "limited",
  "validFrom",
  "validUntil",
  "fundingSource",
  "requiredAccount",
  "activeOn",
  "conditionLabel",
];
const MAX_ERRORS = 80;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v) => typeof v === "string" && v.trim() !== "";
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isStrArr = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");

function validDate(s) {
  if (typeof s !== "string" || !DATE_RE.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function validateConfig(cfg) {
  const errors = [];
  const warnings = [];
  const E = (path, msg) => errors.push(`${path}：${msg}`);
  const W = (path, msg) => warnings.push(`${path}：${msg}`);

  if (!isObj(cfg)) {
    return { errors: ["最外層必須是 JSON 物件（以 { 開頭、} 結尾）"], warnings, summary: null };
  }

  if (cfg.schemaVersion !== 1) E("schemaVersion", "必須是數字 1");

  if (cfg.meta !== undefined) {
    if (!isObj(cfg.meta)) E("meta", "必須是物件");
    else {
      for (const k of ["periodLabel", "notice"]) {
        if (cfg.meta[k] !== undefined && typeof cfg.meta[k] !== "string") E(`meta.${k}`, "必須是文字");
      }
    }
  }

  for (const key of ["merchantCategories", "merchants", "paymentMethods", "cards"]) {
    if (!Array.isArray(cfg[key])) E(key, "必須是陣列（沒有資料請填 []）");
  }
  if (errors.length) return { errors: errors.slice(0, MAX_ERRORS), warnings, summary: null };

  if (cfg.cards.length > 500) E("cards", "最多 500 張卡");
  if (cfg.merchants.length > 3000) E("merchants", "最多 3000 家店家");
  if (cfg.paymentMethods.length > 100) E("paymentMethods", "最多 100 個行動支付");

  // ---- 分類 ----
  const categoryIds = new Set();
  cfg.merchantCategories.forEach((c, i) => {
    const p = `merchantCategories[${i}]`;
    if (!isObj(c)) return E(p, "必須是物件");
    if (!isStr(c.id) || !ID_RE.test(c.id)) E(`${p}.id`, "必須是英文字母／數字／-／_ 組成的文字");
    else if (categoryIds.has(c.id)) E(`${p}.id`, `重複的 id「${c.id}」`);
    else categoryIds.add(c.id);
    if (!isStr(c.name)) E(`${p}.name`, "必須填寫名稱");
  });

  // ---- 店家 ----
  const merchantIds = new Set();
  cfg.merchants.forEach((m, i) => {
    const p = `merchants[${i}]`;
    if (!isObj(m)) return E(p, "必須是物件");
    if (!isStr(m.id) || !ID_RE.test(m.id)) E(`${p}.id`, "必須是英文字母／數字／-／_ 組成的文字");
    else if (merchantIds.has(m.id)) E(`${p}.id`, `重複的 id「${m.id}」`);
    else merchantIds.add(m.id);
    if (!isStr(m.name)) E(`${p}.name`, "必須填寫名稱");
    if (m.category === undefined) W(p, `店家「${m.name || m.id}」沒有填 category`);
    else if (!categoryIds.has(m.category)) E(`${p}.category`, `找不到分類「${m.category}」，請先在 merchantCategories 建立`);
    if (m.aliases !== undefined && !isStrArr(m.aliases)) E(`${p}.aliases`, "必須是文字陣列");
    if (m.hidden !== undefined && typeof m.hidden !== "boolean") E(`${p}.hidden`, "必須是 true 或 false");
  });

  // ---- 行動支付（先收 id，供卡片規則參照）----
  const paymentIds = new Set();
  cfg.paymentMethods.forEach((pm, i) => {
    const p = `paymentMethods[${i}]`;
    if (!isObj(pm)) return;
    if (!isStr(pm.id) || !ID_RE.test(pm.id)) E(`${p}.id`, "必須是英文字母／數字／-／_ 組成的文字");
    else if (pm.id === "direct") E(`${p}.id`, "「direct」是系統保留字（代表直接刷卡），請換一個 id");
    else if (paymentIds.has(pm.id)) E(`${p}.id`, `重複的 id「${pm.id}」`);
    else paymentIds.add(pm.id);
  });

  // ---- 信用卡（先收 id 與選項，供支付規則參照）----
  const cardIds = new Set();
  const cardOptionMap = new Map(); // cardId -> { key -> Set(values) }
  cfg.cards.forEach((c, i) => {
    const p = `cards[${i}]`;
    if (!isObj(c)) return E(p, "必須是物件");
    if (!isStr(c.id) || !ID_RE.test(c.id)) E(`${p}.id`, "必須是英文字母／數字／-／_ 組成的文字");
    else if (cardIds.has(c.id)) E(`${p}.id`, `重複的 id「${c.id}」`);
    else cardIds.add(c.id);
    if (!isStr(c.bank)) E(`${p}.bank`, "必須填寫發卡銀行");
    if (!isStr(c.name)) E(`${p}.name`, "必須填寫卡名");
    if (c.aliases !== undefined && !isStrArr(c.aliases)) E(`${p}.aliases`, "必須是文字陣列");

    const optMap = {};
    if (c.options !== undefined) {
      if (!Array.isArray(c.options)) E(`${p}.options`, "必須是陣列");
      else {
        const keys = new Set();
        c.options.forEach((o, j) => {
          const op = `${p}.options[${j}]`;
          if (!isObj(o)) return E(op, "必須是物件");
          if (!isStr(o.key) || !ID_RE.test(o.key)) E(`${op}.key`, "必須是英文字母／數字組成的文字");
          else if (keys.has(o.key)) E(`${op}.key`, `重複的 key「${o.key}」`);
          else keys.add(o.key);
          if (!isStr(o.label)) E(`${op}.label`, "必須填寫顯示名稱");
          if (!Array.isArray(o.choices) || o.choices.length === 0) {
            E(`${op}.choices`, "必須是至少一個選項的陣列");
            return;
          }
          const values = new Set();
          o.choices.forEach((ch, k) => {
            const cp = `${op}.choices[${k}]`;
            if (!isObj(ch)) return E(cp, "必須是物件");
            if (!isStr(ch.value)) E(`${cp}.value`, "必須是文字");
            else if (values.has(ch.value)) E(`${cp}.value`, `重複的 value「${ch.value}」`);
            else values.add(ch.value);
            if (!isStr(ch.label)) E(`${cp}.label`, "必須填寫顯示名稱");
          });
          if (o.default !== undefined && !values.has(o.default)) {
            E(`${op}.default`, `預設值「${o.default}」不在 choices 內`);
          }
          if (isStr(o.key)) optMap[o.key] = values;
        });
      }
    }
    cardOptionMap.set(c.id, optMap);
  });

  // ---- 規則 ----
  const totalRules = { count: 0 };

  function checkRefs(list, set, path, label, extra) {
    if (!isStrArr(list)) return E(path, "必須是文字陣列");
    list.forEach((id) => {
      if (!set.has(id) && !(extra && extra.includes(id))) E(path, `找不到${label}「${id}」`);
    });
  }

  function validateRule(rule, p, type, card) {
    totalRules.count++;
    if (!isObj(rule)) return E(p, "必須是物件");
    for (const k of Object.keys(rule)) {
      if (!RULE_KEYS.includes(k)) W(`${p}.${k}`, "未知欄位，系統會忽略");
    }
    if (!isStr(rule.name)) E(`${p}.name`, "必須填寫規則名稱");
    if (!MODES.includes(rule.mode)) E(`${p}.mode`, `必須是 ${MODES.join(" / ")} 其中之一`);

    if (rule.mode === "exclude") {
      if (rule.ratePercent !== undefined && !isNum(rule.ratePercent)) E(`${p}.ratePercent`, "必須是數字");
    } else if (!isNum(rule.ratePercent)) {
      E(`${p}.ratePercent`, "必須是數字（3.3 代表 3.3%，不能寫成字串或 0.033）");
    } else {
      if (rule.ratePercent < 0 || rule.ratePercent > 100) E(`${p}.ratePercent`, "必須介於 0～100");
      else if (rule.ratePercent > 0 && rule.ratePercent < 0.1) {
        W(`${p}.ratePercent`, `只有 ${rule.ratePercent}%，是否把 0.03（=3%）這類小數誤填了？`);
      } else if (rule.ratePercent > 30) W(`${p}.ratePercent`, `${rule.ratePercent}% 偏高，請確認`);
    }
    for (const k of ["capReward", "capSpend"]) {
      if (rule[k] !== undefined && rule[k] !== null && (!isNum(rule[k]) || rule[k] < 0)) {
        E(`${p}.${k}`, "必須是不小於 0 的數字，或 null（無上限）");
      }
    }
    if (rule.unitValue !== undefined && (!isNum(rule.unitValue) || rule.unitValue <= 0)) {
      E(`${p}.unitValue`, "必須是大於 0 的數字");
    }
    for (const k of ["capPeriod", "rewardUnit", "group", "note", "requiredAccount"]) {
      if (rule[k] !== undefined && rule[k] !== null && typeof rule[k] !== "string") E(`${p}.${k}`, "必須是文字");
    }
    if (rule.rounding !== undefined && !ROUNDING.includes(rule.rounding)) {
      E(`${p}.rounding`, `必須是 ${ROUNDING.join(" / ")} 其中之一`);
    }
    if (rule.requiresRegistration !== undefined && typeof rule.requiresRegistration !== "boolean") {
      E(`${p}.requiresRegistration`, "必須是 true 或 false");
    }
    if (rule.limited !== undefined && typeof rule.limited !== "boolean") {
      E(`${p}.limited`, "必須是 true 或 false");
    }
    for (const k of ["validFrom", "validUntil"]) {
      if (rule[k] !== undefined && rule[k] !== null && !validDate(rule[k])) {
        E(`${p}.${k}`, "日期格式必須是 YYYY-MM-DD 且為有效日期");
      }
    }
    if (validDate(rule.validFrom) && validDate(rule.validUntil) && rule.validFrom > rule.validUntil) {
      E(p, "validFrom 不能晚於 validUntil");
    }

    if (type === "payment") {
      if (rule.fundingSource !== undefined && !FUNDING.includes(rule.fundingSource)) {
        E(`${p}.fundingSource`, `必須是 ${FUNDING.join(" / ")} 其中之一`);
      }
      if (rule.fundingSource === "account" && !isStr(rule.requiredAccount)) {
        W(p, "fundingSource 是 account 時，建議填寫 requiredAccount（例如「連結任一銀行帳戶」）");
      }
    } else if (rule.fundingSource !== undefined || rule.requiredAccount !== undefined) {
      W(p, "fundingSource／requiredAccount 只用於行動支付的規則，信用卡規則會忽略");
    }

    if (rule.conditionLabel !== undefined && rule.conditionLabel !== null && typeof rule.conditionLabel !== "string") {
      W(`${p}.conditionLabel`, "必須是文字");
    }
    if (rule.activeOn !== undefined && rule.activeOn !== null) {
      if (!isObj(rule.activeOn)) {
        W(`${p}.activeOn`, "必須是物件");
      } else {
        const ao = rule.activeOn;
        for (const k of Object.keys(ao)) {
          if (!ACTIVE_ON_KEYS.includes(k)) W(`${p}.activeOn.${k}`, "未知日期條件，系統會忽略");
        }
        if (ao.weekdays !== undefined && (!Array.isArray(ao.weekdays) || !ao.weekdays.every((n) => Number.isInteger(n) && n >= 1 && n <= 7))) {
          W(`${p}.activeOn.weekdays`, "必須是 1～7 的整數陣列（1=週一…7=週日）");
        }
        if (ao.dayOfMonthParity !== undefined && ao.dayOfMonthParity !== "odd" && ao.dayOfMonthParity !== "even") {
          W(`${p}.activeOn.dayOfMonthParity`, '必須是 "odd" 或 "even"');
        }
        if (ao.daysOfMonth !== undefined && (!Array.isArray(ao.daysOfMonth) || !ao.daysOfMonth.every((n) => Number.isInteger(n) && n >= 1 && n <= 31))) {
          W(`${p}.activeOn.daysOfMonth`, "必須是 1～31 的整數陣列");
        }
        if (ao.dayOfMonthFrom !== undefined && (!Number.isInteger(ao.dayOfMonthFrom) || ao.dayOfMonthFrom < 1 || ao.dayOfMonthFrom > 31)) {
          W(`${p}.activeOn.dayOfMonthFrom`, "必須是 1～31 的整數");
        }
        if (ao.holiday !== undefined && typeof ao.holiday !== "boolean") {
          W(`${p}.activeOn.holiday`, "必須是 true 或 false");
        }
        if (ao.birthdayMonth !== undefined && typeof ao.birthdayMonth !== "boolean") {
          W(`${p}.activeOn.birthdayMonth`, "必須是 true 或 false");
        }
      }
    }

    if (rule.when === undefined) return;
    if (!isObj(rule.when)) return E(`${p}.when`, "必須是物件");
    const w = rule.when;
    for (const k of Object.keys(w)) {
      if (!WHEN_KEYS.includes(k)) W(`${p}.when.${k}`, "未知條件，系統會忽略");
    }
    if (w.merchants !== undefined) checkRefs(w.merchants, merchantIds, `${p}.when.merchants`, "店家 id");
    if (w.excludeMerchants !== undefined) checkRefs(w.excludeMerchants, merchantIds, `${p}.when.excludeMerchants`, "店家 id");
    if (w.categories !== undefined) checkRefs(w.categories, categoryIds, `${p}.when.categories`, "分類 id");
    if (w.excludeCategories !== undefined) checkRefs(w.excludeCategories, categoryIds, `${p}.when.excludeCategories`, "分類 id");
    if (w.payments !== undefined) {
      if (type === "payment") W(`${p}.when.payments`, "行動支付規則不需要 payments 條件，會被忽略");
      checkRefs(w.payments, paymentIds, `${p}.when.payments`, "行動支付 id", ["direct"]);
    }
    if (w.excludePayments !== undefined) {
      if (type === "payment") W(`${p}.when.excludePayments`, "行動支付規則不需要 excludePayments 條件，會被忽略");
      checkRefs(w.excludePayments, paymentIds, `${p}.when.excludePayments`, "行動支付 id", ["direct"]);
    }
    if (w.cards !== undefined) {
      if (type === "card") W(`${p}.when.cards`, "信用卡規則不需要 cards 條件，會被忽略");
      checkRefs(w.cards, cardIds, `${p}.when.cards`, "信用卡 id");
    }
    if (w.minAmount !== undefined && (!isNum(w.minAmount) || w.minAmount < 0)) {
      E(`${p}.when.minAmount`, "必須是不小於 0 的數字");
    }
    if (w.cardOptions !== undefined) {
      if (type !== "card") W(`${p}.when.cardOptions`, "只有信用卡規則可使用 cardOptions，會被忽略");
      else if (!isObj(w.cardOptions)) E(`${p}.when.cardOptions`, "必須是物件，例如 { \"level\": \"lv3\" }");
      else {
        const optMap = cardOptionMap.get(card.id) || {};
        for (const [k, v] of Object.entries(w.cardOptions)) {
          if (!optMap[k]) {
            E(`${p}.when.cardOptions.${k}`, `此卡沒有名為「${k}」的 options`);
            continue;
          }
          const vals = Array.isArray(v) ? v : [v];
          vals.forEach((val) => {
            if (!optMap[k].has(val)) E(`${p}.when.cardOptions.${k}`, `選項值「${val}」不存在於該 options 的 choices`);
          });
        }
      }
    }
  }

  cfg.paymentMethods.forEach((pm, i) => {
    const p = `paymentMethods[${i}]`;
    if (!isObj(pm)) return E(p, "必須是物件");
    if (!isStr(pm.name)) E(`${p}.name`, "必須填寫名稱");
    if (pm.note !== undefined && typeof pm.note !== "string") E(`${p}.note`, "必須是文字");
    if (pm.bindableNote !== undefined && pm.bindableNote !== null && typeof pm.bindableNote !== "string") {
      E(`${p}.bindableNote`, "必須是文字");
    }
    if (pm.bindableCards !== undefined && pm.bindableCards !== null) {
      checkRefs(pm.bindableCards, cardIds, `${p}.bindableCards`, "信用卡 id");
    }
    if (!Array.isArray(pm.rules)) return E(`${p}.rules`, "必須是陣列（沒有規則請填 []）");
    if (pm.rules.length > 200) E(`${p}.rules`, "單一支付最多 200 條規則");
    pm.rules.forEach((r, j) => validateRule(r, `${p}.rules[${j}]`, "payment", null));
  });

  // ---- 通路 × 支付限制（選填）----
  const restrictions = cfg.paymentRestrictions;
  if (restrictions !== undefined) {
    if (!Array.isArray(restrictions)) {
      E("paymentRestrictions", "必須是陣列（沒有資料請填 []）");
    } else {
      if (restrictions.length > 5000) E("paymentRestrictions", "最多 5000 筆限制");
      const seenPairs = new Set();
      restrictions.forEach((r, i) => {
        const p = `paymentRestrictions[${i}]`;
        if (!isObj(r)) return E(p, "必須是物件");
        if (!isStr(r.merchantId)) E(`${p}.merchantId`, "必須填寫店家 id");
        else if (!merchantIds.has(r.merchantId)) E(`${p}.merchantId`, `找不到店家 id「${r.merchantId}」`);
        if (!isStr(r.paymentId)) E(`${p}.paymentId`, "必須填寫行動支付 id（直接刷卡請填 direct）");
        else if (r.paymentId !== "direct" && !paymentIds.has(r.paymentId)) E(`${p}.paymentId`, `找不到行動支付 id「${r.paymentId}」`);
        if (isStr(r.merchantId) && isStr(r.paymentId)) {
          const pair = `${r.merchantId}::${r.paymentId}`;
          if (seenPairs.has(pair)) W(p, `重複的店家×支付組合「${r.merchantId} / ${r.paymentId}」，後者會覆蓋前者`);
          else seenPairs.add(pair);
        }
        if (!Array.isArray(r.allowedCards)) E(`${p}.allowedCards`, "必須是信用卡 id 陣列（皆不可用請填 []）");
        else {
          checkRefs(r.allowedCards, cardIds, `${p}.allowedCards`, "信用卡 id");
          if (r.allowedCards.length === 0 && !isStr(r.note)) W(p, "allowedCards 為空陣列時，建議填寫 note 說明原因");
        }
        if (r.note !== undefined && r.note !== null && typeof r.note !== "string") E(`${p}.note`, "必須是文字");
      });
    }
  }

  cfg.cards.forEach((c, i) => {
    const p = `cards[${i}]`;
    if (!isObj(c)) return;
    if (c.note !== undefined && typeof c.note !== "string") E(`${p}.note`, "必須是文字");
    if (!Array.isArray(c.rules)) return E(`${p}.rules`, "必須是陣列");
    if (c.rules.length > 200) E(`${p}.rules`, "單張卡最多 200 條規則");
    c.rules.forEach((r, j) => validateRule(r, `${p}.rules[${j}]`, "card", c));
    const label = `${c.bank || ""}${c.name || c.id}`;
    if (c.rules.length === 0) W(p, `「${label}」沒有任何回饋規則`);
    else if (!c.rules.some((r) => isObj(r) && (r.mode === "base" || r.mode === "override"))) {
      W(p, `「${label}」沒有 base／override 規則，計算時基本回饋會是 0%`);
    }
  });

  const summary = {
    counts: {
      cards: cfg.cards.length,
      paymentMethods: cfg.paymentMethods.length,
      merchants: cfg.merchants.length,
      merchantCategories: cfg.merchantCategories.length,
      paymentRestrictions: Array.isArray(cfg.paymentRestrictions) ? cfg.paymentRestrictions.length : 0,
      rules: totalRules.count,
    },
  };
  return { errors: errors.slice(0, MAX_ERRORS), warnings: warnings.slice(0, MAX_ERRORS), summary };
}

// 與目前線上版本比較：新增／移除／修改的項目
export function diffConfigs(oldCfg, newCfg) {
  const result = {};
  const sections = [
    ["cards", (x) => x.id, (x) => `${x.bank || ""} ${x.name || x.id}`.trim()],
    ["paymentMethods", (x) => x.id, (x) => x.name || x.id],
    ["merchants", (x) => x.id, (x) => x.name || x.id],
    ["merchantCategories", (x) => x.id, (x) => x.name || x.id],
    ["paymentRestrictions", (x) => `${x.merchantId}::${x.paymentId}`, (x) => `${x.merchantId} × ${x.paymentId}`],
  ];
  for (const [key, keyOf, nameOf] of sections) {
    const oldList = (oldCfg && Array.isArray(oldCfg[key]) && oldCfg[key]) || [];
    const newList = (newCfg && Array.isArray(newCfg[key]) && newCfg[key]) || [];
    const oldMap = new Map(oldList.map((x) => [keyOf(x), x]));
    const newMap = new Map(newList.map((x) => [keyOf(x), x]));
    const added = [];
    const removed = [];
    const changed = [];
    for (const [id, x] of newMap) {
      if (!oldMap.has(id)) added.push(nameOf(x));
      else if (JSON.stringify(oldMap.get(id)) !== JSON.stringify(x)) changed.push(nameOf(x));
    }
    for (const [id, x] of oldMap) if (!newMap.has(id)) removed.push(nameOf(x));
    result[key] = { before: oldList.length, after: newList.length, added, removed, changed };
  }
  return result;
}
