/* ==========================================================
   行迹 TripWeaver · 任意城市攻略包（AI 生成 + 校验 + 缓存）
   设计原则：
   1. 模型只负责"这座城市有哪些值得去的地方"，不做排程
   2. 输出必须过结构校验，不合格的点位直接丢弃，不静默放行
   3. 生成结果按城市缓存（本地 → 云端），第二个人直接复用，省时省钱
   4. 拿不到就明确报错，绝不降级成一个空方案
   ========================================================== */
(function () {
  "use strict";

  const TYPES = ["sight", "nature", "museum", "walk", "food", "night"];
  const TAGS = ["历史", "自然", "必去", "拍照", "亲子", "艺术展馆", "夜生活", "购物", "慢节奏",
    "户外徒步", "本地", "正餐", "小吃", "早餐", "咖啡", "海鲜", "火锅", "伴手礼", "夜景", "免费"];
  const LS_PREFIX = "tripweaver.city.";
  const memCache = {};

  function normKey(name) {
    return String(name || "").trim().toLowerCase()
      .replace(/[市省]\s*$/g, "")
      .replace(/\s+/g, "");
  }

  function isBuiltin(name) {
    const c = window.TripPlanner && window.TripPlanner.resolveCity(name);
    return !!(c && CITY_DATA[c] && !CITY_DATA[c].source);
  }

  /* ---------- 注册到 CITY_DATA，让规划引擎当成普通城市用 ---------- */
  function register(pack) {
    const key = pack.name;
    const city = {
      name: key,
      country: pack.country || "中国",
      coord: pack.coord,
      alias: [key + "市", key.toLowerCase()],
      climate: pack.climate || "",
      best: Array.isArray(pack.best) ? pack.best.filter(m => m >= 1 && m <= 12) : [],
      tips: (pack.tips || []).slice(0, 6),
      notes: (pack.notes || []).slice(0, 6),
      priceLevel: Math.min(5, Math.max(1, Number(pack.priceLevel) || 3)),
      source: "ai",
      summary: pack.summary || "",
      pois: pack.pois.map(p => ({ n: p.n, t: p.t, z: p.g, h: p.h, p: p.p, r: p.r, g: (p.tags || []).join(","), tip: p.tip || "" }))
    };
    CITY_DATA[key] = city;
    CITY_INDEX[key.toLowerCase()] = key;
    (city.alias || []).forEach(a => { CITY_INDEX[String(a).toLowerCase()] = key; });
    return city;
  }

  /* ---------- 校验：把模型的自由创作压回可用范围 ---------- */
  function validate(raw) {
    const warn = [];
    if (!raw || typeof raw !== "object") return { error: "模型没有返回结构化结果" };

    const name = String(raw.name || raw.city || "").trim();
    if (name.length < 2 || name.length > 14) return { error: "城市名不合法" };

    const coord = Array.isArray(raw.coord) ? raw.coord.map(Number) : null;
    const okCoord = coord && coord.length === 2 && Math.abs(coord[0]) <= 90 && Math.abs(coord[1]) <= 180;

    const seen = new Set();
    const pois = [];
    (Array.isArray(raw.pois) ? raw.pois : []).forEach(p => {
      const n = String(p.n || "").trim();
      const t = String(p.t || "").trim();
      const g = String(p.g || "").trim();
      const h = Number(p.h);
      const price = Number(p.p);
      const r = Number(p.r);
      if (n.length < 2 || n.length > 26) return;
      if (seen.has(n)) return;
      if (!TYPES.includes(t)) return;
      if (!g.includes("/")) return;
      if (!isFinite(h) || h < 0.2 || h > 10) return;
      if (!isFinite(price) || price < 0 || price > 3000) return;
      if (!isFinite(r) || r < 3 || r > 5) return;

      const tags = String(p.tags || "").split(/[,，、]/).map(s => s.trim()).filter(s => TAGS.includes(s)).slice(0, 4);
      const tip = String(p.tip || "").trim().slice(0, 60);
      seen.add(n);
      pois.push({ n, t, g, h: Math.round(h * 2) / 2, p: Math.round(price), r: Math.round(r * 10) / 10, tags, tip });
    });

    if (pois.length < 8) return { error: `有效点位太少（${pois.length} 个），无法排出行程` };
    const food = pois.filter(p => p.t === "food").length;
    if (food < 4) return { error: `餐饮点位太少（${food} 个）` };
    if (!pois.some(p => p.t !== "food")) return { error: "景点点位缺失" };
    if (pois.length < 12) warn.push("可用点位偏少，行程可能不够丰富");

    const best = Array.isArray(raw.best) ? raw.best.map(Number).filter(m => m >= 1 && m <= 12).slice(0, 5) : [];
    return {
      pack: {
        name,
        country: String(raw.country || "中国").trim().slice(0, 12),
        coord: okCoord ? coord : null,
        priceLevel: Number(raw.priceLevel) || 3,
        climate: String(raw.climate || "").slice(0, 80),
        best,
        tips: (Array.isArray(raw.tips) ? raw.tips : []).map(s => String(s).slice(0, 40)).slice(0, 5),
        notes: (Array.isArray(raw.notes) ? raw.notes : []).map(s => String(s).slice(0, 50)).slice(0, 6),
        summary: String(raw.summary || "").slice(0, 60),
        pois
      },
      warnings: warn
    };
  }

  /* ---------- 提示词 ---------- */
  function buildMessages(cityName, hint) {
    const system = [
      "你是资深旅行规划师与本地向导。你的回答只有内容、没有寒暄。",
      "你只输出一个 JSON 对象，不要 markdown 代码块、不要任何解释文字。",
      "硬性规则：",
      "1) 只写真实存在且长期稳定营业的地点；对不确定的小店，用通用描述（如「本地小馆·牛肉汤」），绝不编造具体店名、地址或电话。",
      "2) 不虚构精确价格与营业时间；价格给合理中位数，把不确定性写进 tip。",
      "3) 同一片区的点位必须地理上接近，便于一天内步行或短途串联。",
      "4) 宁可少写，也不要凑数。"
    ].join("\n");

    const user = `请为「${cityName}」生成一份旅行点位库。${hint ? "补充要求：" + hint : ""}

输出这个 JSON（不要任何多余文字）：
{
  "name":"城市名（中文，海外城市也用中文名）",
  "country":"国家",
  "coord":[纬度数字, 经度数字],
  "priceLevel":3,
  "climate":"一句话气候特征与雨季/旺季",
  "best":[最佳月份数字, 如 4,5,9,10],
  "summary":"一句话概括这座城市的旅行气质",
  "tips":["3-5 条本地经验，每条不超过 40 字"],
  "notes":["海外城市写签证/货币/语言/时差/紧急电话，国内城市可为空数组"],
  "pois":[
    {"n":"名称","t":"sight","g":"片区/具体位置","h":3,"p":90,"r":4.8,"tags":"历史,必去","tip":"一条实用提醒，不超过 40 字"}
  ]
}

字段规则：
- pois 数量 12-16 个，其中 t="food" 的**至少 6 个**，且必须覆盖早餐、正餐、小吃三类，不要只给正餐。
- t 只能是：sight 景点 / nature 自然 / museum 展馆 / walk 街区 / food 餐饮 / night 夜间。
- g 必须是「片区/具体位置」两段式。第一段用行政区、商圈或景区群的名字（如「老城区」「洛龙区」「第七区」「香榭丽舍」），**不要用单个景点名当第一段**；同一片区第一段必须完全一致（用于按天聚类）。
- h 是建议游览时长（小时），0.3-8 之间，餐饮 0.5-2。
- p 是门票或人均消费（人民币元；海外按汇率折算），免费填 0。
- r 是口碑评分，3.5-5 之间，别全给 5。
- tags 只能从这里选 1-4 个：${TAGS.join("、")}。
- priceLevel 是当地消费水平 1-5（1 很便宜，5 很贵），用于估算住宿。
- 海外城市 coord 与 country 必须给对，否则城际交通算不出来。`;

    return [
      { role: "system", content: system },
      { role: "user", content: user }
    ];
  }

  /* ---------- 模型调用（流式收集） ---------- */
  let chosenModel = null;

  async function pickModel() {
    if (chosenModel) return chosenModel;
    const list = await window.TripCloud.models();
    if (!list.length) return null;
    chosenModel = list[0];
    return chosenModel;
  }

  async function callModel(cityName, hint, onProgress) {
    const C = window.TripCloud;
    const model = await pickModel();
    if (!model) return { error: "当前应用没有可用的模型，请先在 WorkBuddy 控制台开放模型" };

    let buf = "";
    let truncated = false;
    try {
      for await (const chunk of C.chat({
        model,
        messages: buildMessages(cityName, hint),
        stream: true,
        temperature: 0.4
      })) {
        const d = chunk && chunk.choices && chunk.choices[0] && chunk.choices[0].delta
          ? chunk.choices[0].delta.content : "";
        if (d) {
          buf += d;
          if (onProgress && buf.length % 400 < 40) onProgress(buf.length);
        }
        const ch = chunk && chunk.choices && chunk.choices[0];
        if (ch && ch.finish_reason === "length") truncated = true;
      }
    } catch (e) {
      return { error: C.errText(e), raw: e };
    }
    if (truncated && !extractJSON(buf)) {
      return { error: "模型输出被截断（点位太多），已自动重试一次" };
    }
    return { text: buf, truncated };
  }

  function extractJSON(text) {
    if (!text) return null;
    let s = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
    const a = s.indexOf("{"), b = s.lastIndexOf("}");
    if (a < 0 || b <= a) return null;
    s = s.slice(a, b + 1);
    try { return JSON.parse(s); } catch (e) { return null; }
  }

  /* ---------- 缓存 ---------- */
  function fromLocal(key) {
    try {
      const raw = localStorage.getItem(LS_PREFIX + key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function toLocal(key, pack) {
    try { localStorage.setItem(LS_PREFIX + key, JSON.stringify(pack)); } catch (e) {}
  }

  async function fromCloud(key) {
    try {
      const r = await window.TripCloud.getCityPack(key);
      return r && r.data ? r.data : null;
    } catch (e) { return null; }
  }

  /* ---------- 主入口 ---------- */
  async function ensureCity(inputName, onProgress) {
    const name = String(inputName || "").trim();
    if (!name) return { error: "请输入目的地" };

    /* 1. 内置精修库 */
    if (isBuiltin(name)) {
      const c = window.TripPlanner.resolveCity(name);
      return { ok: true, cityName: c, source: "builtin" };
    }

    const key = normKey(name);

    /* 2. 内存 / 本地缓存 */
    if (memCache[key]) {
      register(memCache[key]);
      return { ok: true, cityName: memCache[key].name, source: "cache" };
    }
    const local = fromLocal(key);
    if (local) {
      memCache[key] = local;
      register(local);
      return { ok: true, cityName: local.name, source: "cache" };
    }

    /* 3. 云端缓存（别人生成过就直接用） */
    const cached = await fromCloud(key);
    if (cached && cached.payload) {
      memCache[key] = cached.payload;
      toLocal(key, cached.payload);
      register(cached.payload);
      return { ok: true, cityName: cached.payload.name, source: "cache" };
    }

    /* 4. 需要登录（模型调用限制在登录用户） */
    if (!window.TripCloud.current()) return { needLogin: true, cityName: name };

    /* 5. 调模型，最多重试一次 */
    if (onProgress) onProgress(0);
    for (let attempt = 0; attempt < 2; attempt++) {
      const hint = attempt === 0 ? "" : "上次输出不合法或被截断，这次请只输出 12 个点位、tip 控制在 20 字内，务必保证 JSON 完整闭合。";
      const r = await callModel(name, hint, onProgress);
      if (r.error) return { error: r.error };

      const parsed = extractJSON(r.text);
      const checked = parsed ? validate(parsed) : { error: "模型返回的不是合法 JSON" };
      if (checked.error) {
        if (attempt === 1) return { error: `生成失败：${checked.error}` };
        continue;
      }

      const pack = checked.pack;
      memCache[key] = pack;
      toLocal(key, pack);
      register(pack);
      /* 写云端缓存：失败不影响本次使用 */
      window.TripCloud.saveCityPack(key, pack).catch(() => {});
      return { ok: true, cityName: pack.name, source: "ai", warnings: checked.warnings };
    }
    return { error: "生成失败，请稍后重试" };
  }

  /* 强制重新生成（忽略缓存） */
  async function regenerate(inputName, onProgress) {
    const name = String(inputName || "").trim();
    const key = normKey(name);
    delete memCache[key];
    try { localStorage.removeItem(LS_PREFIX + key); } catch (e) {}
    const prev = CITY_DATA[name] && CITY_DATA[name].source === "ai" ? CITY_DATA[name] : null;
    if (prev) delete CITY_DATA[name];
    if (isBuiltin(name)) return { ok: true, cityName: window.TripPlanner.resolveCity(name), source: "builtin" };
    if (!window.TripCloud.current()) return { needLogin: true, cityName: name };

    for (let attempt = 0; attempt < 2; attempt++) {
      const hint = attempt === 0 ? "" : "上次输出不合法或被截断，这次请只输出 12 个点位、tip 控制在 20 字内，务必保证 JSON 完整闭合。";
      const r = await callModel(name, hint, onProgress);
      if (r.error) return { error: r.error };
      const parsed = extractJSON(r.text);
      const checked = parsed ? validate(parsed) : { error: "模型返回的不是合法 JSON" };
      if (checked.error) { if (attempt === 1) return { error: `生成失败：${checked.error}` }; continue; }
      memCache[key] = checked.pack;
      toLocal(key, checked.pack);
      register(checked.pack);
      window.TripCloud.saveCityPack(key, checked.pack).catch(() => {});
      return { ok: true, cityName: checked.pack.name, source: "ai" };
    }
    return { error: "生成失败，请稍后重试" };
  }

  window.TripAI = { ensureCity, regenerate, isBuiltin, normKey };
})();
