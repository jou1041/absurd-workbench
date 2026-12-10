/* 荒謬施工簿：Supabase 雲端同步
 * 本機永遠先存（離線也能記），登入後在背景跟 Supabase 對帳。
 * 規則：這台裝置改過、還沒上傳的筆記以這台為準；其他的以雲端為準。
 */
(() => {
  "use strict";
  const cfg = window.WORKBENCH_CONFIG || {};
  const app = window.__app;
  if (!app) return;
  const $ = app.$;
  const pill = $("#syncPill");

  if (!cfg.supabaseUrl || !cfg.supabaseKey) return; // 沒設定就維持純本機模式

  const SNAP_KEY = "absurd-workbench:synced:v1";
  let client = null, user = null, timer = null, running = false, again = false;

  // 上次跟雲端對齊時，每筆筆記的樣子
  let snap = loadSnap();
  function loadSnap() {
    try { return JSON.parse(localStorage.getItem(SNAP_KEY)) || { uid: null, notes: {}, games: null }; }
    catch (e) { return { uid: null, notes: {}, games: null }; }
  }
  function saveSnap() { try { localStorage.setItem(SNAP_KEY, JSON.stringify(snap)); } catch (e) {} }
  const sig = n => JSON.stringify([n.text, n.game, !!n.urgent, !!n.done, n.created, n.doneAt || null]);

  function setPill(s, text) { pill.hidden = false; pill.dataset.s = s; pill.textContent = text; }
  pill.onclick = () => $("#openSettings").click();

  function boot() {
    if (!window.supabase || !window.supabase.createClient) {
      setPill("err", "同步元件沒載入");
      return;
    }
    $("#syncSection").hidden = false;
    client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
    client.auth.onAuthStateChange((_e, session) => setUser(session ? session.user : null));
    client.auth.getSession().then(({ data }) => setUser(data.session ? data.session.user : null));
    window.__sync = { schedule };
    document.addEventListener("visibilitychange", () => { if (!document.hidden) syncNow(); });
    window.addEventListener("online", () => syncNow());
    setInterval(() => { if (!document.hidden) syncNow(); }, 60000);
  }

  function setUser(u) {
    const changed = (u && u.id) !== (user && user.id);
    user = u;
    $("#signedOut").hidden = !!u;
    $("#signedIn").hidden = !u;
    if (u) {
      $("#whoEmail").textContent = u.email || "";
      app.setStoreNote("已登入，筆記會同步到你的其他裝置。");
      if (snap.uid !== u.id) { snap = { uid: u.id, notes: {}, games: null }; saveSnap(); }
      if (changed) syncNow();
    } else {
      setPill("off", "未登入：只存在這台裝置");
      app.setStoreNote("還沒登入雲端同步，筆記只存在這台裝置。到右上角設定登入。");
    }
  }

  function schedule() {
    if (!user) return;
    clearTimeout(timer);
    setPill("busy", "等待同步");
    timer = setTimeout(syncNow, 700);
  }

  async function syncNow() {
    if (!user || !client) return;
    if (running) { again = true; return; }
    running = true; again = false;
    if (!navigator.onLine) { setPill("err", "離線中，連上網路後同步"); running = false; return; }
    setPill("busy", "同步中");
    try {
      await push();
      await pull();
      setPill("ok", "已同步");
    } catch (err) {
      console.warn("[sync]", err);
      setPill("err", navigator.onLine ? "同步失敗，稍後重試" : "離線中，連上網路後同步");
    } finally {
      running = false;
      if (again) syncNow();
    }
  }

  async function push() {
    const st = app.state, now = Date.now(), uid = user.id;
    const rows = [];
    const ids = new Set();
    for (const n of st.notes) {
      ids.add(n.id);
      const s = sig(n);
      if (snap.notes[n.id] !== s) rows.push({ row: {
        user_id: uid, id: n.id, text: n.text, game: n.game, urgent: !!n.urgent, done: !!n.done,
        created: n.created, done_at: n.doneAt || null, updated: now, deleted: false }, sig: s, id: n.id });
    }
    for (const id of Object.keys(snap.notes)) {
      if (!ids.has(id)) rows.push({ row: {
        user_id: uid, id, text: "", game: "", urgent: false, done: false,
        created: 0, done_at: null, updated: now, deleted: true }, sig: null, id });
    }
    if (rows.length) {
      const { error } = await client.from("notes").upsert(rows.map(r => r.row), { onConflict: "user_id,id" });
      if (error) throw error;
      for (const r of rows) { if (r.sig === null) delete snap.notes[r.id]; else snap.notes[r.id] = r.sig; }
      saveSnap();
    }
    const g = JSON.stringify(st.games);
    if (snap.games !== null && snap.games !== g) {
      const { error } = await client.from("games").upsert({ user_id: uid, list: st.games, updated: now }, { onConflict: "user_id" });
      if (error) throw error;
      snap.games = g; saveSnap();
    }
  }

  async function pull() {
    const uid = user.id;
    const [nr, gr] = await Promise.all([
      client.from("notes").select("id,text,game,urgent,done,created,done_at,deleted").eq("user_id", uid),
      client.from("games").select("list").eq("user_id", uid).maybeSingle()
    ]);
    if (nr.error) throw nr.error;
    if (gr.error) throw gr.error;

    const st = app.state;
    const local = new Map(st.notes.map(n => [n.id, n]));
    const dirty = id => { const n = local.get(id); return n && snap.notes[id] !== sig(n); };
    const out = new Map(local);
    let changed = false;

    for (const r of nr.data) {
      if (dirty(r.id)) continue;               // 這台有還沒上傳的改動，保留這台的
      if (r.deleted) {
        if (out.delete(r.id)) changed = true;
        delete snap.notes[r.id];
        continue;
      }
      const n = { id: r.id, text: r.text, game: r.game, urgent: r.urgent, done: r.done, created: Number(r.created), doneAt: r.done_at ? Number(r.done_at) : null };
      const s = sig(n);
      const cur = local.get(r.id);
      if (!cur || sig(cur) !== s) { out.set(r.id, n); changed = true; }
      snap.notes[r.id] = s;
    }

    // 遊戲清單：第一次登入時合併；之後這台沒改就聽雲端的
    let games = st.games;
    const localG = JSON.stringify(st.games);
    if (gr.data && Array.isArray(gr.data.list)) {
      if (snap.games === null) {
        games = [...new Set([...gr.data.list, ...st.games])];
        snap.games = JSON.stringify(gr.data.list);   // 讓 push 把合併結果送上去
      } else if (snap.games === localG) {
        games = gr.data.list.length ? gr.data.list : st.games;
        snap.games = JSON.stringify(games);
      }
    } else if (snap.games === null) {
      snap.games = "[]";                             // 雲端還沒有，下次 push 會建立
    }
    if (JSON.stringify(games) !== localG) changed = true;
    saveSnap();

    if (changed) {
      app.replace({ notes: [...out.values()], games });
    }
    if (JSON.stringify(games) !== snap.games) schedule();
  }

  // ---------- 登入表單 ----------
  let mode = "in";
  $("#authForm").querySelectorAll("button[type=submit]").forEach(b => b.addEventListener("click", () => { mode = b.dataset.mode; }));
  $("#authForm").addEventListener("submit", async e => {
    e.preventDefault();
    const msg = $("#authMsg"); msg.className = "msg"; msg.textContent = mode === "in" ? "登入中…" : "建立帳號中…";
    const email = $("#email").value.trim(), password = $("#pw").value;
    try {
      if (mode === "in") {
        const { error } = await client.auth.signInWithPassword({ email, password });
        if (error) throw error;
        msg.textContent = ""; app.toast("登入了，開始同步");
      } else {
        const { data, error } = await client.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } });
        if (error) throw error;
        if (data.session) { msg.textContent = ""; app.toast("帳號建立好了，開始同步"); }
        else msg.textContent = "確認信寄出了。打開信裡的連結，回到這裡按「登入」。";
      }
      $("#pw").value = "";
    } catch (err) {
      msg.className = "msg err";
      const t = (err && err.message) || "";
      msg.textContent =
        /Invalid login/i.test(t) ? "Email 或密碼不對。" :
        /not confirmed/i.test(t) ? "這個 Email 還沒確認，請先點確認信裡的連結。" :
        /already registered/i.test(t) ? "這個 Email 已經有帳號了，請按「登入」。" :
        /Password/i.test(t) ? "密碼至少要 6 個字。" :
        /Failed to fetch|NetworkError|Load failed/i.test(t) ? "連不到同步伺服器。請確認網路，或暫時關掉擋廣告、翻譯類的擴充功能，再試一次。" :
        /rate limit|429/i.test(t) ? "嘗試太多次了，請等幾分鐘再試。" :
        "沒成功：" + t;
    }
  });
  $("#signOut").onclick = async () => {
    await client.auth.signOut();
    snap = { uid: null, notes: {}, games: null }; saveSnap();
    app.toast("已登出。筆記還留在這台裝置上。");
  };
  $("#syncNow").onclick = () => syncNow();

  if (document.readyState === "complete") boot(); else window.addEventListener("load", boot);
})();
