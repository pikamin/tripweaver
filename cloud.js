/* ==========================================================
   行迹 TripWeaver · 云端模块
   负责：SDK 初始化、邮箱验证码登录、行程云端保存与读取、分享
   数据表 trips：owner_id 由 DEFAULT auth.uid() 自动填充，前端绝不传
   ========================================================== */
(function () {
  "use strict";

  /* 来自 workbuddy_cloud_service 的 publicConfig，可安全放在前端 */
  const PUBLIC_CONFIG = {
    endpoint: "https://tripweaver-61944.app.workbuddy.host",
    oauthRelayBaseUrl: "https://www.workbuddy.cn/v2/as/genie-baas/oauth",
    publishableKey: "wbpk_o5OTJNVoyP5JeE9zpXSJO2_dl9iX8YmLOhRn7BLvyOH4EAnUim4ibQf"
  };

  let cloud = null;
  let session = null;
  let ready = false;
  /* 云服务强制 Origin 精确匹配：在其它域名（资料库页、本地文件）打开时，
     云端能力一律不可用，必须自报状态，不能假装能用然后报一堆错 */
  let originMismatch = false;
  const listeners = [];

  function emit() { listeners.forEach(fn => { try { fn(session); } catch (e) {} }); }
  function onChange(fn) { listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; }

  function init() {
    if (cloud) return cloud;
    try {
      const target = new URL(PUBLIC_CONFIG.endpoint).origin;
      if (location.origin !== target) {
        originMismatch = true;
        console.info("[TripCloud] 当前域名与云服务不一致，云端功能关闭：", location.origin, "≠", target);
        return null;
      }
    } catch (e) {
      originMismatch = true;
      return null;
    }
    if (!window.WorkBuddyCloud || !window.WorkBuddyCloud.createWorkBuddyCloud) {
      console.warn("[TripCloud] SDK 未加载");
      return null;
    }
    cloud = window.WorkBuddyCloud.createWorkBuddyCloud({
      endpoint: PUBLIC_CONFIG.endpoint,
      oauthRelayBaseUrl: PUBLIC_CONFIG.oauthRelayBaseUrl,
      publishableKey: PUBLIC_CONFIG.publishableKey
    });
    return cloud;
  }

  function errText(err) {
    if (!err) return "未知错误";
    const k = err.kind || err.code;
    if (k === "unauthenticated" || k === "invalid_grant") return "登录状态已失效，请重新登录";
    if (k === "network" || k === "backend-unavailable") return "网络不稳定，请稍后再试";
    if (err.code === "23505") return "保存冲突，请重试";
    if (err.code === "42501") return "没有权限操作这条记录";
    return err.message || "操作失败，请稍后再试";
  }

  /* ---------- 会话 ---------- */
  async function restore() {
    if (!init()) { ready = true; return null; }
    try {
      const { data, error } = await cloud.auth.getSession();
      session = error ? null : (data || null);
    } catch (e) { session = null; }
    ready = true;
    emit();
    return session;
  }

  function current() { return session; }
  function isReady() { return ready; }
  function available() { init(); return !originMismatch; }
  function siteUrl() { return PUBLIC_CONFIG.endpoint; }

  function displayName() {
    if (!session || !session.user) return "";
    const u = session.user;
    if (u.name) return u.name;
    if (u.email) return String(u.email).replace(/^(.{2}).*(@.*)$/, "$1***$2");
    if (u.phone) return String(u.phone).replace(/^(\d{3})\d{4}(\d{4})$/, "$1****$2");
    return "已登录";
  }

  /* ---------- 登录（邮箱验证码） ---------- */
  let pending = null;

  async function sendCode(email) {
    if (!init()) return { error: "云端服务未就绪，请刷新页面重试" };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return { error: "请输入正确的邮箱地址" };
    try {
      const sent = await cloud.auth.sendOtp({ email });
      if (sent.error) return { error: errText(sent.error) };
      pending = {
        email,
        verificationId: sent.data.verificationId,
        isExistingUser: sent.data.isExistingUser
      };
      return { ok: true };
    } catch (e) {
      return { error: errText(e) };
    }
  }

  async function verifyCode(email, token) {
    if (!init()) return { error: "云端服务未就绪，请刷新页面重试" };
    if (!pending || pending.email !== email) return { error: "请先获取验证码" };
    if (!/^\d{4,8}$/.test(String(token).trim())) return { error: "请输入邮件里的验证码" };
    try {
      const done = await cloud.auth.verifyOtp({
        email: pending.email,
        verificationId: pending.verificationId,
        isExistingUser: pending.isExistingUser,
        token: String(token).trim()
      });
      if (done.error) return { error: errText(done.error) };
      pending = null;
      session = done.data;
      emit();
      return { ok: true, user: done.data.user };
    } catch (e) {
      return { error: errText(e) };
    }
  }

  async function signOut() {
    try { await cloud.auth.signOut(); } catch (e) {}
    session = null;
    emit();
  }

  /* ---------- 行程 ---------- */
  function snapshot(state, plan) {
    return {
      title: `${plan.cityName} · ${plan.state.days} 天 ${plan.budget.nights} 晚`,
      destination: plan.cityName,
      days: plan.state.days,
      pax: plan.state.pax,
      budget_total: Math.round(plan.budget.total),
      summary: plan.meta.subline,
      payload: { state, meta: { headline: plan.meta.headline, subline: plan.meta.subline, total: plan.budget.total } }
    };
  }

  async function listTrips() {
    if (!session) return { error: "请先登录" };
    try {
      const { data, error } = await cloud.database
        .from("trips")
        .select("id,title,destination,days,pax,budget_total,summary,is_public,share_code,updated_at")
        .order("updated_at", { ascending: false })
        .limit(40);
      if (error) return { error: errText(error) };
      return { data: data || [] };
    } catch (e) { return { error: errText(e) }; }
  }

  async function saveTrip(state, plan, existingId) {
    if (!session) return { error: "请先登录" };
    const row = snapshot(state, plan);
    row.owner_name = (session.user && session.user.name) || null;
    try {
      if (existingId) {
        const { data, error } = await cloud.database
          .from("trips")
          .update({ ...row, updated_at: new Date().toISOString() })
          .eq("id", existingId)
          .select();
        if (error) return { error: errText(error) };
        if (!data || !data.length) return { error: "这条行程不在你的名下，无法更新" };
        return { data: data[0] };
      }
      const { data, error } = await cloud.database.from("trips").insert(row).select();
      if (error) return { error: errText(error) };
      return { data: data && data[0] };
    } catch (e) { return { error: errText(e) }; }
  }

  async function loadTrip(id) {
    if (!session) return { error: "请先登录" };
    try {
      const { data, error } = await cloud.database.from("trips").select("*").eq("id", id).maybeSingle();
      if (error) return { error: errText(error) };
      if (!data) return { error: "行程不存在或无权查看" };
      return { data };
    } catch (e) { return { error: errText(e) }; }
  }

  async function deleteTrip(id) {
    if (!session) return { error: "请先登录" };
    try {
      const { data, error } = await cloud.database.from("trips").delete().eq("id", id).select();
      if (error) return { error: errText(error) };
      if (!data || !data.length) return { error: "删除失败：这条记录不在你的名下" };
      return { ok: true };
    } catch (e) { return { error: errText(e) }; }
  }

  function makeCode() {
    const abc = "abcdefghjkmnpqrstuvwxyz23456789";
    let s = "";
    for (let i = 0; i < 10; i++) s += abc[Math.floor(Math.random() * abc.length)];
    return s;
  }

  async function shareTrip(id) {
    if (!session) return { error: "请先登录" };
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = makeCode();
      try {
        const { data, error } = await cloud.database
          .from("trips")
          .update({ share_code: code, is_public: true })
          .eq("id", id)
          .select();
        if (error) {
          if (error.code === "23505") continue;
          return { error: errText(error) };
        }
        if (!data || !data.length) return { error: "只有本人可以分享这条行程" };
        return { code };
      } catch (e) { return { error: errText(e) }; }
    }
    return { error: "生成分享码失败，请重试" };
  }

  /* 分享页：不要求登录，靠 is_public + share_code 读取 */
  async function getShared(code) {
    if (!init()) return { error: "云端服务未就绪" };
    try {
      const { data, error } = await cloud.database
        .from("trips")
        .select("id,title,destination,days,pax,budget_total,summary,payload,owner_name,updated_at")
        .eq("share_code", code)
        .eq("is_public", true)
        .maybeSingle();
      if (error) return { error: errText(error) };
      if (!data) return { error: "分享链接已失效或已被取消" };
      return { data };
    } catch (e) { return { error: errText(e) }; }
  }


  /* ---------- 模型能力 ---------- */
  const MODEL_PREFER = ["deepseek-v4.1-flash", "glm-5.3-flash", "hunyuan-chat"];

  async function models() {
    if (!init()) return [];
    try {
      const list = await cloud.llm.models.list();
      const usable = (list || []).filter(m => m && m.id && m.disabled !== true && m.enabled !== false);
      const ids = usable.map(m => m.id);
      const preferred = MODEL_PREFER.find(id => ids.includes(id));
      if (preferred) return [preferred, ...ids.filter(i => i !== preferred)];
      return ids;
    } catch (e) {
      return [];
    }
  }

  function chat(params) {
    if (!init()) throw new Error("云端服务未就绪");
    return cloud.llm.chat.completions.create(params);
  }

  /* ---------- 城市攻略包缓存 ---------- */
  async function getCityPack(key) {
    if (!init()) return { error: "云端服务未就绪" };
    try {
      const { data, error } = await cloud.database
        .from("city_packs")
        .select("payload")
        .eq("city_key", key)
        .maybeSingle();
      if (error) return { error: errText(error) };
      return { data: data ? data.payload : null };
    } catch (e) { return { error: errText(e) }; }
  }

  async function saveCityPack(key, pack) {
    if (!session) return { error: "需要登录" };
    try {
      const { error } = await cloud.database
        .from("city_packs")
        .insert({ city_key: key, name: pack.name, country: pack.country || "中国", payload: pack });
      if (error && error.code !== "23505") return { error: errText(error) };
      return { ok: true };
    } catch (e) { return { error: errText(e) }; }
  }

  window.TripCloud = {
    init, restore, onChange, current, isReady, displayName,
    sendCode, verifyCode, signOut,
    listTrips, saveTrip, loadTrip, deleteTrip, shareTrip, getShared,
    models, chat, errText, getCityPack, saveCityPack, available, siteUrl
  };
})();
