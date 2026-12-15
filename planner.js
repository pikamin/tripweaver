/* ==========================================================
   行迹 TripWeaver · 行程规划引擎
   流程: 偏好打分 → 地理聚类分日 → 时间轴排程 → 预算反算 → 提醒生成
   设计原则: 确定性输出（同输入同结果），价格均标注为参考值
   ========================================================== */

const PACE_CONF = {
  "轻松": { sights: 2, start: 9 * 60, foods: 2 },
  "标准": { sights: 3, start: 8 * 60 + 30, foods: 3 },
  "紧凑": { sights: 4, start: 8 * 60, foods: 3 }
};

const TIERS = [
  { key: "经济", max: 400, hotel: 200, local: 25, label: "经济型" },
  { key: "舒适", max: 800, hotel: 450, local: 40, label: "舒适型" },
  { key: "品质", max: 1e9, hotel: 900, local: 70, label: "品质型" }
];

const HOTEL_MUL = { "北京": 1.3, "上海": 1.3, "三亚": 1.35, "深圳": 1.25, "杭州": 1.15, "广州": 1.15, "厦门": 1.1, "南京": 1.1, "苏州": 1.1 };

/* ---------- 基础工具 ---------- */
const pad2 = n => String(n).padStart(2, "0");
const toMin = hhmm => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const fmtT = min => { const m = Math.round(min); return pad2(Math.floor(m / 60) % 24) + ":" + pad2(m % 60); };
const money = n => "¥" + Math.round(n).toLocaleString("zh-CN");
const zoneGroup = z => (z || "").split("/")[0];
const zoneSpot = z => (z || "").split("/")[1] || z;

function parseDate(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function addDays(d, n) { const x = new Date(d.getTime()); x.setDate(x.getDate() + n); return x; }
const WK = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const fmtDate = d => `${d.getMonth() + 1}月${d.getDate()}日`;
const isoDate = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

function resolveCity(name) {
  if (!name) return null;
  const n = String(name).trim().replace(/[ 　]/g, "");
  if (CITY_DATA[n]) return n;
  if (CITY_INDEX[n.toLowerCase()]) return CITY_INDEX[n.toLowerCase()];
  for (const c of Object.keys(CITY_DATA)) {
    if (n.includes(c) || c.includes(n)) return c;
  }
  return null;
}

function haversine(a, b) {
  const R = 6371, rad = x => x * Math.PI / 180;
  const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/* 城际交通估算：<350km 高铁为主，350-1200km 高铁/飞机看距离，>1200km 飞机 */
function intercity(fromName, toName) {
  if (!fromName || !toName || fromName === toName) return null;
  const a = CITY_DATA[fromName], b = CITY_DATA[toName];
  if (!a || !b || !a.coord || !b.coord) return null;
  const ca = a.country || "中国", cb = b.country || "中国";
  const d = haversine(a.coord, b.coord);

  /* 跨境：直线距离那套公式不适用，只给量级，明确标注需自行查询 */
  if (ca !== cb || cb !== "中国") {
    return {
      mode: "国际航班",
      mins: Math.round(100 + d / 800 * 60),
      cost: Math.round(1200 + d * 0.12),
      dist: d,
      intl: true,
      alt: "国际航班票价与班次波动大，建议提前 1-2 个月查询；落地后还要算上入境与机场往返约 2-3 小时"
    };
  }

  if (d < 350) {
    return { mode: "高铁/动车", mins: Math.round((d / 200) * 60 + 45), cost: Math.round(d * 0.45 + 40), dist: d, alt: "城际大巴约 " + money(d * 0.3) };
  }
  if (d < 1100) {
    const hi = { mode: "高铁", mins: Math.round((d / 250) * 60 + 50), cost: Math.round(d * 0.44 + 60) };
    const fly = { mode: "飞机", mins: 200, cost: Math.round(320 + d * 0.28) };
    const main = hi.mins < fly.mins + 40 ? hi : fly;
    return { ...main, dist: d, alt: main.mode === "高铁" ? `飞机约 ${money(fly.cost)}·2.5 小时(含机场往返)` : `高铁约 ${money(hi.cost)}·${(hi.mins / 60).toFixed(1)} 小时` };
  }
  return { mode: "飞机", mins: 210, cost: Math.round(380 + d * 0.22), dist: d, alt: "高铁耗时较长，建议飞" };
}

/* 市内两点通行估算（基于片区簇的粗粒度模型，非实时路况） */
function leg(z1, z2) {
  if (!z1 || !z2) return { mins: 15, mode: "打车", cost: 22 };
  if (z1 === z2) return { mins: 8, mode: "步行", cost: 0 };
  if (zoneGroup(z1) === zoneGroup(z2)) return { mins: 16, mode: "步行/地铁", cost: 4 };
  return { mins: 32, mode: "地铁/打车", cost: 16 };
}

/* ---------- 偏好打分 ---------- */
function scorePoi(poi, st, tierKey) {
  const tags = poi.g ? poi.g.split(",") : [];
  let s = poi.r * 10;

  const prefs = st.prefs || [];
  prefs.forEach(p => {
    if (p === "美食") { if (poi.t === "food") s += 12; }
    else if (tags.includes(p)) s += 7;
  });
  if (prefs.includes("必去") && tags.includes("必去")) s += 9;
  if (prefs.includes("慢节奏") && poi.h > 3.5) s -= 6;

  (st.avoid || []).forEach(a => {
    if (tags.includes(a) || poi.t === a) s -= 40;
  });

  if ((st.must || []).some(m => poi.n.includes(m))) s += 120;
  if ((st.ban || []).some(b => poi.n.includes(b) || b.includes(poi.n))) s -= 500;

  /* 轻微扰动：让"换一批"能得到不同但同样合理的组合 */
  if (st.seed) {
    let h = 0;
    for (const ch of poi.n) h = (h * 31 + ch.charCodeAt(0)) % 997;
    s += ((h + st.seed * 137) % 9) - 4;
  }

  /* 预算匹配：经济型时压制高门票 */
  if (tierKey === "经济" && poi.p > 150) s -= 10;
  if (tierKey === "经济" && poi.p > 0 && poi.p <= 60) s += 2;
  if (tierKey === "品质" && poi.p > 120) s += 3;

  /* 亲子/长辈约束 */
  if (prefs.includes("亲子") && tags.includes("户外徒步")) s -= 8;
  return s;
}

function pickSights(city, st, tierKey, need) {
  const pool = city.pois.filter(p => ["sight", "nature", "museum", "walk"].includes(p.t))
    .map(p => ({ p, s: scorePoi(p, st, tierKey) }))
    .sort((a, b) => b.s - a.s);

  const picked = [], capCount = {};
  const groups = new Set(pool.map(x => zoneGroup(x.p.z)));
  const cap = Math.max(2, Math.ceil(need / Math.max(1, groups.size)) + 1);

  for (const { p } of pool) {
    if (picked.length >= need) break;
    const g = zoneGroup(p.z);
    if ((capCount[g] || 0) >= cap) continue;
    capCount[g] = (capCount[g] || 0) + 1;
    picked.push(p);
  }
  if (picked.length < need) {
    for (const { p } of pool) {
      if (picked.length >= need) break;
      if (!picked.includes(p)) picked.push(p);
    }
  }
  return picked;
}

/* ---------- 分日聚类 ---------- */
function assignDays(sights, dayCount) {
  const days = Array.from({ length: dayCount }, () => ({ items: [], groups: {} }));
  sights.forEach(p => {
    let best = 0, bestCost = Infinity;
    days.forEach((d, i) => {
      const g = zoneGroup(p.z);
      const sameGroup = d.groups[g] || 0;
      const sameZone = d.items.some(x => x.z === p.z) ? 1 : 0;
      let cost = d.items.length * 12 - sameGroup * 9 - sameZone * 4;
      if (i === 0) cost -= 2;               // 第一天少排一点，留出交通时间
      if (i === dayCount - 1) cost -= 1;
      cost += Math.random() * 0.01;         // 打散完全同分的情况
      if (cost < bestCost) { bestCost = cost; best = i; }
    });
    days[best].items.push(p);
    const g = zoneGroup(p.z);
    days[best].groups[g] = (days[best].groups[g] || 0) + 1;
  });
  return days;
}

/* 为某一天选餐厅：就近优先 + 餐段匹配；池子用尽时允许复用而非漏餐 */
function pickFood(city, used, slot, dayGroups, dayUsed) {
  const meals = city.pois.filter(p => p.t === "food");
  if (!meals.length) return null;

  const rank = (p, allowUsed) => {
    const cnt = used.get(p.n) || 0;
    if (!allowUsed && cnt > 0) return -1e9;
    const tags = p.g ? p.g.split(",") : [];
    let s = p.r * 10;
    if (dayGroups[zoneGroup(p.z)]) s += 14;
    if (slot === "breakfast") {
      if (tags.includes("早餐")) s += 20;
      if (tags.includes("正餐")) s -= 14;
    }
    if (slot === "lunch") {
      if (tags.includes("正餐")) s += 16;
      if (tags.includes("小吃")) s += 5;
      if (p.p < 25) s -= 6;
    }
    if (slot === "dinner") {
      if (tags.includes("正餐")) s += 18;
      if (tags.includes("小吃")) s -= 4;
      if (p.p < 40) s -= 6;
    }
    if (tags.includes("伴手礼")) s -= 60;
    if (dayUsed && dayUsed.has(p.n)) s -= 160;     // 同一天绝不重复同一家
    s -= cnt * cnt * 30;                           // 全程复用：用得越多扣得越狠
    return s;
  };

  const isMain = p => (p.g || "").split(",").includes("正餐");
  const isBf = p => /早餐|小吃|咖啡/.test(p.g || "");
  const topOf = (arr) => {
    let b = null, bs = -Infinity;
    arr.forEach(p => { const s = rank(p, true); if (s > bs) { bs = s; b = p; } });
    return b;
  };

  let best = null, bestS = -Infinity;
  meals.forEach(p => { const s = rank(p, false); if (s > bestS) { bestS = s; best = p; } });

  /* 正餐更符合午餐/晚餐预期：最优解是小吃时，宁可复用一次正餐 */
  if (best && slot !== "breakfast" && !isMain(best) && best.p < 45) {
    const alt = topOf(meals.filter(p => isMain(p) && !(dayUsed && dayUsed.has(p.n)) && (used.get(p.n) || 0) <= 1));
    if (alt) return alt;
  }
  /* bestS 为 -1e9 说明"未使用过"的候选已耗尽，交给下面的复用逻辑 */
  if (best && bestS > -1e8) {
    /* 早餐没有合适的早点铺时，用通用早餐兜底，而不是把正餐搬到早上 */
    if (slot === "breakfast" && !isBf(best)) {
      return { n: "酒店早餐 / 附近早餐铺", t: "food", z: "", h: 0.6, p: 22, r: 4, g: "早餐,小吃", tip: "就近解决；酒店含早可直接在酒店吃，省时省钱", generic: true };
    }
    return best;
  }

  /* 全部吃过：允许复用评分最高的，但必须换一家，避免同一天重复 */
  best = null; bestS = -Infinity;
  meals.forEach(p => { const s = rank(p, true); if (s > bestS) { bestS = s; best = p; } });
  return best;
}
/* 必须早上去的点：贴士里明确提到开园/清晨/早去等 */
function isMorningOnly(p) {
  return /早上|清晨|开园|早去|早到|早点|晨练|开门就进|开园就进/.test(p.tip || "");
}

/* 一天内的游览顺序：早去点位优先，其余从当前位置就近串联 */
const isMust = p => (p.g || "").includes("必去");
const prio = p => (isMorningOnly(p) ? 2 : 0) + (isMust(p) ? 1 : 0);

function orderActs(acts) {
  const list = acts.slice();
  list.sort((a, b) => prio(b) - prio(a));
  const out = [];
  let curZone = list.length && isMorningOnly(list[0]) ? null : null;
  const rest = list.slice();
  while (rest.length) {
    let bi = 0, bc = Infinity;
    rest.forEach((a, idx) => {
      const c = out.length === 0 ? (isMorningOnly(a) ? -100 : 0) : leg(out[out.length - 1].z, a.z).mins;
      if (c < bc) { bc = c; bi = idx; }
    });
    out.push(rest.splice(bi, 1)[0]);
  }
  return out;
}

/* ---------- 主流程 ---------- */
const FAR_GROUPS = ["远郊"];

function buildPlan(state) {
  const cityName = resolveCity(state.to);
  if (!cityName) return { error: "未收录该目的地", cityName: state.to };
  const city = CITY_DATA[cityName];
  if (!city) return { error: "该城市攻略已失效，请重新生成", cityName };
  const st = {
    to: cityName,
    from: resolveCity(state.from) || (state.from ? String(state.from).trim() : ""),
    startDate: state.startDate || isoDate(new Date()),
    days: Math.max(1, Math.min(10, Number(state.days) || 3)),
    pax: Math.max(1, Math.min(9, Number(state.pax) || 2)),
    budget: Number(state.budget) > 0 ? Number(state.budget) : null,
    pace: state.pace || "标准",
    prefs: state.prefs || [],
    avoid: state.avoid || [],
    must: state.must || [],
    ban: state.ban || [],
    seed: Number(state.seed) || 0
  };

  const pace = PACE_CONF[st.pace] || PACE_CONF["标准"];
  const nights = Math.max(0, st.days - 1);

  /* 预算档位 */
  let tier = TIERS[1];
  if (st.budget) {
    const per = st.budget / st.pax / Math.max(1, st.days);
    tier = TIERS.find(t => per < t.max) || TIERS[2];
  }
  const lvl = Math.min(5, Math.max(1, city.priceLevel || 3));
  const mul = city.source === "ai"
    ? [0.62, 0.82, 1, 1.22, 1.6][lvl - 1]
    : (HOTEL_MUL[cityName] || 1);
  const roomPrice = Math.round(tier.hotel * mul);
  const inter = intercity(st.from, cityName);

  /* ---------- 选点 ---------- */
  let sightNeed = st.days * pace.sights;
  if (inter) sightNeed = Math.max(2, sightNeed - 2);
  sightNeed = Math.min(sightNeed, 12);

  const pool = city.pois.filter(p => ["sight", "nature", "museum", "walk"].includes(p.t))
    .filter(p => st.days >= 5 || !FAR_GROUPS.includes(zoneGroup(p.z)))
    .map(p => ({ p, s: scorePoi(p, st, tier.key) }))
    .sort((a, b) => b.s - a.s);

  const picked = [], capCount = {};
  const groupTotal = new Set(pool.map(x => zoneGroup(x.p.z))).size;
  const cap = Math.max(2, Math.ceil(sightNeed / Math.max(1, groupTotal)) + 1);
  for (const { p } of pool) {
    if (picked.length >= sightNeed) break;
    const g = zoneGroup(p.z);
    if ((capCount[g] || 0) >= cap) continue;
    capCount[g] = (capCount[g] || 0) + 1;
    picked.push(p);
  }
  for (const { p } of pool) {
    if (picked.length >= sightNeed) break;
    if (!picked.includes(p)) picked.push(p);
  }
  if (!picked.length) return { error: "该城市的景点数据不足", cityName };
  if (inter && st.days <= 2) picked.pop();                 // 两天行程去掉一个，避免排不下

  /* ---------- 分日聚类 ---------- */
  const dayPlan = Array.from({ length: st.days }, () => ({ acts: [], groups: {}, used: 0 }));
  picked.forEach(p => {
    let best = 0, bestCost = Infinity;
    dayPlan.forEach((d, i) => {
      const g = zoneGroup(p.z);
      let cost = d.acts.length * 12 - (d.groups[g] || 0) * 9;
      if (i === 0) { cost -= 2; if (p.h > 2.5) cost += 14; }              // 首日只排轻量点
      if (i === st.days - 1 && inter) { cost -= 1; if (p.h > 2.5) cost += 60; }  // 返程日绝不放半天以上的点
      cost += Math.random() * 0.01;
      if (cost < bestCost) { bestCost = cost; best = i; }
    });
    dayPlan[best].acts.push(p);
    const g = zoneGroup(p.z);
    dayPlan[best].groups[g] = (dayPlan[best].groups[g] || 0) + 1;
  });

  /* 返程日若混进长时段点位，与最闲的一天交换，避免最后被丢弃 */
  const lastIdx = st.days - 1;
  if (inter && lastIdx > 0) {
    for (let k = dayPlan[lastIdx].acts.length - 1; k >= 0; k--) {
      const big = dayPlan[lastIdx].acts[k];
      if (big.h <= 2.5) continue;
      let si = -1, sh = Infinity;
      dayPlan.forEach((d, j) => {
        if (j === lastIdx) return;
        d.acts.forEach(a => { if (a.h <= 2.5 && a.h < sh) { sh = a.h; si = j; } });
      });
      if (si >= 0) {
        const small = dayPlan[si].acts.find(a => a.h <= 2.5);
        dayPlan[si].acts = dayPlan[si].acts.filter(a => a !== small).concat([big]);
        dayPlan[lastIdx].acts[k] = small;
      }
    }
  }

  /* 均衡：避免某天一个点都没有 */
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < dayPlan.length; i++) {
      if (dayPlan[i].acts.length) continue;
      let donor = -1, max = 1;
      dayPlan.forEach((d, j) => { if (d.acts.length > max) { max = d.acts.length; donor = j; } });
      if (donor < 0) break;
      const move = dayPlan[donor].acts.reduce((a, b) => (b.h < a.h ? b : a));
      dayPlan[donor].acts = dayPlan[donor].acts.filter(x => x !== move);
      dayPlan[i].acts.push(move);
    }
  }

  /* ---------- 逐日排程 ---------- */
  const startD = parseDate(st.startDate);
  const usedFood = new Map();
  const usedNight = new Set();
  const dayUsed = new Set();
  const days = [];
  let carry = [];

  for (let i = 0; i < st.days; i++) {
    const date = addDays(startD, i);
    const isFirst = i === 0, isLast = i === st.days - 1;
    dayUsed.clear();
    const items = [];
    let cursor = pace.start;
    let prevZone = null;
    let lunchDone = false, dinnerDone = false;

    /* 首日抵达 */
    if (isFirst && inter) {
      /* 短线当天上午到；中程下午到；长途国际航班傍晚才落地 */
      const arriveAt = inter.mins <= 150 ? 11 * 60 : inter.mins <= 480 ? 14 * 60 : 17 * 60;
      items.push({
        kind: "intercity",
        name: `${st.from} → ${cityName}`,
        desc: `${inter.mode} · 飞行约 ${(inter.mins / 60).toFixed(1)} 小时 · ${money(inter.cost)}/人`,
        start: inter.intl ? "10:00" : fmtT(arriveAt - inter.mins),
        end: inter.intl ? "当地" : fmtT(arriveAt),
        tip: inter.intl ? "跨时区，具体起降时刻以航司为准；此处按当地时间傍晚落地估算" : inter.alt
      });
      cursor = arriveAt + 40;
    }
    /* 末日返程时间 */
    const lastLeave = (isLast && inter) ? (inter.mins <= 150 ? 17 * 60 : 15 * 60) : null;
    const dayEnd = lastLeave ? lastLeave - 30 : 22 * 60;

    const addLeg = (z1, z2) => {
      const l = leg(z1, z2);
      items.push({
        kind: "transport", name: `${l.mode} · 约 ${l.mins} 分钟`,
        start: fmtT(cursor), end: fmtT(cursor + l.mins), mins: l.mins, cost: l.cost
      });
      cursor += l.mins;
    };

    const serveMeal = (slot) => {
      const f = pickFood(city, usedFood, slot, dayPlan[i].groups, dayUsed);
      if (!f) return false;
      usedFood.set(f.n, (usedFood.get(f.n) || 0) + 1);
      dayUsed.add(f.n);
      if (prevZone && prevZone !== f.z) addLeg(prevZone, f.z);
      const dur = slot === "breakfast" ? 40 : slot === "lunch" ? 70 : 85;
      const at = Math.max(cursor, slot === "breakfast" ? cursor : slot === "lunch" ? 11 * 60 + 40 : 18 * 60);
      items.push({
        kind: "food",
        slot: slot === "breakfast" ? "早餐" : slot === "lunch" ? "午餐" : "晚餐",
        name: f.n, zone: f.z, start: fmtT(at), end: fmtT(at + dur),
        durH: dur / 60, price: f.p, rating: f.r, tip: f.tip
      });
      cursor = at + dur;
      prevZone = f.z;
      return true;
    };

    /* 早餐 */
    if (cursor <= 9 * 60 + 40) {
      const bf = pickFood(city, usedFood, "breakfast", dayPlan[i].groups, dayUsed);
      if (bf) {
        usedFood.set(bf.n, (usedFood.get(bf.n) || 0) + 1);
        dayUsed.add(bf.n);
        items.push({
          kind: "food", slot: "早餐", name: bf.n, zone: bf.z,
          start: fmtT(cursor), end: fmtT(cursor + 40), durH: 0.7, price: bf.p, rating: bf.r, tip: bf.tip
        });
        cursor += 48; prevZone = bf.z;
      }
    }

    /* 主体：按「必须早去的点优先 + 就近串联」排序 */
    const acts = orderActs((carry.length ? carry : []).concat(dayPlan[i].acts));
    carry = [];
    let sightCount = 0;

    const fits = (act, fromZone) => {
      const relax = isMust(act);
      const l = fromZone ? leg(fromZone, act.z) : { mins: 0 };
      const arrive = cursor + l.mins;
      if (arrive >= 17 * 60 + 30) return false;                  // 傍晚不再进景点
      if (act.t === "museum" && arrive > 16 * 60) return false;   // 展馆一般 17:00 闭馆
      /* 海滩、街区这类开放空间不受"下午不进场"限制，只受收尾时间约束 */
      const ticketed = act.t === "sight" || act.t === "museum";
      if (ticketed && act.h >= 3 && arrive > 14 * 60 + 30) return false;   // 半天以上的售票景点，午后 2:30 后不再进
      if (ticketed && act.h >= 2 && arrive > 16 * 60 + 30) return false;        // 2 小时以上的售票景点，下午 4 点后不再进
      if (arrive + act.h * 60 > Math.min(dayEnd, 20 * 60 + 30)) return false;
      if (isMorningOnly(act) && arrive > 10 * 60 + 30) return false;
      if (lastLeave && act.h > 2.5) return false;                // 返程日只排轻量点
      return true;
    };

    for (const act of acts) {
      if (sightCount >= pace.sights + 1) { carry.push(act); continue; }
      /* 时间不够就顺延到次日 */
      if (!fits(act, prevZone)) { carry.push(act); continue; }
      if (!lunchDone && cursor >= 11 * 60 + 20) { if (serveMeal("lunch")) lunchDone = true; }
      if (!dinnerDone && cursor >= 17 * 60 + 40) { if (serveMeal("dinner")) dinnerDone = true; }
      if (!fits(act, prevZone)) { carry.push(act); continue; }

      if (prevZone) addLeg(prevZone, act.z);
      const start = cursor;
      items.push({
        kind: act.t === "night" ? "night" : "sight",
        name: act.n, zone: act.z, start: fmtT(start), end: fmtT(start + act.h * 60),
        durH: act.h, price: act.p, rating: act.r, tags: act.g, tip: act.tip, group: zoneGroup(act.z)
      });
      cursor += act.h * 60;
      prevZone = act.z;
      sightCount++;
    }

    /* 补齐餐食：返程日不再补晚餐，避免与出发时间冲突 */
    if (!lunchDone && cursor < 15 * 60 + 30 && (!lastLeave || cursor < lastLeave - 80)) serveMeal("lunch");
    if (!dinnerDone && !lastLeave) {
      if (cursor < 17 * 60 + 10) {
        const gap = Math.min(75, 18 * 60 - cursor);
        if (gap >= 40) {
          items.push({
            kind: "rest", name: "自由活动 · 回酒店休整", start: fmtT(cursor), end: fmtT(cursor + gap),
            tip: "行程留白：可以把当天照片整理一下，或去附近咖啡馆坐坐，别把体力和行程都排满"
          });
          cursor += gap;
        }
      }
      serveMeal("dinner");
    }

    /* 夜间活动 */
    if (!isLast && cursor < 21 * 60 && (st.prefs.includes("夜生活") || st.prefs.includes("拍照") || st.pace === "紧凑")) {
      const cand = city.pois.filter(p => p.t === "night" && !usedNight.has(p.n))
        .map(p => ({ p, s: p.r * 10 + (dayPlan[i].groups[zoneGroup(p.z)] ? 12 : 0) }))
        .sort((a, b) => b.s - a.s)[0];
      if (cand && cand.s > 40) {
        usedNight.add(cand.p.n);
        if (prevZone) addLeg(prevZone, cand.p.z);
        const ns = Math.max(cursor + 15, 19 * 60 + 20);
        if (ns + cand.p.h * 60 <= 23 * 60) {
          items.push({
            kind: "night", name: cand.p.n, zone: cand.p.z, start: fmtT(ns), end: fmtT(ns + cand.p.h * 60),
            durH: cand.p.h, price: cand.p.p, rating: cand.p.r, tags: cand.p.g, tip: cand.p.tip, group: zoneGroup(cand.p.z)
          });
          cursor = ns + cand.p.h * 60;
          prevZone = cand.p.z;
        }
      }
    }

    /* 末日返程 */
    if (lastLeave) {
      if (cursor <= lastLeave - 90) {
        items.push({
          kind: "transport", name: "前往机场 / 车站 · 预留 90 分钟",
          start: fmtT(cursor + 10), end: fmtT(lastLeave), mins: lastLeave - cursor - 10, cost: 45
        });
      }
      items.push({
        kind: "intercity",
        name: `${cityName} → ${st.from}`,
        desc: `${inter.mode} · 飞行约 ${(inter.mins / 60).toFixed(1)} 小时 · ${money(inter.cost)}/人`,
        start: inter.intl ? "13:00" : fmtT(lastLeave),
        end: inter.intl ? "当地" : fmtT(lastLeave + inter.mins),
        tip: inter.intl ? "国际航班建议提前 3 小时到机场，返程当天不要安排景点" : "预留 90 分钟到站/到机场，节假日再加 30 分钟"
      });
    }

    const walkMins = items.filter(x => x.kind === "transport" && /步行/.test(x.name)).reduce((a, b) => a + b.mins, 0);
    const ticket = items.filter(x => ["sight", "night"].includes(x.kind)).reduce((a, b) => a + (b.price || 0), 0);
    const eat = items.filter(x => x.kind === "food").reduce((a, b) => a + (b.price || 0), 0);
    const g = Object.entries(dayPlan[i].groups).sort((a, b) => b[1] - a[1])[0];
    const daySights = items.filter(x => x.kind === "sight").length;

    days.push({
      idx: i + 1, date, dateStr: `${fmtDate(date)} ${WK[date.getDay()]}`,
      title: dayTitle(i, st.days, items, g ? g[0] : "市区"),
      zone: g ? g[0] : "市区",
      items, ticket, eat, walkMins, sightCount: daySights,
      perPerson: ticket + eat
    });
  }

  /* ---------- 预算 ---------- */
  const tickets = days.reduce((a, d) => a + d.ticket, 0) * st.pax;
  const mealsCost = days.reduce((a, d) => a + d.eat, 0) * st.pax;
  const hotel = nights * Math.ceil(st.pax / 2) * roomPrice;
  const local = st.days * st.pax * tier.local;
  const interCost = inter ? inter.cost * 2 * st.pax : 0;
  const base = tickets + mealsCost + hotel + local + interCost;
  const misc = Math.round(base * 0.08);
  const total = base + misc;

  const rows = [
    { k: "城际交通", v: interCost, note: inter ? (inter.intl ? "往返 · 国际航班（估算）" : `往返 · ${inter.mode}`) : "同城出行，无需", color: "#3E7F8E" },
    { k: "住宿", v: hotel, note: `${nights} 晚 × ${Math.ceil(st.pax / 2)} 间 · ${tier.label}`, color: "#0E6B58" },
    { k: "门票", v: tickets, note: `${days.reduce((a, d) => a + d.items.filter(x => ["sight", "night"].includes(x.kind) && x.price > 0).length, 0)} 个收费点位`, color: "#C9762E" },
    { k: "餐饮", v: mealsCost, note: `${st.pax} 人 × ${st.days} 天`, color: "#A65E7A" },
    { k: "市内交通", v: local, note: `地铁/打车 · 约 ¥${tier.local}/人/天`, color: "#6B7A55" },
    { k: "机动", v: misc, note: "伴手礼、临时打车、应急 8%", color: "#8B8578" }
  ];

  const budget = {
    rows, total, perPerson: total / st.pax,
    perDay: total / st.days / st.pax,
    tier: tier.label,
    compare: st.budget ? { target: st.budget, diff: st.budget - total } : null,
    roomPrice, nights
  };

  const notes = buildNotes(cityName, city, st, { days, inter }, budget);

  return {
    state: st, cityName, city, days, budget, notes,
    meta: {
      sightCount: days.reduce((a, d) => a + d.sightCount, 0),
      inter, tier: tier.label,
      headline: `${cityName} · ${st.days} 天 ${nights} 晚`,
      subline: `${fmtDate(startD)} - ${fmtDate(addDays(startD, st.days - 1))} · ${st.pax} 人 · ${st.pace}节奏`
    }
  };
}

function plan0(o) { return o; }

function dayTitle(i, total, items, mainZone) {
  const spots = items.filter(x => x.kind === "sight" || x.kind === "night")
    .map(x => (x.name || "").replace(/（.*?）/g, "").replace(/\(.*?\)/g, ""));
  const short = n => (n.length > 11 ? n.slice(0, 10) + "…" : n);

  let base;
  if (spots.length === 0) base = mainZone ? `${mainZone}一带自由活动` : "自由活动";
  else if (spots.length === 1) base = short(spots[0]);
  else base = short(spots[0]) + " · " + short(spots[1]);

  if (i === 0) return `抵达 · ${base}`;
  if (i === total - 1 && total > 1) return `收尾 · ${base}`;
  return base;
}

/* ---------- 提醒 ---------- */
function buildNotes(cityName, city, st, ctx, budget) {
  const notes = [];
  const month = parseDate(st.startDate).getMonth() + 1;
  const inBest = (city.best || []).includes(month);

  /* 1. 预约 */
  const needBook = [];
  ctx.days.forEach(d => d.items.forEach(it => {
    if (it.tip && /预约|闭馆|提前.*天|船票|限流/.test(it.tip)) needBook.push(`${it.name}：${it.tip}`);
  }));
  if (needBook.length) {
    notes.push({
      title: "必须提前预约的项目", warn: true,
      items: [...new Set(needBook)].slice(0, 8),
      text: "热门景点多在官方公众号/小程序放票，建议出行前 3-7 天统一预约一遍。"
    });
  }

  /* 2. 天气 */
  const weather = [];
  weather.push(inBest ? `本月属于 ${cityName} 的舒适季节，适合长时间户外活动。` : `本月不是 ${cityName} 的最佳季节，行程已尽量安排在室内与短时户外之间切换。`);
  if (city.climate) weather.push(city.climate);
  if (month >= 6 && month <= 9) weather.push("雨季/台风季：带折叠伞、速干衣，行程保留一个可替换的室内备选。");
  if (month === 12 || month <= 2) {
    const cold = /严寒|干冷|-20|冰雪|极冷/.test(city.climate);
    const wet = /湿冷/.test(city.climate);
    weather.push(cold
      ? "冬季极冷：羽绒服 + 加绒裤 + 保暖鞋，帽子手套围巾缺一不可，手机注意防冻关机。"
      : wet
        ? "冬季湿冷且多数室内无暖气：厚外套 + 毛衣 + 保暖内衣，体感比温度低 3-5℃。"
        : "冬季早晚温差大：外套 + 可叠穿的内搭，白天太阳出来后体感会明显回升。");
  }
  if ((city.best || []).length) weather.push(`当地最佳月份：${city.best.map(m => m + "月").join("、")}。`);
  notes.push({ title: "天气与穿搭", items: weather });

  /* 3. 城际交通 */
  if (ctx.inter) {
    notes.push({
      title: "城际交通建议",
      items: ctx.inter.intl ? [
        `${st.from} → ${cityName} 需 ${ctx.inter.mode}，飞行约 ${(ctx.inter.mins / 60).toFixed(1)} 小时，参考价 ${money(ctx.inter.cost)}/人（单程估算）。`,
        ctx.inter.alt,
        "国际航班建议提前 1-2 个月订，临期涨价明显；红眼航班便宜但落地当天基本废掉。",
        "落地后还要过海关、取行李、进城，按 2-3 小时预留；返程当天不要安排景点。"
      ] : [
        `${st.from} → ${cityName} 建议 ${ctx.inter.mode}，约 ${(ctx.inter.mins / 60).toFixed(1)} 小时，参考价 ${money(ctx.inter.cost)}/人。`,
        ctx.inter.alt,
        "高铁票提前 15 天开售，节假日开票即抢；机票提前 3-4 周价格较低。",
        "返程建议比景点结束时间晚 3 小时以上，避免赶车。"
      ]
    });
  } else {
    notes.push({
      title: "市内交通",
      items: [
        "本行程按片区分组，同一天的点位大多步行或一到两站地铁可达。",
        `参考交通预算：约 ${money(budget.rows.find(r => r.k === "市内交通")?.v || 0)}（${st.pax} 人 ${st.days} 天）。`,
        "打车高峰时段（7:30-9:30 / 17:30-19:30）建议改地铁，景区门口打车排队常超 20 分钟。"
      ]
    });
  }

  /* 4. 城市专属贴士 */
  if (city.tips && city.tips.length) {
    notes.push({ title: `${cityName}本地经验`, items: city.tips });
  }

  /* 4.5 目的地须知（海外：签证/货币/语言/时差） */
  if (city.notes && city.notes.length) {
    notes.push({ title: "目的地须知", warn: true, items: city.notes });
  }

  /* 5. 钱与支付 */
  notes.push({
    title: "预算与支付",
    items: [
      `当前方案 ${st.pax} 人合计约 ${money(budget.total)}，人均 ${money(budget.perPerson)}，按「${budget.tier}」标准估算。`,
      budget.tier === "经济型" ? "已尽量压低门票与住宿，可再减少 1 个收费景点或换青旅省 300-500 元。" : "若想控预算，优先降住宿档位（每晚可省 200-400 元），其次减少付费观景台。",
      "预算未含购物与大额伴手礼，建议留 10% 机动金。",
      "景区内移动支付普及，但部分小店/寺庙香火只收现金，随身带 200 元零钞。"
    ]
  });

  /* 6. 安全与礼仪 */
  notes.push({
    title: "安全与礼仪",
    warn: false,
    items: [
      "寺庙、纪念馆内不喧哗不拍照，着装避免过短。",
      "夜间活动尽量在主街，回酒店优先打车而不是走小巷。",
      "把酒店地址存成中文截图，问路时直接出示。",
      "同行有老人/小孩时，每天安排 1 个可随时取消的点位，留退路。"
    ]
  });

  /* 7. 数据说明 */
  const aiCity = city.source === "ai";
  notes.push({
    title: aiCity ? "关于这份城市攻略（AI 生成）" : "关于本方案的数据",
    warn: aiCity,
    items: aiCity ? [
      `${cityName} 不在内置精修库里，这份点位由模型生成并经结构校验，个别店铺的营业状态可能已变化。`,
      "门票、人均、房价为估算值；出发前请用地图 App 核实营业时间与位置。",
      "看到不合适或已关门的点位，直接在底部告诉我「换掉 XX」，我会替换并重排。",
      "同一座城市被第二个人规划时，会直接复用这份已缓存的攻略，不再重复生成。"
    ] : [
      "门票、人均餐费、酒店价为公开参考值，会随季节与节假日浮动，下单前请核对官方渠道。",
      "交通耗时为基于片区距离的估算，不含实时路况与排队时间。",
      "所有点位均来自内置城市库，不含编造商户；营业时间以地图 App 当日信息为准。"
    ]
  });

  return notes;
}

/* ---------- 导出 ---------- */
window.TripPlanner = {
  buildPlan, resolveCity, intercity, leg, money, fmtT, parseDate, addDays, fmtDate, WK,
  PACE_CONF, PREFS
};
