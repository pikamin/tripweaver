/* ==========================================================
   行迹 TripWeaver · 追问调整引擎
   思路：不直接改行程文本，而是把自然语言解析成「条件补丁」，
        再由规划引擎整体重排 —— 这样多轮追问不会让方案自相矛盾。
   ========================================================== */
(function () {
  "use strict";

  const CN = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

  function norm(t) {
    return String(t)
      .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 65248))
      .replace(/\s+/g, "")
      .trim();
  }

  function toNum(s) {
    if (!s) return null;
    if (/^\d+$/.test(s)) return Number(s);
    if (CN[s]) return CN[s];
    if (s.length === 2 && s[0] === "十") return 10 + (CN[s[1]] || 0);
    if (s.length === 2 && s[1] === "十") return (CN[s[0]] || 0) * 10;
    return null;
  }

  const PREF_WORDS = [
    [/(美食|吃|小吃|餐厅|火锅|探店)/, "美食"],
    [/(历史|人文|古迹|文化|博物)/, "历史"],
    [/(自然|风景|风光|海|湖|山|户外)/, "自然"],
    [/(拍照|出片|摄影|机位)/, "拍照"],
    [/(亲子|小孩|孩子|娃|宝宝)/, "亲子"],
    [/(展|美术馆|艺术|设计)/, "艺术展馆"],
    [/(夜生活|酒吧|夜店|夜市|夜景)/, "夜生活"],
    [/(购物|逛街|买|商场|免税)/, "购物"],
    [/(慢节奏|悠闲|发呆|躺|松弛)/, "慢节奏"],
    [/(徒步|爬山|健走|步道)/, "户外徒步"],
    [/(本地|地道|市井|苍蝇馆子)/, "本地"],
    [/(必去|经典|打卡|地标)/, "必去"]
  ];

  const AVOID_WORDS = [
    [/(不想爬山|不要爬山|别爬山|爬不动|少爬山|腿脚不好|膝盖)/, "户外徒步"],
    [/(太晒|怕晒|不想走太多|走不动)/, "户外徒步"]
  ];

  function pushUniq(arr, v) { if (v && !arr.includes(v)) arr.push(v); }

  function handle(text, plan, state) {
    const t = norm(text);
    const st = plan.state;
    const patch = {};

    /* 0. 解释类问题 */
    if (/(为什么|怎么排|依据|解释|咋排|逻辑)/.test(t)) {
      return { reply: explain(plan) };
    }

    /* 1. 换一批方案 */
    if (/(换一批|换个方案|再排一版|重新排|换种排法|有没有别的)/.test(t)) {
      return { patch: { seed: (Number(state.seed) || 0) + 1 }, reply: "已经换了一版排法：同样的条件，点位组合和顺序会不一样，你对比着挑。" };
    }

    /* 2. 目的地更换 */
    const mTo = t.match(/(?:改去|换成|改为|去|目的地是|想去)([\u4e00-\u9fa5]{2,6}?)(?:吧|了|，|,|$)/);
    if (mTo && /(改去|改为|目的地|想去)/.test(t)) {
      const city = window.TripPlanner.resolveCity(mTo[1]);
      if (city && city !== st.to) {
        patch.to = city;
        patch.ban = [];
        patch.must = [];
        return { patch, reply: `好，目的地改成 <b>${city}</b>，我按原来的天数和偏好重新排了一版。` };
      }
    }

    /* 3. 天数（"第2天"是日期指代，不是总天数，必须排除） */
    const isDayRef = /第(\d+|[一二两三四五六七八九十])天/.test(t);
    const mDay = t.match(/(?:改成|变成|玩|待|一共|总共|安排|要)(\d+|[一二两三四五六七八九十])(?:天|日)/)
      || (isDayRef ? null : t.match(/(\d+|[一二两三四五六七八九十])(?:天|日)/));
    if (/(加一天|多一天|多待一天|再加一天)/.test(t)) {
      patch.days = Math.min(10, st.days + 1);
    } else if (/(少一天|减一天|缩短一天|去掉一天)/.test(t)) {
      patch.days = Math.max(1, st.days - 1);
    } else if (mDay) {
      const n = toNum(mDay[1]);
      if (n && n >= 1 && n <= 10 && n !== st.days) patch.days = n;
    }

    /* 4. 人数 */
    const mPax = t.match(/(\d+|[一二两三四五六七八九十])(?:个?人|位)/);
    if (mPax) {
      const n = toNum(mPax[1]);
      if (n && n >= 1 && n <= 9 && n !== st.pax) patch.pax = n;
    }

    /* 5. 预算 */
    const mBudget = t.match(/(?:预算|控制在|总共|一共|不超过|只有|大概|花)\D{0,4}(\d{3,6})/) || t.match(/(\d{3,6})\s*(?:元|块|rmb)/i);
    if (mBudget) {
      patch.budget = Number(mBudget[1]);
    } else if (/(太贵|超支|有点贵|省钱|便宜点|降预算|少花)/.test(t)) {
      patch.budget = Math.max(600, Math.round((st.budget || plan.budget.total) * 0.82 / 100) * 100);
    } else if (/(预算不用管|不差钱|住好点|贵点没关系)/.test(t)) {
      patch.budget = Math.round(plan.budget.total * 1.6 / 100) * 100;
    }

    /* 6. 节奏 */
    if (/(太赶|赶了|轻松|慢一点|放慢|别太累|悠闲|休息|松弛|不要那么满)/.test(t)) patch.pace = "轻松";
    if (/(紧凑|多去|多看|别浪费|充实|抓紧|多安排)/.test(t)) patch.pace = "紧凑";
    if (/(正常节奏|标准节奏|适中)/.test(t)) patch.pace = "标准";

    /* 7. 偏好增删 */
    const prefs = [...(state.prefs || [])];
    const avoid = [...(state.avoid || [])];
    const addedPrefs = [], addedAvoids = [];
    let prefTouched = false;

    if (/(不要|不想|别|去掉|删掉|讨厌)/.test(t)) {
      AVOID_WORDS.forEach(([re, tag]) => {
        if (re.test(t)) {
          if (!avoid.includes(tag)) addedAvoids.push(tag);
          pushUniq(avoid, tag); patch.pace = patch.pace || "轻松"; prefTouched = true;
        }
      });
      /* 明确说"不想去 X"，按名字屏蔽 */
      const mDel = t.match(/(?:不想去|不要|别去|去掉|删掉|换掉)([\u4e00-\u9fa5A-Za-z0-9·]{2,12})/);
      if (mDel) {
        const hit = plan.city.pois.find(p => p.n.includes(mDel[1]) || mDel[1].includes(p.n.slice(0, 4)));
        if (hit) {
          patch.ban = [...(state.ban || []), hit.n];
          prefTouched = true;
        }
      }
    } else {
      PREF_WORDS.forEach(([re, k]) => {
        if (re.test(t) && /(多|想|喜欢|要|加|偏好|重点|安排)/.test(t)) {
          if (!prefs.includes(k)) addedPrefs.push(k);
          pushUniq(prefs, k); prefTouched = true;
        }
      });
    }
    if (prefTouched) { patch.prefs = prefs; patch.avoid = avoid; }

    /* 8. 指定换景点 */
    const mSwap = t.match(/把(.{2,12}?)(?:换成|改成|换为|替换成)(.{2,12})/);
    if (mSwap) {
      const oldName = mSwap[1], newName = mSwap[2];
      const oldHit = plan.city.pois.find(p => p.n.includes(oldName));
      const newHit = plan.city.pois.find(p => p.n.includes(newName));
      if (newHit) {
        patch.ban = [...(state.ban || []), ...(oldHit ? [oldHit.n] : [oldName])];
        patch.must = [...(state.must || []), newHit.n];
        return {
          patch,
          reply: `已把 <b>${oldHit ? oldHit.n : oldName}</b> 换成 <b>${newHit.n}</b>，其余点位按片区重新串联了一遍。`
        };
      }
      return { reply: `「${newName}」不在 ${st.to} 的点位库里，我没法凭空安排一个不存在的地方。你可以换个说法，或者让我"换一批"看看备选。` };
    }

    /* 9. 某天单独调整 */
    const mD = t.match(/第(\d+|[一二三四五六七八九十])天/);
    if (mD) {
      const dayNo = toNum(mD[1]);
      const day = plan.days.find(d => d.idx === dayNo);
      if (day && /(不想|不要|别|去掉|累|爬)/.test(t) && Object.keys(patch).length) {
        const why = addedAvoids.length ? `避开了「${addedAvoids.join("、")}」这类点位` : "调整了当天的点位组合";
        return { patch, reply: `第 ${dayNo} 天已${why}，同一天的点位仍然压在同一片区域，不会来回折返。` };
      }
      if (day && /(换|改|调整|不要|不想|太满|太空|放松)/.test(t)) {
        if (/(太空|太少|加|多)/.test(t)) return { patch: { pace: "紧凑" }, reply: `第 ${dayNo} 天有点空的话，我整体把节奏调紧了一档，那天会多塞一个顺路的点位。` };
        if (/(太满|太赶|少|减|放松)/.test(t)) return { patch: { pace: "轻松" }, reply: `第 ${dayNo} 天已放松，去掉最远的一个点，把时间留给就近的地方。` };
        return {
          patch: { seed: (Number(state.seed) || 0) + 1 },
          reply: `第 ${dayNo} 天换了一版组合（当天主题：${day.title}），点位顺序和餐厅都重新挑了。`
        };
      }
      if (day && /(吃什么|吃啥|餐厅|吃饭)/.test(t)) {
        const foods = day.items.filter(x => x.kind === "food").map(x => `${x.slot} ${x.name}（人均 ${window.TripPlanner.money(x.price || 0)}）`);
        return { reply: `第 ${dayNo} 天的餐饮是这样安排的：<br>${foods.join("<br>") || "这一天还没排餐，说一声我给你补上。"}` };
      }
    }

    /* 10. 出发日期 */
    const mDate = t.match(/(\d{1,2})月(\d{1,2})[日号]/);
    if (mDate) {
      const m = Number(mDate[1]), d = Number(mDate[2]);
      const now = new Date();
      let year = now.getFullYear();
      if (m < now.getMonth() + 1) year += 1;
      const iso = `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      patch.startDate = iso;
      return { patch, reply: `出发日期改到 <b>${m} 月 ${d} 日</b>，提醒也跟着换成了对应季节的注意事项。` };
    }
    if (/(明天|后天|下周末|下周六)/.test(t)) {
      const d = new Date();
      if (/明天/.test(t)) d.setDate(d.getDate() + 1);
      else if (/后天/.test(t)) d.setDate(d.getDate() + 2);
      else d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7 || 7) + 7);
      patch.startDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      return { patch, reply: `出发日期已改到 ${d.getMonth() + 1} 月 ${d.getDate()} 日。` };
    }

    /* 11. 交通 / 步行强度 */
    if (/(少走路|别走太多|不想走|打车|腿脚)/.test(t)) {
      const a = [...(state.avoid || [])]; pushUniq(a, "户外徒步");
      return { patch: { avoid: a, pace: "轻松" }, reply: "已经避开需要长时间步行的点位，同一天的点位也更集中在同一片区，减少来回折腾。" };
    }

    if (Object.keys(patch).length === 0) return { reply: null };

    /* 组装回复 */
    const parts = [];
    if (patch.days) parts.push(`天数调到 <b>${patch.days} 天</b>`);
    if (patch.pax) parts.push(`人数改成 <b>${patch.pax} 人</b>`);
    if (patch.budget) parts.push(`预算按 <b>¥${patch.budget.toLocaleString("zh-CN")}</b> 重新配比`);
    if (patch.pace) parts.push(`节奏换成 <b>${patch.pace}</b>`);
    if (addedPrefs.length) parts.push(`偏好加入 <b>${addedPrefs.join("、")}</b>`);
    if (addedAvoids.length) parts.push(`避开了 <b>${addedAvoids.join("、")}</b>`);
    if (patch.ban) parts.push(`移除了 <b>${patch.ban.slice(-1)[0]}</b>`);

    if (!parts.length) return { reply: null };
    return {
      patch,
      reply: `收到，${parts.join("，")}。已经整体重排了一版，改动的天会标上「已调整」。`
    };
  }

  function explain(plan) {
    const d = plan.days[0];
    const lines = [];
    lines.push(`这份 ${plan.state.days} 天方案是这么排出来的：`);
    lines.push(`<b>1. 打分为主</b>：先按你的偏好（${plan.state.prefs.join("、") || "无"}）给所有点位打分，评分、偏好匹配、避开的项一起算。`);
    lines.push(`<b>2. 地理聚类</b>：按片区把点位分到每一天，同一天尽量在同一片区域，减少通勤。`);
    lines.push(`<b>3. 时间轴排程</b>：从早上 8:30-9:00 起步往后推，按时间自动插入步行/地铁、午餐晚餐和留白，而不是硬凑点位。`);
    if (d) {
      lines.push(`<b>4. 首末两天压缩</b>：第一天要扣掉城际交通，所以只排了 ${d.items.filter(x => x.kind === "sight").length} 个轻量点位。`);
    }
    lines.push(`预算则是反算出来的：门票 ${window.TripPlanner.money(plan.budget.rows[2].v)}、餐饮 ${window.TripPlanner.money(plan.budget.rows[3].v)}、住宿 ${window.TripPlanner.money(plan.budget.rows[1].v)}，再加 8% 机动。`);
    return lines.join("<br>");
  }

  /* ==========================================================
     AI 意图理解（本地规则没命中时才调用云端模型）
     - 模型只负责把自然语言翻译成「条件补丁」JSON
     - 补丁过白名单校验后再合并成状态补丁，仍交给规划引擎重排
     - 做不到的事（如多城市行程）明确说明，不假装执行
     ========================================================== */
  const AVOID_KEYS = ["户外徒步", "夜生活", "购物", "历史", "艺术展馆", "拍照", "自然", "亲子", "慢节奏", "本地", "必去"];
  const PREF_ALIAS = {
    "人文": "历史", "历史人文": "历史", "自然风光": "自然", "美食优先": "美食", "经典必去": "必去",
    "出片": "拍照", "出片拍照": "拍照", "带娃": "亲子", "带娃亲子": "亲子", "展馆": "艺术展馆",
    "博物馆": "艺术展馆", "艺术": "艺术展馆", "逛街": "购物", "购物逛街": "购物",
    "本地人玩法": "本地", "徒步": "户外徒步", "爬山": "户外徒步"
  };
  const AVOID_ALIAS = {
    "爬山": "户外徒步", "徒步": "户外徒步", "户外": "户外徒步", "酒吧": "夜生活", "逛街": "购物",
    "人文": "历史", "博物馆": "艺术展馆", "展馆": "艺术展馆", "摄影": "拍照", "风景": "自然", "带娃": "亲子"
  };

  let aiModel = null;

  async function pickAiModel() {
    if (aiModel) return aiModel;
    try {
      const list = await window.TripCloud.models();
      if (list && list.length) aiModel = list[0];
    } catch (e) {}
    return aiModel || null;
  }

  function prefLabel(k) {
    const list = (window.TripPlanner && window.TripPlanner.PREFS) || [];
    const hit = list.find(p => p.k === k);
    return hit ? hit.label : k;
  }

  function toList(v) {
    if (Array.isArray(v)) return v.map(x => String(x == null ? "" : x).trim()).filter(Boolean);
    if (typeof v === "string" && v.trim()) return [v.trim()];
    return [];
  }

  function normChoice(v, allowed, aliases) {
    const s = String(v == null ? "" : v).trim();
    if (!s) return null;
    if (allowed.includes(s)) return s;
    const a = aliases && aliases[s];
    return a && allowed.includes(a) ? a : null;
  }

  function normIsoDate(s) {
    const m = String(s || "").match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (!m) return null;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (y < 2024 || y > 2100) return null;
    const dt = new Date(y, mo - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
    return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }

  function matchPoi(name, city) {
    const n = String(name == null ? "" : name).trim();
    if (!n) return null;
    const pois = (city && city.pois) || [];
    const exact = pois.find(p => p.n === n);
    if (exact) return exact.n;
    const part = pois.find(p => p.n.includes(n) || n.includes(p.n));
    return part ? part.n : null;
  }

  /* 把模型给的「操作补丁」校验、合并成最终的状态补丁 */
  function normalizeAiPatch(raw, plan, state) {
    const patch = {};
    const parts = [];
    if (!raw || typeof raw !== "object") return { patch: null, parts };
    const city = plan && plan.city;
    const prefKeys = ((window.TripPlanner && window.TripPlanner.PREFS) || []).map(p => p.k);

    /* 目的地 / 出发地 */
    if (typeof raw.to === "string" && raw.to.trim()) {
      const to = raw.to.trim().replace(/[（(].*$/, "").trim().slice(0, 20);
      if (to && to !== (state.to || "")) { patch.to = to; parts.push(`目的地改成 ${to}`); }
    }
    if ("from" in raw) {
      const from = raw.from == null ? "" : String(raw.from).trim().replace(/[（(].*$/, "").trim().slice(0, 20);
      if (from !== (state.from || "")) { patch.from = from; parts.push(from ? `出发地改成 ${from}` : "去掉了出发地"); }
    }

    /* 天数 / 人数 / 预算 / 节奏 */
    if (raw.days != null) {
      const n = Number(raw.days);
      if (Number.isFinite(n) && n % 1 === 0 && n >= 1 && n <= 10 && n !== state.days) {
        patch.days = n; parts.push(`天数调到 ${n} 天`);
      }
    }
    if (raw.pax != null) {
      const n = Number(raw.pax);
      if (Number.isFinite(n) && n % 1 === 0 && n >= 1 && n <= 9 && n !== state.pax) {
        patch.pax = n; parts.push(`人数改成 ${n} 人`);
      }
    }
    if ("budget" in raw) {
      if (raw.budget === null) {
        if (state.budget !== "" && state.budget != null) { patch.budget = ""; parts.push("取消了预算上限"); }
      } else {
        const n = Number(raw.budget);
        if (Number.isFinite(n) && n >= 100 && n <= 1000000) {
          const val = Math.round(n);
          if (String(state.budget) !== String(val)) { patch.budget = val; parts.push(`预算按 ¥${val.toLocaleString("zh-CN")} 重新配比`); }
        }
      }
    }
    if (typeof raw.pace === "string" && ["轻松", "标准", "紧凑"].includes(raw.pace) && raw.pace !== state.pace) {
      patch.pace = raw.pace; parts.push(`节奏换成 ${raw.pace}`);
    }

    /* 偏好增删 */
    const curPrefs = Array.isArray(state.prefs) ? state.prefs : [];
    let prefs = [...curPrefs];
    const addPrefs = [...new Set(toList(raw.addPrefs).map(k => normChoice(k, prefKeys, PREF_ALIAS)).filter(Boolean))];
    const rmPrefs = [...new Set(toList(raw.removePrefs).map(k => normChoice(k, prefKeys, PREF_ALIAS)).filter(Boolean))];
    addPrefs.forEach(k => { if (!prefs.includes(k)) prefs.push(k); });
    rmPrefs.forEach(k => { prefs = prefs.filter(x => x !== k); });
    if (prefs.join(",") !== curPrefs.join(",")) {
      patch.prefs = prefs;
      const added = addPrefs.filter(k => !curPrefs.includes(k));
      const removed = rmPrefs.filter(k => curPrefs.includes(k));
      if (added.length) parts.push(`偏好加入 ${added.map(prefLabel).join("、")}`);
      if (removed.length) parts.push(`去掉了偏好 ${removed.map(prefLabel).join("、")}`);
    }

    /* 避开类别增删 */
    const curAvoid = Array.isArray(state.avoid) ? state.avoid : [];
    let avoid = [...curAvoid];
    const addAvoid = [...new Set(toList(raw.addAvoid).map(k => normChoice(k, AVOID_KEYS, AVOID_ALIAS)).filter(Boolean))];
    const rmAvoid = [...new Set(toList(raw.removeAvoid).map(k => normChoice(k, AVOID_KEYS, AVOID_ALIAS)).filter(Boolean))];
    addAvoid.forEach(k => { if (!avoid.includes(k)) avoid.push(k); });
    rmAvoid.forEach(k => { avoid = avoid.filter(x => x !== k); });
    if (avoid.join(",") !== curAvoid.join(",")) {
      patch.avoid = avoid;
      const added = addAvoid.filter(k => !curAvoid.includes(k));
      const removed = rmAvoid.filter(k => curAvoid.includes(k));
      if (added.length) parts.push(`避开了 ${added.join("、")}`);
      if (removed.length) parts.push(`不再避开 ${removed.join("、")}`);
    }

    /* 具体点位：屏蔽 / 恢复 / 必去 / 取消必去 */
    const curBan = Array.isArray(state.ban) ? state.ban : [];
    const curMust = Array.isArray(state.must) ? state.must : [];
    let ban = [...curBan];
    let must = [...curMust];
    const banAdded = [], banRemoved = [], mustAdded = [], mustRemoved = [];
    toList(raw.ban).forEach(nm => {
      const hit = matchPoi(nm, city);
      if (!hit) return;
      if (!ban.includes(hit)) { ban.push(hit); banAdded.push(hit); }
      must = must.filter(x => x !== hit);
    });
    toList(raw.unban).forEach(nm => {
      const hit = matchPoi(nm, city);
      if (!hit) return;
      if (ban.includes(hit)) { ban = ban.filter(x => x !== hit); banRemoved.push(hit); }
    });
    toList(raw.must).forEach(nm => {
      const hit = matchPoi(nm, city);
      if (!hit) return;
      ban = ban.filter(x => x !== hit);
      if (!must.includes(hit)) { must.push(hit); mustAdded.push(hit); }
    });
    toList(raw.unmust).forEach(nm => {
      const hit = matchPoi(nm, city);
      if (!hit) return;
      if (must.includes(hit)) { must = must.filter(x => x !== hit); mustRemoved.push(hit); }
    });
    if (ban.join("|") !== curBan.join("|")) {
      patch.ban = ban;
      if (banAdded.length) parts.push(`移除了 ${banAdded.join("、")}`);
      if (banRemoved.length) parts.push(`恢复了 ${banRemoved.join("、")}`);
    }
    if (must.join("|") !== curMust.join("|")) {
      patch.must = must;
      if (mustAdded.length) parts.push(`必去加入 ${mustAdded.join("、")}`);
      if (mustRemoved.length) parts.push(`取消了必去 ${mustRemoved.join("、")}`);
    }

    /* 出发日期 */
    if (typeof raw.startDate === "string") {
      const iso = normIsoDate(raw.startDate);
      if (iso && iso !== state.startDate) { patch.startDate = iso; parts.push(`出发日期改到 ${iso}`); }
    }

    /* 换一批排法 */
    if (raw.reroll === true) {
      patch.seed = (Number(state.seed) || 0) + 1;
      parts.push("条件不变，换了一批排法");
    }

    return { patch: Object.keys(patch).length ? patch : null, parts };
  }

  function buildAiMessages(text, plan, state) {
    const prefs = (window.TripPlanner && window.TripPlanner.PREFS) || [];
    const prefKeys = prefs.map(p => p.k);
    const cityPois = ((plan.city && plan.city.pois) || []).map(p => p.n);
    const builtin = Object.keys(window.CITY_DATA || {});
    const trip = (plan.days || []).map(d => ({
      day: d.idx,
      theme: d.title,
      sights: (d.items || []).filter(x => ["sight", "nature", "museum", "walk", "night"].includes(x.kind)).map(x => x.name),
      foods: (d.items || []).filter(x => x.kind === "food").map(x => x.name)
    }));
    const ctx = {
      当前目的地: plan.cityName,
      当前条件: {
        to: state.to,
        from: state.from || "",
        startDate: state.startDate || "",
        days: state.days,
        pax: state.pax,
        budget: state.budget === "" || state.budget == null ? null : Number(state.budget),
        pace: state.pace,
        prefs: state.prefs || [],
        avoid: state.avoid || [],
        must: state.must || [],
        ban: state.ban || []
      },
      当前行程: trip,
      当前城市点位名: cityPois,
      内置城市: builtin,
      可选偏好: prefs.map(p => `${p.k}（${p.label}）`)
    };

    const system = [
      "你是「行迹 TripWeaver」旅行规划应用的指令解析器。用户已经有一份生成好的行程，现在用一句自然语言提出调整。",
      "你的任务：把用户的话解析成结构化的“条件补丁”，交给应用里的确定性规划引擎重排行程。你只负责理解意图，不负责重新排程。",
      "你只输出一个 JSON 对象，不要 markdown 代码块，不要任何额外文字。",
      "",
      "patch 可用字段（只写用户明确提到的字段，没提到的一律不写）：",
      "- to：更换目的地城市名（字符串；可以是「内置城市」里的城市，也可以是任意其它城市）",
      "- from：更换出发地（字符串；null 表示去掉出发地）",
      "- days：总天数，整数 1-10",
      "- pax：出行人数，整数 1-9",
      "- budget：总预算（人民币元，数字 100-1000000；null 表示不设预算上限）",
      "- pace：行程节奏，只能是 \"轻松\" / \"标准\" / \"紧凑\"",
      `- addPrefs / removePrefs：增加或移除偏好，取值只能来自：${prefKeys.join("、")}`,
      `- addAvoid / removeAvoid：增加或移除想尽量避开的类别，取值只能来自：${AVOID_KEYS.join("、")}`,
      "- ban / unban：屏蔽或恢复具体点位，取值必须是「当前城市点位名」里的原名",
      "- must / unmust：设为必去或取消必去具体点位，取值必须是「当前城市点位名」里的原名",
      "- startDate：出发日期，格式 YYYY-MM-DD",
      "- reroll：true 表示条件不变、换一批排法（用户说“换一批 / 再排一版”时）",
      "",
      "硬性规则：",
      "1. 只改用户明确提出的内容，不要顺手改动其它条件，也不要凭空编造没提到的偏好或点位。",
      "2. 一句话里有多项调整时，把能确定的都写进同一个 patch。",
      "3. 当前应用做不到的事必须诚实拒绝：patch 设为 null，understood 设为 false，reply 用 1-2 句中文说明为什么做不到，并告诉用户当前可以怎么调。典型的不支持项：",
      "   - 在一份行程里同时排多个城市 / 跨城分段 / “行程中加入另一个城市”（目前一份行程只能有一个目的地，想换城市可以请用户说“改去 XX”）",
      "   - 订机票、订酒店、买票、查实时价格 / 余票 / 天气 / 路况",
      "   - 临时加入一个不在「当前城市点位名」里的景点并排进路线（可以建议用户改目的地或换个说法）",
      "4. 如果用户只是在提问或闲聊（比如问为什么这样排、这个预算够不够、某天累不累），patch 设为 null、understood 设为 true，reply 直接给出简短有用的回答，可以引用给定的条件和行程内容。",
      "5. reply 是给用户看的简短中文回复：纯文本、不超过 80 字、不要 HTML、不要 markdown、不要颜文字。已经调整成功时用一句话概括改了什么即可。",
      "6. 输出结构固定为：{\"understood\": true 或 false, \"reply\": \"……\", \"patch\": null 或 {…}}"
    ].join("\n");

    const user = [
      "我的行程与当前条件（JSON）：",
      JSON.stringify(ctx),
      "",
      "用户这句话：" + String(text || "").slice(0, 200)
    ].join("\n");

    return [
      { role: "system", content: system },
      { role: "user", content: user }
    ];
  }

  function extractJSON(text) {
    if (!text) return null;
    const s = String(text).trim().replace(/^```(?:json)?/i, "").replace(/```\s*$/i, "").trim();
    const a = s.indexOf("{"), b = s.lastIndexOf("}");
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
  }

  /* 交给云端模型理解一句话；本地规则已命中时不会走到这里 */
  async function understand(text, plan, state) {
    const C = window.TripCloud;
    if (!C || !C.available || !C.available()) return { reply: null, unavailable: true };
    if (!C.current()) return { reply: null, needLogin: true };
    const model = await pickAiModel();
    if (!model) return { reply: null, error: "当前应用没有可用的模型" };

    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { if (ctrl) ctrl.abort(); } catch (e) {} }, 20000);
    let buf = "";
    try {
      const params = { model, messages: buildAiMessages(text, plan, state), stream: true, temperature: 0.2 };
      if (ctrl) params.signal = ctrl.signal;
      for await (const chunk of C.chat(params)) {
        const ch = chunk && chunk.choices && chunk.choices[0];
        const d = ch && ch.delta && ch.delta.content;
        if (d) buf += d;
      }
    } catch (e) {
      const msg = timedOut ? "理解超时，请稍后再试" : (C.errText ? C.errText(e) : "理解失败，请稍后再试");
      return { reply: null, error: msg };
    } finally {
      clearTimeout(timer);
    }

    const parsed = extractJSON(buf);
    if (!parsed || typeof parsed !== "object") return { reply: null };
    const reply = String(parsed.reply || "").trim().slice(0, 300);
    const allowPatch = parsed.understood !== false;
    const norm = allowPatch && parsed.patch && typeof parsed.patch === "object"
      ? normalizeAiPatch(parsed.patch, plan, state)
      : { patch: null, parts: [] };

    if (norm.patch) {
      const fallbackReply = `好的，${norm.parts.join("，")}。已经整体重排了一版。`;
      return { patch: norm.patch, reply: reply || fallbackReply, plain: true, via: "ai" };
    }
    if (reply) return { reply, plain: true, via: "ai" };
    return { reply: null };
  }

  window.TripChat = { handle, understand, _normalizeAiPatch: normalizeAiPatch, _buildAiMessages: buildAiMessages };
})();
