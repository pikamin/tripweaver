/* ==========================================================
   行迹 TripWeaver · 界面层
   ========================================================== */
(function () {
  "use strict";

  const TP = window.TripPlanner;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const state = {
    to: "", from: "", startDate: "", days: 3, pax: 2,
    budget: "", pace: "标准", prefs: ["必去"], avoid: [], must: []
  };
  let plan = null;
  let prevSignatures = null;
  let tab = "itinerary";
  let currentTripId = null;      // 当前方案对应的云端记录
  let lastCity = null;           // 上一次排的是哪座城，用于判断"已调整"只在同城有意义
  let sharedInfo = null;         // 正在查看分享行程时记录来源
  let pendingAfterLogin = null;  // 登录成功后要继续执行的动作

  /* ---------- 图标 ---------- */
  const ICON = {
    book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 5.5A2.5 2.5 0 016.5 3H19v18H6.5A2.5 2.5 0 014 18.5z"/><path d="M8 7h7M8 11h7"/></svg>',
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19"/></svg>',
    train: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="5" y="3" width="14" height="13" rx="3"/><path d="M5 11h14M8 20l2-3M16 20l-2-3"/><circle cx="9" cy="8" r=".9" fill="currentColor"/></svg>',
    wallet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="6" width="18" height="13" rx="3"/><path d="M3 10h18M16 14h2"/></svg>',
    shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 3l7 3v6c0 4.5-3 7.7-7 9-4-1.3-7-4.5-7-9V6z"/><path d="M9 12l2 2 4-4"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
    pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 21s7-5.5 7-11a7 7 0 10-14 0c0 5.5 7 11 7 11z"/><circle cx="12" cy="10" r="2.4"/></svg>',
    spark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/></svg>'
  };

  const NOTE_ICON = ["book", "sun", "train", "pin", "wallet", "shield", "info"];

  /* ---------- 工具 ---------- */
  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 2200);
  }

  function openModal(title, html) {
    $("#modalTitle").textContent = title;
    $("#modalBody").innerHTML = html;
    $("#mask").classList.add("show");
  }
  function closeModal() { $("#mask").classList.remove("show"); }

  function nextSaturday() {
    const d = new Date();
    d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7 || 7));
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  /* ---------- 初始化 ---------- */
  function init() {
    const cities = Object.keys(CITY_DATA);
    $("#cityList").innerHTML = cities.map(c => `<option value="${c}">`).join("");

    $("#chipPrefs").innerHTML = PREFS.map(p =>
      `<button type="button" class="chip${state.prefs.includes(p.k) ? " on" : ""}" data-pref="${p.k}">${p.label}</button>`
    ).join("");

    $("#fDate").value = nextSaturday();
    $("#fDate").min = new Date().toISOString().slice(0, 10);

    renderPresets();
    bind();
    restore();
    updateLabels();
    initCloud();
  }

  function bind() {
    $("#chipPrefs").addEventListener("click", e => {
      const b = e.target.closest("[data-pref]");
      if (!b) return;
      const k = b.dataset.pref;
      const i = state.prefs.indexOf(k);
      if (i >= 0) state.prefs.splice(i, 1); else state.prefs.push(k);
      b.classList.toggle("on");
    });

    $("#segPace").addEventListener("click", e => {
      const b = e.target.closest("[data-pace]");
      if (!b) return;
      state.pace = b.dataset.pace;
      $$("#segPace button").forEach(x => x.classList.toggle("on", x === b));
    });

    $$("[data-step]").forEach(b => b.addEventListener("click", () => {
      const key = b.dataset.step, d = Number(b.dataset.d);
      if (key === "days") state.days = Math.min(10, Math.max(1, state.days + d));
      if (key === "pax") state.pax = Math.min(9, Math.max(1, state.pax + d));
      updateLabels();
    }));

    $("#btnGenerate").addEventListener("click", () => generate(true));

    ["fTo", "fFrom", "fDate", "fBudget"].forEach(id => {
      $("#" + id).addEventListener("keydown", e => { if (e.key === "Enter") generate(true); });
    });

    $("#btnLogin").addEventListener("click", () => openLogin());
    $("#btnLogout").addEventListener("click", async () => {
      await window.TripCloud.signOut();
      toast("已退出登录");
    });
    $("#btnTrips").addEventListener("click", openTrips);

    $("#btnPrompt").addEventListener("click", showPromptModal);
    $("#btnAbout").addEventListener("click", showAboutModal);
    $("#modalClose").addEventListener("click", closeModal);
    $("#mask").addEventListener("click", e => { if (e.target.id === "mask") closeModal(); });

    $("#chatSend").addEventListener("click", sendChat);
    $("#chatInput").addEventListener("keydown", e => { if (e.key === "Enter") sendChat(); });
    $("#drawerClose").addEventListener("click", () => $("#drawer").classList.remove("show"));

    $("#quickChips").addEventListener("click", e => {
      const b = e.target.closest("button[data-say]");
      if (!b) return;
      $("#chatInput").value = b.dataset.say;
      sendChat({ fromChip: true });
    });

    $("#foldBtn").addEventListener("click", () => {
      const col = $("#formCol");
      col.classList.toggle("folded");
      $("#foldBtn").textContent = col.classList.contains("folded") ? "展开" : "收起";
    });

    $("#presets").addEventListener("click", e => {
      const b = e.target.closest("[data-preset]");
      if (!b) return;
      const p = JSON.parse(b.dataset.preset);
      Object.assign(state, p);
      syncForm();
      generate(true);
    });

    window.addEventListener("resize", () => {
      $("#foldBtn").style.display = window.innerWidth <= 900 ? "" : "none";
    });
    $("#foldBtn").style.display = window.innerWidth <= 900 ? "" : "none";
  }

  function updateLabels() {
    $("#vDays").textContent = state.days + " 天";
    $("#vPax").textContent = state.pax + " 人";
  }

  function syncForm() {
    $("#fTo").value = state.to || "";
    $("#fFrom").value = state.from || "";
    $("#fDate").value = state.startDate;
    $("#fBudget").value = state.budget || "";
    updateLabels();
    $$("#segPace button").forEach(b => b.classList.toggle("on", b.dataset.pace === state.pace));
    $$("#chipPrefs [data-pref]").forEach(b => b.classList.toggle("on", state.prefs.includes(b.dataset.pref)));
  }

  function renderPresets() {
    const list = [
      { t: "成都 4 日 · 美食", s: "上海出发 · 火锅与熊猫", p: { to: "成都", from: "上海", days: 4, prefs: ["美食", "本地", "慢节奏"], pace: "标准", budget: "" } },
      { t: "西安 3 日 · 人文", s: "双人 · 兵马俑与城墙", p: { to: "西安", from: "北京", days: 3, prefs: ["历史", "必去"], pace: "标准", budget: "" } },
      { t: "三亚 5 日 · 亲子", s: "带娃看海 · 节奏轻松", p: { to: "三亚", from: "北京", days: 5, prefs: ["亲子", "自然"], pace: "轻松", budget: "" } },
      { t: "杭州 2 日 · 出片", s: "周末快闪 · 西湖环线", p: { to: "杭州", from: "广州", days: 2, prefs: ["拍照", "自然"], pace: "紧凑", budget: "" } }
    ];
    $("#presets").innerHTML = list.map(x =>
      `<button class="preset" data-preset='${JSON.stringify({ ...x.p, startDate: nextSaturday() }).replace(/'/g, "&#39;")}'>
        <div class="p-title">${x.t}</div><div class="p-sub">${x.s}</div>
      </button>`
    ).join("");
  }

  /* ---------- 生成 ---------- */
  function collect() {
    state.to = $("#fTo").value.trim();
    state.from = $("#fFrom").value.trim();
    state.startDate = $("#fDate").value || nextSaturday();
    state.budget = $("#fBudget").value;
  }

  /* ---------- 加载态 ---------- */
  function busy(on, title, sub) {
    let el = $("#busyBox");
    if (!on) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement("div");
      el.id = "busyBox";
      el.className = "busy";
      $("#emptyState").classList.add("hide");
      $("#planRoot").classList.remove("hide");
      $("#planRoot").innerHTML = "";
      $("#planRoot").appendChild(el);
    }
    el.innerHTML = `
      <div class="busy-card">
        <div class="busy-dot"><i></i><i></i><i></i></div>
        <div class="busy-title">${esc(title || "正在生成…")}</div>
        <div class="busy-sub" id="busySub">${esc(sub || "")}</div>
        <div class="skel" style="margin-top:18px"></div>
        <div class="skel" style="margin-top:10px;height:90px"></div>
      </div>`;
  }
  function busySub(t) {
    const el = $("#busySub");
    if (el) el.textContent = t;
  }

  async function generate(scroll) {
    collect();
    const err = $("#formErr");
    err.classList.remove("show");

    if (!state.to) {
      err.textContent = "请先填写目的地";
      err.classList.add("show");
      return;
    }

    let source = null;
    const known = TP.resolveCity(state.to);
    if (known) {
      source = CITY_DATA[known].source === "ai" ? "cache" : "builtin";
    } else {
      /* 内置库没有 → 走 AI 生成城市攻略 */
      if (!window.TripAI) {
        err.textContent = "城市攻略生成模块未加载，请刷新页面";
        err.classList.add("show");
        return;
      }
      if (window.TripCloud && !window.TripCloud.available()) {
        err.innerHTML = `任意城市（含海外）由云端模型生成，需要在正式站点使用：` +
          `<a href="${esc(window.TripCloud.siteUrl())}" target="_blank" rel="noopener" style="color:var(--teal);text-decoration:underline">打开正式站点</a>。` +
          `当前页面只能规划 20 座内置城市。`;
        err.classList.add("show");
        return;
      }
      busy(true, `正在为「${state.to}」生成城市攻略`,
        "模型正在梳理值得去的地方，再做结构校验，通常 10-30 秒");
      const r = await window.TripAI.ensureCity(state.to, n => busySub(`已接收 ${n} 字，正在解析…`));
      busy(false);

      if (r.needLogin) {
        $("#emptyState").classList.remove("hide");
        $("#planRoot").classList.add("hide");
        pendingAfterLogin = () => generate(scroll);
        openLogin("内置的 20 座城市不需要登录；生成其它城市（含海外）需要登录，以免额度被匿名消耗。");
        return;
      }
      if (r.error) {
        $("#emptyState").classList.remove("hide");
        $("#planRoot").classList.add("hide");
        err.textContent = r.error;
        err.classList.add("show");
        return;
      }
      source = r.source;
    }

    const p = TP.buildPlan(state);
    if (p.error) {
      err.textContent = p.error;
      err.classList.add("show");
      return;
    }
    p.source = source;
    p.cityIsAI = !!(CITY_DATA[p.cityName] && CITY_DATA[p.cityName].source === "ai");

    /* 记录变化，用于高亮：换城市时不算"调整"，那是另一份方案 */
    const sameCity = lastCity === p.cityName;
    const sig = p.days.map(d => d.items.filter(x => x.kind !== "transport").map(x => x.name).join("|"));
    plan = p;
    plan.changed = sig.map((s, i) => sameCity && prevSignatures && prevSignatures[i] !== s);
    prevSignatures = sig;
    lastCity = p.cityName;

    $("#emptyState").classList.add("hide");
    $("#planRoot").classList.remove("hide");
    $("#chatbar").classList.add("show");
    render();

    if (scroll && window.innerWidth <= 900) {
      $("#planRoot").scrollIntoView({ behavior: "smooth", block: "start" });
      $("#formCol").classList.add("folded");
      $("#foldBtn").textContent = "展开";
    }
    save();
  }

  /* 重新生成城市攻略（忽略缓存） */
  async function regenerateCity() {
    if (!plan) return;
    if (!window.TripAI) return;
    const name = plan.cityName;
    if (window.TripAI.isBuiltin(name)) { toast("这是内置精修城市，无需重新生成"); return; }
    if (!requireLogin(regenerateCity)) return;

    busy(true, `正在重新生成「${name}」的城市攻略`, "这次会换一批候选点位");
    const r = await window.TripAI.regenerate(name, n => busySub(`已接收 ${n} 字…`));
    busy(false);
    if (r.error) { toast(r.error); render(); return; }
    await generate(false);
    toast("已换一批城市攻略");
  }

  /* ---------- 渲染 ---------- */
  function render() {
    const p = plan;
    const walkKm = p.days.reduce((a, d) => a + d.walkMins, 0) * 0.08;
    const tags = (p.state.prefs || []).slice(0, 5);

    const html = `
      <div class="hero">
        <div class="hero-top">
          <div>
            <div class="hero-kicker">${esc(p.state.from ? p.state.from + " · 出发" : "当地行程")}</div>
            <h1 class="hero-title">${esc(p.cityName)}<small>${p.state.days} 天 ${p.budget.nights} 晚</small></h1>
            <div class="hero-dates">${esc(p.meta.subline)}</div>
          </div>
        </div>
        <div class="hero-stats">
          <div class="hstat"><div class="k">人均预算</div><div class="v">${TP.money(p.budget.perPerson).replace("¥", "¥")}</div></div>
          <div class="hstat"><div class="k">${p.state.pax} 人合计</div><div class="v">${TP.money(p.budget.total)}</div></div>
          <div class="hstat"><div class="k">景点 / 餐食</div><div class="v">${p.meta.sightCount}<span>/ ${countFood(p)} 顿</span></div></div>
          <div class="hstat"><div class="k">步行</div><div class="v">${walkKm.toFixed(1)}<span>公里</span></div></div>
        </div>
        <div class="src-row">
          <span class="src-badge ${p.cityIsAI ? "ai" : "builtin"}">${p.cityIsAI ? "AI 生成攻略" : "内置精修攻略"}</span>
          <span class="src-note">${p.cityIsAI ? "点位由模型生成并经结构校验，出行前请核对营业状态" : "点位、价格与时长来自本地精修库"}</span>
        </div>
        ${tags.length ? `<div class="hero-tags">${tags.map(t => `<span class="hero-tag">${esc(t)}</span>`).join("")}
          <span class="hero-tag">${esc(p.budget.tier)}</span>
          ${p.meta.inter ? `<span class="hero-tag">${esc(p.meta.inter.mode)} ${(p.meta.inter.mins / 60).toFixed(1)}h</span>` : ""}</div>` : ""}
      </div>

      ${sharedInfo ? `<div class="banner">
        <div><b>正在查看分享的行程</b> · 来自 ${esc(sharedInfo.owner || "同行人")}，当前为只读视图</div>
        <div class="banner-acts">
          <button class="btn-ghost" data-act="copy">复制到我的行程</button>
        </div>
      </div>` : ""}

      <div class="actions">
        ${cloudReady() ? "" : `<a class="btn-ghost" href="${esc(window.TripCloud.siteUrl())}" target="_blank" rel="noopener">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M19 13v6H5V5h6"/></svg>
          在正式站点使用（登录 · 云保存 · AI 城市）
        </a>`}
        <button class="btn-ghost" data-act="save" ${cloudReady() ? "" : "hidden"}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 18h9a4 4 0 0 0 .6-7.96A5.5 5.5 0 0 0 6.3 11.7 3.4 3.4 0 0 0 7 18z"/><path d="M12 15v-4M10 13l2-2 2 2"/></svg>
          ${currentTripId ? "更新云端" : "保存到云端"}
        </button>
        <button class="btn-ghost" data-act="share" ${cloudReady() ? "" : "hidden"}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="18" cy="5" r="2.4"/><circle cx="6" cy="12" r="2.4"/><circle cx="18" cy="19" r="2.4"/><path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4"/></svg>
          分享
        </button>
        ${p.cityIsAI ? `<button class="btn-ghost" data-act="regen">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M20 11a8 8 0 10-2.3 5.7"/><path d="M20 5v6h-6"/></svg>
          换一批攻略
        </button>` : ""}
        <button class="btn-ghost" data-act="trips" ${cloudReady() ? "" : "hidden"}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h10"/></svg>
          我的行程
        </button>
        <span class="spacer"></span>
        <span class="who" id="toolbarWho"></span>
      </div>

      <div class="tabs">
        <button class="tab ${tab === "itinerary" ? "on" : ""}" data-tab="itinerary">每日行程 <span class="cnt">${p.days.length}</span></button>
        <button class="tab ${tab === "budget" ? "on" : ""}" data-tab="budget">预算估算</button>
        <button class="tab ${tab === "notes" ? "on" : ""}" data-tab="notes">出行提醒 <span class="cnt">${p.notes.length}</span></button>
      </div>

      <div id="tabBody"></div>`;

    $("#planRoot").innerHTML = html;
    $$("#planRoot [data-act]").forEach(b => b.addEventListener("click", () => {
      const act = b.dataset.act;
      if (act === "save") doSave();
      if (act === "share") doShare();
      if (act === "trips") openTrips();
      if (act === "copy") doCopyShared();
      if (act === "regen") regenerateCity();
    }));

    $$("#planRoot .tab").forEach(b => b.addEventListener("click", () => {
      tab = b.dataset.tab;
      $$("#planRoot .tab").forEach(x => x.classList.toggle("on", x === b));
      renderTab();
    }));
    const who = $("#toolbarWho");
    if (who) {
      const cur = window.TripCloud && window.TripCloud.current();
      who.textContent = !window.TripCloud.available()
        ? "本地预览：云端与 AI 城市不可用"
        : (cur ? `已登录 · ${window.TripCloud.displayName()}` : "未登录，方案仅保存在本机");
    }
    renderTab();
    renderQuickChips();
  }

  function cloudReady() {
    return !!(window.TripCloud && window.TripCloud.available());
  }

  function countFood(p) {
    return p.days.reduce((a, d) => a + d.items.filter(x => x.kind === "food").length, 0);
  }

  function renderTab() {
    const el = $("#tabBody");
    if (!el) return;
    if (tab === "itinerary") el.innerHTML = plan.days.map(renderDay).join("");
    else if (tab === "budget") el.innerHTML = renderBudget();
    else el.innerHTML = renderNotes();

    if (tab === "itinerary") {
      $$("#tabBody .day-hd").forEach(h => h.addEventListener("click", () => {
        h.closest(".day").classList.toggle("collapsed");
      }));
    }
  }

  function renderDay(d) {
    const items = d.items.map(it => {
      if (it.kind === "transport") {
        return `<div class="tl-item transport">
          <div class="tl-time">${it.start}</div>
          <div class="tl-dot"><i></i></div>
          <div class="tl-body"><div class="tl-name">${esc(it.name)}</div></div>
        </div>`;
      }
      const cls = it.kind === "food" ? "food" : it.kind === "night" ? "night" : it.kind === "rest" ? "transport" : "";
      const kindLabel = it.kind === "food" ? (it.slot || "餐饮")
        : it.kind === "night" ? "夜间" : it.kind === "intercity" ? "城际"
        : it.kind === "rest" ? "留白" : "景点";
      const meta = [];
      if (it.price) meta.push(`<span>参考 <b>${TP.money(it.price)}</b>${it.kind === "food" ? "/人" : "/人"}</span>`);
      else if (it.kind === "sight") meta.push(`<span>免费</span>`);
      if (it.durH) {
        const hh = Math.round(it.durH * 10) / 10;
        meta.push(`<span>约 <b>${hh >= 1 ? hh + " 小时" : Math.round(it.durH * 60) + " 分钟"}</b></span>`);
      }
      if (it.rating) meta.push(`<span>评分 <b>${it.rating}</b></span>`);
      if (it.zone && it.kind !== "rest") meta.push(`<span>${esc(it.zone.split("/")[1] || it.zone)}</span>`);

      return `<div class="tl-item ${cls}">
        <div class="tl-time">${it.start}</div>
        <div class="tl-dot"><i></i></div>
        <div class="tl-body">
          <div class="tl-name">${esc(it.name)}<span class="kind">${kindLabel}</span></div>
          ${it.desc ? `<div class="tl-meta">${esc(it.desc)}</div>` : ""}
          ${meta.length ? `<div class="tl-meta">${meta.join("")}</div>` : ""}
          ${it.tip ? `<div class="tl-tip">${esc(it.tip)}</div>` : ""}
        </div>
      </div>`;
    }).join("");

    const upd = d.items.length && plan.changed && plan.changed[d.idx - 1]
      ? `<span class="upd">已调整</span>` : "";

    return `<article class="day${d.idx > 1 ? " collapsed" : ""}${plan.changed && plan.changed[d.idx - 1] ? " flash" : ""}">
      <button class="day-hd">
        <div class="day-num">${String(d.idx).padStart(2, "0")}</div>
        <div class="day-hd-main">
          <div class="day-title">${esc(d.title)}${upd}</div>
          <div class="day-sub">
            <span>${esc(d.dateStr)}</span>
            <span>${d.items.filter(x => x.kind === "sight").length} 个景点</span>
            <span>${d.items.filter(x => x.kind === "food").length} 顿</span>
            <span>步行约 ${(d.walkMins * 0.08).toFixed(1)} km</span>
          </div>
        </div>
        <div class="day-meta"><b>${TP.money(d.perPerson)}</b>人均</div>
        <span class="day-toggle">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 9l6 6 6-6"/></svg>
        </span>
      </button>
      <div class="day-bd">
        <div class="tl">${items}</div>
        <div class="day-foot">
          <span>当日门票 <b>${TP.money(d.ticket)}</b>/人</span>
          <span>餐饮 <b>${TP.money(d.eat)}</b>/人</span>
          <span>点位集中在 <b>${esc(d.zone)}</b></span>
        </div>
      </div>
    </article>`;
  }

  function renderBudget() {
    const b = plan.budget;
    const max = Math.max(...b.rows.map(r => r.v), 1);
    const cmp = b.compare
      ? (b.compare.diff >= 0
        ? `<span class="ok">比预算省 ${TP.money(b.compare.diff)}</span>`
        : `<span class="over">超出预算 ${TP.money(-b.compare.diff)}，见下方建议</span>`)
      : `<span style="color:var(--muted)">未填预算，按「${esc(b.tier)}」标准估算</span>`;

    return `<div class="card">
      <div class="card-bd">
        <div class="bud-top">
          <div>
            <div class="bud-big">${TP.money(b.total)}<small>${plan.state.pax} 人 ${plan.state.days} 天合计</small></div>
            <div class="bud-cmp" style="margin-top:8px">${cmp}</div>
          </div>
          <div style="margin-left:auto;text-align:right">
            <div style="font-size:12px;color:var(--muted)">人均</div>
            <div style="font-size:22px;font-weight:600" class="num">${TP.money(b.perPerson)}</div>
            <div style="font-size:11.5px;color:var(--muted-2)">每天约 ${TP.money(b.perDay)}/人</div>
          </div>
        </div>
        <div class="bar">${b.rows.map(r => `<i style="width:${(r.v / b.total * 100).toFixed(1)}%;background:${r.color}"></i>`).join("")}</div>
        <div class="bud-list">
          ${b.rows.map(r => `<div class="bud-row">
            <div class="n">${esc(r.k)}<em>${esc(r.note)}</em></div>
            <div class="b"><i style="width:${(r.v / max * 100).toFixed(1)}%;background:${r.color}"></i></div>
            <div class="v">${TP.money(r.v)}<em>${b.total ? (r.v / b.total * 100).toFixed(0) : 0}%</em></div>
          </div>`).join("")}
        </div>
        <div class="hint" style="margin-top:14px">住宿按 ${b.nights} 晚 × ${Math.ceil(plan.state.pax / 2)} 间、约 ${TP.money(b.roomPrice)}/间夜估算；门票与餐费为公开参考价，节假日会上浮 20%-50%。</div>
      </div>
    </div>`;
  }

  function renderNotes() {
    return `<div class="card"><div class="card-bd" style="padding-top:6px;padding-bottom:8px">
      ${plan.notes.map((n, i) => `<div class="note${n.warn ? " warn" : ""}">
        <div class="note-ico">${ICON[NOTE_ICON[i % NOTE_ICON.length]]}</div>
        <div>
          <h4>${esc(n.title)}</h4>
          ${n.text ? `<div style="font-size:12.5px;color:var(--muted);margin-bottom:5px">${esc(n.text)}</div>` : ""}
          <ul>${(n.items || []).map(x => `<li>${esc(x)}</li>`).join("")}</ul>
        </div>
      </div>`).join("")}
    </div></div>`;
  }

  function renderQuickChips() {
    const chips = ["太赶了，轻松一点", `预算控制在 ${Math.round((plan?.budget.total || 6000) * 0.8 / 500) * 500}`, "多加些美食", "第 2 天换个安排", "想早点回酒店"];
    $("#quickChips").innerHTML = chips.map(c => `<button data-say="${esc(c)}">${esc(c)}</button>`).join("");
  }

  /* ---------- 追问 ---------- */
  let chatBusy = false;

  function plainToHtml(s) {
    return esc(String(s == null ? "" : s)).replace(/\n/g, "<br>");
  }

  function chatFallback(extra) {
    pushMsg("bot", "没太理解这条指令。你可以直接说：<b>改成 5 天</b>、<b>预算 6000</b>、<b>轻松一点</b>、<b>多加美食</b>、<b>第 2 天不想爬山</b>、<b>换一家</b>。" +
      (extra ? `<span class="chg">${extra}</span>` : ""));
    $("#drawer").classList.add("show");
  }

  function applyChatResult(res) {
    Object.assign(state, res.patch);
    syncForm();
    const before = plan;
    const p = TP.buildPlan(state);
    if (p.error) {
      pushMsg("bot", res.plain ? plainToHtml(res.reply || p.error) : (res.reply || p.error));
      return;
    }
    p.cityIsAI = !!(CITY_DATA[p.cityName] && CITY_DATA[p.cityName].source === "ai");
    p.source = p.cityIsAI ? "cache" : "builtin";
    const sig = p.days.map(d => d.items.filter(x => x.kind !== "transport").map(x => x.name).join("|"));
    plan = p;
    plan.changed = sig.map((s, i) => (before ? (before.days[i] ? before.days[i].items.filter(x => x.kind !== "transport").map(x => x.name).join("|") : "") !== s : false));
    prevSignatures = sig;
    render();
    const parts = [];
    if (before.state.days !== p.state.days) parts.push(`天数 ${before.state.days}→${p.state.days}`);
    if (before.budget.total !== p.budget.total) parts.push(`预算 ${TP.money(before.budget.total)}→${TP.money(p.budget.total)}`);
    if (before.meta.sightCount !== p.meta.sightCount) parts.push(`景点 ${before.meta.sightCount}→${p.meta.sightCount}`);
    if (before.state.pax !== p.state.pax) parts.push(`人数 ${before.state.pax}→${p.state.pax}`);
    if (before.cityName !== p.cityName) parts.push(`目的地 ${before.cityName}→${p.cityName}`);
    const detail = parts.length ? `<span class="chg">${parts.join(" · ")}</span>` : "";
    let extra = "";
    const budgetJustSet = res.patch && res.patch.budget;
    if (budgetJustSet && p.budget.compare && p.budget.compare.diff < 0) {
      extra = `<span class="chg">按这个预算，最省的可行方案仍要 ${TP.money(p.budget.total)}（超 ${TP.money(-p.budget.compare.diff)}）。要压到目标价，可以减 1 天、换经济型住宿或砍掉 1-2 个收费景点 —— 说一句我就改。</span>`;
    }
    const replyHtml = res.plain ? plainToHtml(res.reply || "好的，已经按你的要求重排了一版。") : (res.reply || "");
    pushMsg("bot", replyHtml + detail + extra);
    $("#drawer").classList.add("show");
    save();
  }

  async function sendChat(opts) {
    if (chatBusy) { toast("正在理解上一句，请稍候"); return; }
    const fromChip = !!(opts && opts.fromChip);
    const input = $("#chatInput");
    const text = input.value.trim();
    if (!text) return;
    if (!plan) { toast("先填条件生成一份行程，再来调整"); return; }
    input.value = "";
    pushMsg("user", esc(text));
    $("#drawer").classList.add("show");

    function runLocal() {
      const local = window.TripChat.handle(text, plan, state);
      if (local && local.patch) { applyChatResult(local); return true; }
      if (local && local.reply) { pushMsg("bot", local.reply); $("#drawer").classList.add("show"); return true; }
      return false;
    }

    /* 点击预设短语走本地规则，零等待；其余自然语言优先请模型理解意图 */
    if (fromChip && runLocal()) return;

    const cloudOk = window.TripCloud && window.TripCloud.available();
    const canAskAI = cloudOk && !!window.TripCloud.current() && !!window.TripChat.understand;

    if (!canAskAI) {
      if (runLocal()) return;
      if (cloudOk && !window.TripCloud.current()) {
        chatFallback("登录后可以让 AI 理解更自由的说法，比如「别排太早的景点」「把门票太贵的去掉」。");
      } else {
        chatFallback("");
      }
      return;
    }

    chatBusy = true;
    const typing = pushMsg("bot", "正在理解你的意思…");
    typing.classList.add("typing");
    let res = null;
    try {
      res = await window.TripChat.understand(text, plan, state);
    } catch (e) { res = null; }
    typing.remove();

    if (res && res.patch) {
      /* 换到内置库之外的城市（含海外）：先确保城市攻略已生成 */
      if (res.patch.to && !TP.resolveCity(res.patch.to)) {
        if (!window.TripAI) {
          chatBusy = false;
          pushMsg("bot", "城市攻略模块未加载，请刷新页面后重试。");
          return;
        }
        const target = res.patch.to;
        const gen = pushMsg("bot", `正在为「${esc(target)}」生成城市攻略，通常需要 10-30 秒…`);
        gen.classList.add("typing");
        let r = null;
        try {
          r = await window.TripAI.ensureCity(target, n => { gen.textContent = `正在为「${target}」生成城市攻略，已接收 ${n} 字…`; });
        } catch (e) { r = { error: "生成失败，请稍后再试" }; }
        gen.remove();
        if (r && r.needLogin) {
          chatBusy = false;
          pendingAfterLogin = () => { $("#chatInput").value = text; sendChat(); };
          openLogin("换到这座城需要先生成城市攻略，登录后才能调用模型。");
          return;
        }
        if (!r || r.error) {
          chatBusy = false;
          pushMsg("bot", `没能把目的地换到「${esc(target)}」：${esc((r && r.error) || "生成失败")}`);
          return;
        }
        res.patch.to = r.cityName || target;
      }
      chatBusy = false;
      applyChatResult(res);
      return;
    }

    chatBusy = false;
    if (res && res.reply) {
      pushMsg("bot", plainToHtml(res.reply));
      return;
    }

    /* 模型没给出可用结果 → 回退本地规则，再不行给提示 */
    if (runLocal()) return;
    const why = res && res.error ? `刚才没能连上模型（${esc(res.error)}），稍后再试，或先用上面的固定句式。` : "";
    chatFallback(why);
  }

  function pushMsg(role, text) {
    const body = $("#drawerBody");
    const div = document.createElement("div");
    div.className = "msg " + role;
    div.innerHTML = text;
    body.appendChild(div);
    body.scrollTop = body.scrollHeight;
    return div;
  }

  /* ---------- 提示词说明 ---------- */
  function showPromptModal() {
    const p = plan;
    const sys = `你是「行迹」旅行规划引擎。基于给定的城市点位库与用户条件，输出一份可直接执行的行程。`;
    const user = `## 角色
资深自由行规划师，熟悉中国热门城市的通勤半径、闭馆时间与预约规则。

## 输入
目的地：${p ? p.cityName : "成都"}
出发地：${p ? p.state.from || "无" : "上海"}
日期与天数：${p ? p.meta.subline : "3 天"}
人数：${p ? p.state.pax : 2} 人
预算：${p ? (p.state.budget ? p.budget.compare.target + " 元" : "无上限，按舒适档") : "6000 元"}
节奏：${p ? p.state.pace : "标准"}
偏好：${p ? p.state.prefs.join("、") || "无" : "美食、历史"}

## 硬约束
1. 每天 2-4 个景点，同一天的点位必须在地理上可步行或 1-2 站地铁串联
2. 售票景点必须在闭馆前 1.5 小时入场；半天以上的点不排在下午 2:30 之后
3. 首日与末日必须扣掉城际交通时间，只排轻量点位
4. 必须早去的点（如熊猫基地）排为当天第一个点位
5. 价格为公开参考值，不确定就标注「约」，不得编造具体商户

## 输出格式（严格 JSON）
{
  "days": [{
    "day": 1,
    "theme": "一句话主题",
    "items": [{ "start": "09:00", "kind": "sight|food|transport", "name": "", "price": 0, "tip": "" }]
  }],
  "budget": { "transport": 0, "hotel": 0, "ticket": 0, "food": 0, "total": 0 },
  "notes": ["预约提醒", "天气提醒"]
}`;

    openModal("提示词设计", `
      <p class="lead">这个助手不是"把问题丢给大模型"，而是把《提示词工程实战手册》里的 5 个手法落成了工程结构。下面是它内部真正使用的提示词骨架，你可以直接复制到任意模型里复用。</p>
      <div class="code"><span class="hl">SYSTEM</span>
${esc(sys)}

<span class="hl">USER</span>
${esc(user)}</div>
      <div style="margin-top:14px;font-size:12.5px;color:var(--ink-2);line-height:1.9">
        <b>① 结构化模板</b>：角色 / 输入 / 硬约束 / 输出格式四段式，把"随便写"变成"按规格交付"。<br>
        <b>② 提示词链</b>：解析条件 → 打分筛点 → 地理聚类 → 时间轴排程 → 预算反算，每步输出结构化中间结果，出错可定位。<br>
        <b>③ 输出格式控制</b>：固定 JSON schema，界面直接消费，不靠自然语言解析。<br>
        <b>④ 幻觉规避</b>：只允许从内置点位库取材，价格必须标"参考/约"，宁缺不编。<br>
        <b>⑤ 多轮锚定</b>：追问只改"条件对象"，再整体重排，避免对话历史污染导致前后矛盾。
      </div>
      <div class="modal-foot">
        <button class="btn-ghost" id="copyPrompt">复制完整提示词</button>
        <button class="btn-ghost" id="closeM">关闭</button>
      </div>
    `);
    $("#copyPrompt").addEventListener("click", () => {
      const txt = `SYSTEM:\n${sys}\n\nUSER:\n${user}`;
      navigator.clipboard?.writeText(txt).then(() => toast("已复制，可粘贴到任意模型"), () => toast("复制失败，请手动选择"));
    });
    $("#closeM").addEventListener("click", closeModal);
  }

  function showAboutModal() {
    openModal("关于行迹", `
      <p class="lead">一个跑在浏览器里的旅行规划助手：没有后端、不联网也能用，所有行程由本地引擎实时计算。</p>
      <div style="font-size:13px;color:var(--ink-2);line-height:1.95">
        <b>怎么排出来的</b><br>
        1. 按偏好标签给 ${Object.keys(CITY_DATA).length} 座城市的点位打分（评分 + 偏好匹配 - 规避项）<br>
        2. 按片区簇做地理聚类，把同一天的点位压在同一片区域<br>
        3. 时间轴排程：自动插入步行/地铁/打车、午餐晚餐、留白与夜间活动<br>
        4. 预算反算：门票 + 餐饮 + 住宿 + 市内交通 + 城际往返 + 8% 机动<br>
        5. 追问时只改"条件对象"，然后整体重排，保证前后一致<br><br>
        <b>数据边界（重要）</b><br>
        · 收录 ${Object.keys(CITY_DATA).length} 座热门城市、${Object.values(CITY_DATA).reduce((a, c) => a + c.pois.length, 0)} 个点位，均为真实存在的景点与餐厅<br>
        · 门票、人均、房价为公开参考值，会随季节浮动，下单前请核对官方渠道<br>
        · 通行耗时基于片区距离估算，不含实时路况与排队时间<br>
        · 不含实时票价、余票、天气接口，如需接入可在 <b>window.TripPlanner</b> 上扩展
      </div>
      <div class="modal-foot"><button class="btn-ghost" id="closeM2">知道了</button></div>
    `);
    $("#closeM2").addEventListener("click", closeModal);
  }

  /* ---------- 持久化 ---------- */
  function save() {
    try { localStorage.setItem("tripweaver.v1", JSON.stringify(state)); } catch (e) {}
  }
  function restore() {
    try {
      const raw = localStorage.getItem("tripweaver.v1");
      if (raw) {
        const s = JSON.parse(raw);
        Object.keys(state).forEach(k => { if (s[k] !== undefined) state[k] = s[k]; });
        if (!state.startDate) state.startDate = nextSaturday();
        syncForm();
      } else {
        state.startDate = nextSaturday();
        syncForm();
      }
    } catch (e) {
      state.startDate = nextSaturday();
      syncForm();
    }
  }


  /* ==========================================================
     云端：登录 / 保存 / 分享 / 我的行程
     ========================================================== */
  function initCloud() {
    const C = window.TripCloud;
    if (!C) return;
    C.init();
    C.onChange(renderAuth);
    C.restore().then(() => {
      renderAuth();
      handleShareLink();
    });
  }

  function renderAuth() {
    const cloudOk = window.TripCloud && window.TripCloud.available();
    if (!cloudOk) {
      const chip = $("#userChip"), login = $("#btnLogin"), trips = $("#btnTrips");
      if (chip) chip.style.display = "none";
      if (login) login.style.display = "none";
      if (trips) trips.style.display = "none";
      return;
    }
    const s = window.TripCloud && window.TripCloud.current();
    const chip = $("#userChip"), login = $("#btnLogin"), trips = $("#btnTrips");
    if (!chip) return;
    if (s) {
      const name = window.TripCloud.displayName();
      $("#userName").textContent = name;
      $("#userAvatar").textContent = (name || "行").slice(0, 1).toUpperCase();
      chip.style.display = "";
      login.style.display = "none";
      trips.style.display = "";
    } else {
      chip.style.display = "none";
      login.style.display = "";
      trips.style.display = "none";
    }
  }

  function requireLogin(then) {
    if (window.TripCloud && !window.TripCloud.available()) {
      toast("云端功能只在正式站点可用（当前为本地预览）");
      return false;
    }
    if (window.TripCloud && window.TripCloud.current()) { if (then) then(); return true; }
    pendingAfterLogin = then || null;
    openLogin();
    return false;
  }

  /* ---------- 登录弹层 ---------- */
  let resendTimer = null;

  function openLogin(reason) {
    openModal("登录 / 注册", `
      <p class="lead">${esc(reason || "登录后行程可以存到云端，换台设备也能打开，还能把链接分享给同行人。内置的 20 座城市不登录也能完整规划。")}</p>
      <div class="field">
        <label class="label" for="authEmail">邮箱</label>
        <input class="input" id="authEmail" type="email" placeholder="you@example.com" autocomplete="email" />
      </div>
      <div class="field">
        <label class="label" for="authCode">验证码</label>
        <div class="code-row">
          <input class="input" id="authCode" inputmode="numeric" maxlength="8" placeholder="邮件里的 6 位数字" autocomplete="one-time-code" />
          <button class="btn-ghost" id="authSend" type="button">获取验证码</button>
        </div>
      </div>
      <div class="err" id="authErr"></div>
      <div class="hint">首次登录会自动注册，不需要设置密码。</div>
      <div class="modal-foot">
        <button class="btn-ghost" id="authClose">取消</button>
        <button class="btn-primary" id="authSubmit" style="width:auto;padding:0 24px">登录 / 注册</button>
      </div>
    `);

    const err = $("#authErr");
    const showErr = m => { err.textContent = m; err.classList.add("show"); };

    $("#authClose").addEventListener("click", closeModal);
    $("#authEmail").addEventListener("keydown", e => { if (e.key === "Enter") $("#authSend").click(); });
    $("#authCode").addEventListener("keydown", e => { if (e.key === "Enter") $("#authSubmit").click(); });
    $("#authEmail").addEventListener("input", () => err.classList.remove("show"));

    $("#authSend").addEventListener("click", async () => {
      const email = $("#authEmail").value.trim();
      const btn = $("#authSend");
      btn.disabled = true;
      btn.textContent = "发送中…";
      const res = await window.TripCloud.sendCode(email);
      if (res.error) {
        showErr(res.error);
        btn.disabled = false;
        btn.textContent = "获取验证码";
        return;
      }
      let left = 60;
      btn.textContent = `已发送 ${left}s`;
      clearInterval(resendTimer);
      resendTimer = setInterval(() => {
        left--;
        if (left <= 0) {
          clearInterval(resendTimer);
          btn.disabled = false;
          btn.textContent = "重新发送";
        } else {
          btn.textContent = `已发送 ${left}s`;
        }
      }, 1000);
    });

    $("#authSubmit").addEventListener("click", async () => {
      const email = $("#authEmail").value.trim();
      const token = $("#authCode").value.trim();
      const btn = $("#authSubmit");
      btn.disabled = true;
      btn.textContent = "验证中…";
      const res = await window.TripCloud.verifyCode(email, token);
      btn.disabled = false;
      btn.textContent = "登录 / 注册";
      if (res.error) { showErr(res.error); return; }
      closeModal();
      toast("已登录");
      const next = pendingAfterLogin;
      pendingAfterLogin = null;
      if (next) setTimeout(next, 120);
    });

    setTimeout(() => $("#authEmail").focus(), 80);
  }

  /* 生成分享链接：保留当前地址上的访问参数（站点访问码等），只新增 trip= */
  function shareUrl(code) {
    const u = new URL(location.href);
    u.searchParams.set("trip", code);
    return u.toString();
  }

  /* ---------- 保存 ---------- */
  async function doSave(silent) {
    if (!plan) { toast("先生成一份行程"); return null; }
    if (sharedInfo) { openModal("这是分享的行程", `<p class="lead">分享页是只读的。想继续调整，先点「复制到我的行程」把它存成你自己的。</p><div class="modal-foot"><button class="btn-ghost" id="cpBtn">复制到我的行程</button></div>`); $("#cpBtn").addEventListener("click", doCopyShared); return null; }
    if (!requireLogin(() => doSave(silent))) return null;

    const res = await window.TripCloud.saveTrip(state, plan, currentTripId);
    if (res.error) { toast(res.error); return null; }
    currentTripId = res.data.id;
    if (!silent) toast("已保存到云端");
    const btn = $('[data-act="save"]');
    if (btn) btn.innerHTML = btn.innerHTML.replace("保存到云端", "更新云端");
    return currentTripId;
  }

  /* ---------- 分享 ---------- */
  async function doShare() {
    if (!plan) { toast("先生成一份行程"); return; }
    if (!requireLogin(() => doShare())) return;
    const id = currentTripId || await doSave(true);
    if (!id) return;
    const res = await window.TripCloud.shareTrip(id);
    if (res.error) { toast(res.error); return; }
    const link = shareUrl(res.code);
    openModal("分享链接", `
      <p class="lead">把链接发给同行人，他们不用登录就能看到这份完整行程。</p>
      <div class="share-box"><input class="input" id="shareLink" readonly value="${esc(link)}" /></div>
      <div class="hint">链接里带着分享码，任何拿到链接的人都能查看。想收回，删除这份行程即可失效。</div>
      <div class="modal-foot">
        <button class="btn-ghost" id="shareCopy">复制链接</button>
        <button class="btn-primary" id="shareOk" style="width:auto;padding:0 24px">完成</button>
      </div>
    `);
    $("#shareCopy").addEventListener("click", () => {
      const inp = $("#shareLink");
      inp.select();
      navigator.clipboard?.writeText(inp.value).then(() => toast("链接已复制"), () => toast("复制失败，请手动选中"));
    });
    $("#shareOk").addEventListener("click", closeModal);
  }

  /* ---------- 我的行程 ---------- */
  async function openTrips() {
    if (!requireLogin(openTrips)) return;
    openModal("我的行程", `<p class="lead">正在读取…</p>`);
    const res = await window.TripCloud.listTrips();
    if (res.error) {
      $("#modalBody").innerHTML = `<p class="lead">${esc(res.error)}</p><div class="modal-foot"><button class="btn-ghost" id="tClose">关闭</button></div>`;
      $("#tClose").addEventListener("click", closeModal);
      return;
    }
    const rows = res.data;
    $("#modalBody").innerHTML = `
      <p class="lead">${rows.length ? `已保存 ${rows.length} 份行程，点标题恢复当时的条件与方案。` : "还没有保存过行程。生成一份后点「保存到云端」就会出现在这里。"}</p>
      <div class="trip-list">
        ${rows.map(r => `
          <div class="trip-item">
            <div class="ti-main" data-trip-open="${r.id}">
              <div class="ti-title">${esc(r.title)}${r.is_public ? '<span class="ti-tag">已分享</span>' : ""}</div>
              <div class="ti-sub">${esc(r.summary || "")} · 人均 ${TP.money((r.budget_total || 0) / (r.pax || 2))}</div>
            </div>
            <div class="ti-acts">
              <button data-trip-share="${r.id}" data-title="${esc(r.title)}">分享</button>
              <button data-trip-del="${r.id}" class="danger">删除</button>
            </div>
          </div>`).join("")}
      </div>
      <div class="modal-foot"><button class="btn-ghost" id="tClose2">关闭</button></div>
    `;
    $("#tClose2").addEventListener("click", closeModal);

    $$("#modalBody [data-trip-open]").forEach(el => el.addEventListener("click", async () => {
      const r = await window.TripCloud.loadTrip(Number(el.dataset.tripOpen));
      if (r.error) return toast(r.error);
      applyState(r.data.payload.state);
      currentTripId = r.data.id;
      sharedInfo = null;
      closeModal();
      toast("已恢复这份行程");
      window.scrollTo({ top: 0, behavior: "smooth" });
    }));

    $$("#modalBody [data-trip-share]").forEach(el => el.addEventListener("click", async () => {
      const res2 = await window.TripCloud.shareTrip(Number(el.dataset.tripShare));
      if (res2.error) return toast(res2.error);
      const link = shareUrl(res2.code);
      navigator.clipboard?.writeText(link).then(() => toast("分享链接已复制"), () => toast(link));
      el.textContent = "已复制";
    }));

    $$("#modalBody [data-trip-del]").forEach(el => el.addEventListener("click", async () => {
      if (!confirm("删除后无法恢复，分享链接也会立即失效。确定删除？")) return;
      const res2 = await window.TripCloud.deleteTrip(Number(el.dataset.tripDel));
      if (res2.error) return toast(res2.error);
      el.closest(".trip-item").remove();
      toast("已删除");
      if (Number(el.dataset.tripDel) === currentTripId) currentTripId = null;
    }));
  }

  /* ---------- 分享链接进入 ---------- */
  async function handleShareLink() {
    const code = new URL(location.href).searchParams.get("trip");
    if (!code) return;
    const res = await window.TripCloud.getShared(code);
    if (res.error) { toast(res.error); return; }
    const row = res.data;
    applyState(row.payload.state);
    currentTripId = null;
    sharedInfo = { owner: row.owner_name || "同行人", code };
    render();
    toast(`已打开分享的行程：${row.title}`);
  }

  async function doCopyShared() {
    if (!requireLogin(doCopyShared)) return;
    const res = await window.TripCloud.saveTrip(state, plan, null);
    if (res.error) return toast(res.error);
    currentTripId = res.data.id;
    sharedInfo = null;
    render();
    toast("已复制到你的行程");
  }

  /* 从云端恢复：覆盖当前条件并重排 */
  function applyState(next) {
    Object.keys(state).forEach(k => { delete state[k]; });
    Object.assign(state, next);
    syncForm();
    const p = TP.buildPlan(state);
    if (p.error) { toast(p.error); return; }
    plan = p;
    plan.changed = [];
    prevSignatures = p.days.map(d => d.items.filter(x => x.kind !== "transport").map(x => x.name).join("|"));
    $("#emptyState").classList.add("hide");
    $("#planRoot").classList.remove("hide");
    $("#chatbar").classList.add("show");
    render();
  }

  window.TripApp = { generate, getPlan: () => plan, setTab: t => { tab = t; if (plan) { render(); } }, applyState, openLogin, openTrips };
  document.addEventListener("DOMContentLoaded", init);
})();
