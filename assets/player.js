/* ============================================================
   播放器页：mGBA 内核 + 自建加速/存档/金手指面板
   ------------------------------------------------------------
   支持「同一页面内切换游戏」：
   - 每次切换都是一条带序号(seq)的加载流水线：解析清单 → 准备 ROM
     （下载/解压）→ 提交 → 拆旧会话 → 重启 EJS。
   - 连续点多个游戏时，只有最后一次（seq 最新）能提交；旧流水线的
     下载结果会被丢弃、blob URL 会被释放、fetch 会被 AbortController 中止。
   - 存档键一律是 state:<game.id>:<slot>；快速存档占 "q" 槽。
   - 每个会话有自己的定时器集合与 blob URL 集合，切换时统一清理。
   ============================================================ */
(function () {
  const CFG = window.SITE_CONFIG || {};
  const P = CFG.player || {};
  const SPEEDS = [1, 2, 4, 8, 0];          // 0 = 不限速
  const SLOTS = [1, 2, 3, 4, 5];
  const QUICK_KEY = "q";                   // 快速存档单独占一个槽位（和 EJS 自带快捷键 1/2 打通）
  const TURBO_HOLD = 4;                    // 按住 Shift 时的临时倍率
  const MANIFEST_URL = "roms/games.json";

  let game = null;        // 当前「已提交」的游戏信息；所有存档 key / 面板都以它为准
  let attemptSeq = 0;     // 加载流水线序号：每次 switchTo +1，只有最新一条能提交
  let activeSession = null;   // 当前已提交的模拟器会话 { seq, gameId, timers, blobUrls, ready, ejs }
  let manifestCache = null;   // 最近一次成功拉到的游戏清单
  let manifestInflight = null;

  let started = false;    // 当前会话的内核是否已回调 start
  const DEFAULT_SPEED = typeof P.defaultSpeed === "number" ? P.defaultSpeed : 1;
  const DEFAULT_SIZE = typeof P.defaultSize === "number" ? P.defaultSize : 3;
  const REMEMBER = P.rememberChoices !== false;
  let speed = DEFAULT_SPEED;
  let turboOn = false;
  let lastSpeedBeforeTurbo = speed;
  let speedTimer = null;
  let cheatsOn = [];      // 当前游戏的金手指勾选（按该游戏 cheats 数组的索引）
  let currentScale = DEFAULT_SIZE;  // 0 = 适应宽度，1~5 = 整数倍

  let slotRenderToken = 0;     // 槽位列表异步渲染的代际令牌，防止旧渲染覆盖新游戏
  let switchListToken = 0;     // 切换列表渲染的代际令牌
  let lastError = "";
  const bootLog = [];          // 仅用于自检 / 自动化验收

  const pendingAttempts = new Set();

  /* ---------------- 默认键位 ----------------
     A = A键    B = S键    L = Q     R = W    选择 = D    开始 = F
     数值这里是「键名」，EmulatorJS 会在 setupKeys() 里转成 keyCode。
     方向键沿用默认（十字键）。
     玩家可在模拟器自带的「设置 → 控制」里改，改完会存进浏览器，下次自动沿用。
  */
  const DEFAULT_CONTROLS = {
    0: {
      0:  { value: "s",           value2: "BUTTON_2" },              // B
      1:  { value: "",            value2: "BUTTON_4" },              // GBA 用不到，留空免得和 B 抢 S 键
      2:  { value: "d",           value2: "SELECT" },                // Select
      3:  { value: "f",           value2: "START" },                 // Start
      4:  { value: "up arrow",    value2: "DPAD_UP" },
      5:  { value: "down arrow",  value2: "DPAD_DOWN" },
      6:  { value: "left arrow",  value2: "DPAD_LEFT" },
      7:  { value: "right arrow", value2: "DPAD_RIGHT" },
      8:  { value: "a",           value2: "BUTTON_1" },              // A
      9:  { value: "a",           value2: "BUTTON_3" },
      10: { value: "q",           value2: "LEFT_TOP_SHOULDER" },     // L
      11: { value: "w",           value2: "RIGHT_TOP_SHOULDER" },    // R
      12: { value: "tab",         value2: "LEFT_BOTTOM_SHOULDER" },
      13: { value: "r",           value2: "RIGHT_BOTTOM_SHOULDER" },
      14: { value: "",            value2: "LEFT_STICK" },
      15: { value: "",            value2: "RIGHT_STICK" },
      16: { value: "h",           value2: "LEFT_STICK_X:+1" },
      17: { value: "f",           value2: "LEFT_STICK_X:-1" },
      18: { value: "g",           value2: "LEFT_STICK_Y:+1" },
      19: { value: "t",           value2: "LEFT_STICK_Y:-1" },
      20: { value: "l",           value2: "RIGHT_STICK_X:+1" },
      21: { value: "j",           value2: "RIGHT_STICK_X:-1" },
      22: { value: "k",           value2: "RIGHT_STICK_Y:+1" },
      23: { value: "i",           value2: "RIGHT_STICK_Y:-1" },
      24: { value: "1" }, 25: { value: "2" }, 26: { value: "3" },
      27: {}, 28: {}, 29: {}
    },
    1: {}, 2: {}, 3: {}
  };

  /* ---------------- 工具 ---------------- */
  function ejs() {
    // 优先用当前会话启动时记下的实例：旧一代 loader 迟到构造的实例
    // 可能已经覆盖 window.EJS_emulator，不能让它接管当前会话的调用。
    if (activeSession && activeSession.ejs) return activeSession.ejs;
    return window.EJS_emulator;
  }
  function gm() { return ejs() && ejs().gameManager; }

  function downloadBlob(data, filename, type) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: type || "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function pickFile(accept) {
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = accept || "";
      input.onchange = () => resolve(input.files[0] || null);
      input.click();
    });
  }

  function stateKeyFor(gameId, slot) { return "state:" + gameId + ":" + slot; }
  function stateKey(slot) { return stateKeyFor(game ? game.id : "none", slot); }

  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  function isAbortError(err) {
    return !!err && (err.name === "AbortError" || /aborted/i.test(String(err.message || "")));
  }

  /* ---------------- 游戏清单 ---------------- */
  function loadManifest(force) {
    if (!force && manifestCache) return Promise.resolve(manifestCache);
    if (!force && manifestInflight) return manifestInflight;
    manifestInflight = (async () => {
      const res = await fetch(MANIFEST_URL, { cache: "no-cache" });
      if (!res.ok) throw new Error("游戏清单加载失败（HTTP " + res.status + "）");
      const data = await res.json();
      const list = Array.isArray(data.games) ? data.games : [];
      manifestCache = list;
      return list;
    })();
    manifestInflight.catch(() => { manifestInflight = null; });
    return manifestInflight;
  }

  function descriptorFromManifest(g) {
    return {
      id: g.slug,
      title: g.title,
      romUrl: g.rom,
      cheats: g.cheats || [],
      saves: g.saves || [],
      shots: g.shots || [],
      cover: g.cover || "",
      desc: g.desc || "",
      tags: g.tags || [],
      size: g.size,
      isLocal: false
    };
  }

  // 把各种入参（URL 参数 / API 调用 / 列表点击）归一化成切换目标
  function normalizeTarget(t) {
    if (!t) return { mode: "default" };
    if (typeof t === "string") {
      if (t.indexOf("local:") === 0) return { mode: "local", key: t.slice(6) };
      return { mode: "slug", slug: t };
    }
    if (t.mode === "slug" || t.mode === "local" || t.mode === "default") return t;
    if (typeof t.slug === "string") return { mode: "slug", slug: t.slug };
    if (typeof t.local === "string") return { mode: "local", key: t.local };
    if (typeof t.key === "string" && t.local) return { mode: "local", key: t.key };
    return { mode: "default" };
  }

  function targetFromLocation() {
    const params = new URLSearchParams(location.search);
    const localKey = params.get("local");
    if (localKey) return { mode: "local", key: localKey };
    const slug = params.get("g");
    if (slug) return { mode: "slug", slug: slug };
    return { mode: "default" };   // 没带参数：玩清单第一款（保留旧行为）
  }

  /* 解析目标游戏信息。切换是严格的：slug 不在清单里 / 本地 ROM 记录已被清理
     都直接抛错，由调用方给出可见错误，且不会动当前正在玩的会话。 */
  async function resolveTarget(target, attempt) {
    if (target.mode === "local") {
      const rec = await Store.get("roms", target.key);
      if (!rec || !rec.blob) {
        throw new Error("本地游戏不存在，可能已被清理（" + target.key +
          "）。请回到游戏库重新导入，或在切换列表里选一款在线游戏。");
      }
      const url = URL.createObjectURL(rec.blob);
      attempt.blobUrls.add(url);
      return {
        id: "local-" + target.key,
        title: rec.name || "本地游戏",
        romUrl: url,
        cheats: [],
        saves: [],
        shots: [],
        cover: "",
        desc: "",
        tags: [],
        isLocal: true,
        localKey: target.key,
        size: rec.size
      };
    }

    // 每次切换都重新拉清单、重新解析游戏信息（games.json 可能刚更新过）
    const list = await loadManifest(true);
    if (target.mode === "default") {
      const g = list[0];
      if (!g) throw new Error("游戏清单里还没有可玩的游戏");
      return descriptorFromManifest(g);
    }
    const g = list.find((x) => x.slug === target.slug);
    if (!g) throw new Error("清单里没有这个游戏（slug：" + target.slug + "），可能已下线或链接有误");
    return descriptorFromManifest(g);
  }

  /* ---------------- 游戏文件：下载 + 解压 ----------------
     站点上的游戏文件是 gzip 压缩后存放的。原因：Cloudflare Pages 单个文件上限 25 MiB，
     而 GBA 游戏本身有 32 MiB，不压缩根本传不上去。
     压缩后 8～19 MiB，访客这边在浏览器里解压，不需要装任何软件。
     进度/状态通过 attempt.report 回传（首屏写 #game 里的 loading，
     页内切换写到切换弹窗的状态行），不再直接清空 #game —— 切换准备期间
     旧模拟器还在 #game 里跑，不能把它的 DOM 冲掉。 */
  async function prepareRom(desc, attempt) {
    const raw = desc.romUrl || "";
    if (!/\.gz$/i.test(raw)) return;   // 本地导入的原始文件 / 非 gz 地址，直接交给内核
    if (typeof DecompressionStream !== "function") {
      throw new Error("浏览器版本过旧，无法在线解压游戏文件。请更新到较新的 Chrome / Edge / Firefox / Safari 再试。");
    }

    attempt.report("正在下载游戏文件…");
    const res = await fetch(raw, { cache: "no-cache", signal: attempt.ac.signal });
    if (!res.ok) throw new Error("游戏文件下载失败（HTTP " + res.status + "）");

    const total = Number(res.headers.get("content-length")) || 0;
    let buf;
    if (res.body && total) {
      // 边下边报进度：手机网速下这几 MiB 还是等得有点久的
      const reader = res.body.getReader();
      const chunks = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        got += value.length;
        attempt.report("正在下载游戏文件… " + Math.round((got / total) * 100) + "%");
      }
      buf = new Uint8Array(got);
      let off = 0;
      chunks.forEach((c) => { buf.set(c, off); off += c.length; });
    } else {
      buf = new Uint8Array(await res.arrayBuffer());
    }

    // 万一托管平台自己把 .gz 解开了（返回的已不是 gzip 数据），这里两种情况都能用；
    // 但数据声称是 gzip 却残缺/损坏时，DecompressionStream 会抛错
    // （Chrome 里常是笼统的 "Failed to fetch"），包一层可读的中文错误再往上抛，
    // 由切换流程显示在错误条里，不能让页面卡在「正在解压」。
    if (buf[0] === 0x1f && buf[1] === 0x8b) {
      attempt.report("正在解压游戏文件…");
      try {
        const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
        buf = new Uint8Array(await new Response(stream).arrayBuffer());
      } catch (e) {
        throw new Error("游戏文件解压失败，ROM 可能已损坏或下载不完整" +
          (e && e.message ? "（" + e.message + "）" : ""));
      }
      if (!buf.length) throw new Error("解压后的游戏文件是空的，ROM 可能已损坏");
    }

    const url = URL.createObjectURL(new Blob([buf], { type: "application/octet-stream" }));
    attempt.blobUrls.add(url);
    desc.romUrl = url;
  }

  /* ---------------- 加载流水线：序号 + 作废 + 提交 ---------------- */
  function switchTo(target, opts) {
    target = normalizeTarget(target);
    opts = opts || {};
    const attempt = {
      seq: ++attemptSeq,
      target: target,
      initial: !!opts.initial,
      ac: new AbortController(),
      blobUrls: new Set(),
      uiStatus: typeof opts.onStatus === "function" ? opts.onStatus : null,
      done: false,
      session: null
    };
    // 新选择发起时，把所有更早、还没提交的流水线中止掉。
    // 它们即使之后才拿到结果，也会因为 seq 过期而被丢弃。
    pendingAttempts.forEach((a) => {
      if (a.seq < attempt.seq && !a.done) { try { a.ac.abort(); } catch (e) {} }
    });
    pendingAttempts.add(attempt);
    attempt.report = (text) => {
      if (attempt.seq === attemptSeq && attempt.uiStatus) {
        try { attempt.uiStatus(text); } catch (e) {}
      }
    };

    const promise = runSwitch(attempt).finally(() => {
      attempt.done = true;
      pendingAttempts.delete(attempt);
    });
    attempt.promise = promise;
    return promise;
  }

  async function runSwitch(attempt) {
    const latest = () => attempt.seq === attemptSeq;
    try {
      const desc = await resolveTarget(attempt.target, attempt);
      if (!latest()) { discardAttempt(attempt); return; }

      await prepareRom(desc, attempt);
      if (!latest()) { discardAttempt(attempt); return; }

      const session = commitGame(attempt, desc);
      attempt.session = session;
    } catch (err) {
      // 被更新的选择取代 / fetch 被中止：静默丢弃这条旧流水线的一切产物
      if (!latest() || attempt.ac.signal.aborted || isAbortError(err)) {
        discardAttempt(attempt);
        return;
      }
      handleSwitchFailure(attempt, err);
    }
  }

  // 过期流水线的收尾：释放它创建的、从未交给模拟器的 blob URL
  function discardAttempt(attempt) {
    attempt.blobUrls.forEach((u) => { try { URL.revokeObjectURL(u); } catch (e) {} });
    attempt.blobUrls.clear();
  }

  function handleSwitchFailure(attempt, err) {
    const msg = (err && err.message) ? err.message : String(err || "未知错误");
    lastError = msg;
    showError(msg);
    // 首屏失败、或当前还没有任何已提交的会话时，把 #game 里残留的
    // 「正在下载/解压」进度换成失败提示，不能让画面看起来还在加载。
    // 若已有旧游戏在跑（页内切换失败），#game 里是旧内核的画面，不能动。
    if (attempt.initial || !activeSession) {
      setRomStatus("游戏没能准备好：" + msg + "。可以点工具栏的「🔄 切换游戏」选另一款。");
    } else {
      showSwitchError(msg);
      setSwitchStatus("这次切换没有完成，当前游戏仍可继续玩；也可以再选一款。", true);
      toast("切换失败：" + msg);
    }
  }

  /* ---------------- 会话拆建 ---------------- */
  function makeSession(seq, gameId, blobUrls) {
    return { seq: seq, gameId: gameId, timers: new Set(), blobUrls: blobUrls, ready: false, ejs: null };
  }

  // 用一个全新的 #game 节点替换旧节点：
  // 旧节点上的 EJS keydown/keyup/mousedown 监听随节点一起被丢弃，
  // 新内核的 setElements() 会 querySelector 到这个新节点。
  function resetGameElement() {
    const oldEl = document.getElementById("game");
    if (oldEl && oldEl.parentNode) {
      const fresh = document.createElement("div");
      fresh.id = "game";
      fresh.tabIndex = -1;
      oldEl.parentNode.replaceChild(fresh, oldEl);
    }
  }

  function teardownSession(old) {
    if (!old) return;
    old.timers.forEach((id) => { try { clearTimeout(id); clearInterval(id); } catch (e) {} });
    old.timers.clear();
    if (speedTimer) { clearTimeout(speedTimer); speedTimer = null; }

    // EmulatorJS 4.2.3 没有提供 destroy()，这里逐个尝试公开的停止/暂停接口；
    // 真正彻底的监听清理靠 commit 时替换 #game 节点（EJS 的按键监听就绑在 #game 上）。
    try { const app = old.ejs || window.EJS_emulator; if (app && typeof app.pause === "function") app.pause(); } catch (e) {}
    try { const g = old.ejs && old.ejs.gameManager; if (g) { if (typeof g.pause === "function") g.pause(); if (typeof g.stop === "function") g.stop(); } } catch (e) {}

    // 旧实例被搬进抽屉的菜单随抽屉一起清掉，避免新旧菜单/监听器叠在一起
    const dock = $("#ejs-dock");
    if (dock) { dock.innerHTML = ""; dock.hidden = true; }
    const menuBtn = $("[data-ejs-menu]");
    if (menuBtn) menuBtn.classList.remove("on");

    // 移除我们注入过的旧 loader <script> 标签（已执行的不受影响，只是清理 DOM）
    $$("script[data-gba-loader]").forEach((el) => el.remove());

    document.body.classList.remove("has-vpad", "playing");

    old.blobUrls.forEach((u) => { try { URL.revokeObjectURL(u); } catch (e) {} });
    old.blobUrls.clear();

    try { window.EJS_emulator = null; } catch (e) {}
  }

  /* 提交一条流水线：拆旧会话 → 换当前游戏状态 → 所有面板按新游戏重对齐 → 重启 */
  function commitGame(attempt, desc) {
    teardownSession(activeSession);
    // 无论是不是首次进入，都给新内核一个干净的 #game 节点
    // （首次进入时里面可能还留着「正在下载/解压」的提示文字）
    resetGameElement();

    game = desc;
    started = false;
    turboOn = false;
    cheatsOn = loadCheatSelection(desc.id);
    resetPreferencesForGame(desc.id);

    const session = makeSession(attempt.seq, desc.id, attempt.blobUrls);
    activeSession = session;

    // 切换时把所有弹窗收掉，避免旧游戏的槽位/金手指面板残留在新游戏上
    closeAllModals();
    hideError();
    clearSwitchError();
    // 切换弹窗随提交关闭，状态行复位（进度文案在准备阶段由 requestSwitch 写入）
    setSwitchStatus(null);
    setRomStatus("正在启动模拟器内核…");

    renderGameChrome(desc);
    syncSpeedButtons();
    syncSizeButtons();
    applyScale(currentScale, false);
    renderSlots();
    renderCheats();
    renderPresetSaves();
    writeUrl(desc);

    bootEmulator(desc, session);
    bootLog.push({ seq: session.seq, gameId: desc.id, gameUrl: desc.romUrl,
                   cheats: (desc.cheats || []).length, at: Date.now() });
    return session;
  }

  /* ---------------- 页面标题 / 简介 / 截图等 chrome ---------------- */
  function renderGameChrome(desc) {
    document.title = desc.title + " 在线玩 - " + (CFG.name || "GBA 在线玩");
    const bc = $("#game-title");
    if (bc) bc.textContent = desc.title;
    const h = $("#game-title-h");
    if (h) h.textContent = desc.title;
    const meta = $("#game-meta");
    if (meta) {
      meta.textContent = (desc.size ? formatBytes(desc.size) + " · " : "") +
        (desc.isLocal ? "本地游戏" : "mGBA 内核");
    }
    const d = $("#game-desc");
    if (d) d.textContent = desc.desc || "";
    const tags = $("#game-tags");
    if (tags) {
      tags.innerHTML = (desc.tags || []).map((t) =>
        '<span class="tag">' + escapeHtml(t) + "</span>").join("");
    }
    const shots = $("#shots");
    if (shots) {
      const list = desc.shots || [];
      const section = shots.closest("section");
      if (list.length) {
        if (section) section.style.display = "";
        shots.innerHTML = list.map((s) =>
          '<img src="' + escapeHtml(s) + '" alt="' + escapeHtml(desc.title) + ' 截图" loading="lazy" ' +
          'style="width:100%;border-radius:10px;border:1px solid var(--line);image-rendering:pixelated">'
        ).join("");
      } else {
        shots.innerHTML = "";
        if (section) section.style.display = "none";
      }
    }
  }

  // 切换后把地址栏查询同步成当前游戏（不刷新页面），刷新/分享都仍是这款
  function writeUrl(desc) {
    try {
      const q = desc.isLocal && desc.localKey
        ? "?local=" + encodeURIComponent(desc.localKey)
        : "?g=" + encodeURIComponent(desc.id);
      history.replaceState(null, "", q);
    } catch (e) { /* 某些环境禁止改 history，忽略 */ }
  }

  /* ---------------- 每游戏独立的倍速 / 画面档位记忆 ----------------
     旧版本只存全局 gba-speed / gba-size。切换游戏后这里按游戏 id 取自己的
     选择；该游戏第一次玩时回退到全局旧值（也就是玩家上次的通用选择），
     玩家在新游戏上改档位时同时写回全局，作为之后新游戏的默认值。 */
  function prefKey(kind, gid) { return "gba-" + kind + ":" + gid; }

  function loadChoice(kind, gid, fallback) {
    try {
      if (REMEMBER) {
        const per = localStorage.getItem(prefKey(kind, gid));
        if (per !== null && per !== "" && !isNaN(Number(per))) return Number(per);
        const global = localStorage.getItem("gba-" + kind);
        if (global !== null && global !== "" && !isNaN(Number(global))) return Number(global);
      }
    } catch (e) {}
    return fallback;
  }

  function saveChoice(kind, gid, value) {
    try {
      localStorage.setItem(prefKey(kind, gid), String(value));
      localStorage.setItem("gba-" + kind, String(value));
    } catch (e) {}
  }

  function resetPreferencesForGame(gid) {
    speed = loadChoice("speed", gid, DEFAULT_SPEED);
    lastSpeedBeforeTurbo = speed;
    currentScale = loadChoice("size", gid, DEFAULT_SIZE);
  }

  function loadCheatSelection(gid) {
    // 返回稀疏布尔数组：cheatsOn[i] 表示第 i 条金手指是否勾选
    const map = [];
    try {
      const raw = localStorage.getItem("gba-cheats:" + gid);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) arr.forEach((i) => { if (Number.isInteger(i) && i >= 0) map[i] = true; });
      }
    } catch (e) {}
    return map;
  }
  function persistCheatSelection() {
    if (!game) return;
    const indices = [];
    cheatsOn.forEach((v, i) => { if (v) indices.push(i); });
    saveCheatSelection(game.id, indices);
  }
  function saveCheatSelection(gid, arr) {
    try { localStorage.setItem("gba-cheats:" + gid, JSON.stringify(arr)); } catch (e) {}
  }

  /* ---------------- 错误 / 状态条 ---------------- */
  function showError(msg) {
    lastError = msg || lastError;
    const box = $("#player-error");
    if (!box) { alert(msg); return; }
    box.style.display = "";
    box.innerHTML = '<div class="notice warn"><p><strong>启动失败：</strong>' +
      escapeHtml(msg) + "</p></div>";
  }

  function hideError() {
    const box = $("#player-error");
    if (!box) return;
    box.style.display = "none";
    box.innerHTML = "";
  }

  function setSwitchStatus(text, isError) {
    const box = $("#switch-status");
    const txt = $("#switch-status-text");
    if (!box || !txt) return;
    if (text === null || text === "") { box.hidden = true; txt.textContent = ""; box.classList.remove("is-error"); return; }
    box.hidden = false;
    txt.textContent = text;
    box.classList.toggle("is-error", !!isError);
  }

  function showSwitchError(msg) {
    const box = $("#switch-error");
    if (!box) return;
    box.hidden = false;
    box.innerHTML = "<p>" + escapeHtml(msg) + "</p>";
  }
  function clearSwitchError() {
    const box = $("#switch-error");
    if (!box) return;
    box.hidden = true;
    box.innerHTML = "";
  }

  /* ---------------- 切换游戏弹窗 ---------------- */
  function switchRowHtml(g, currentId) {
    const cur = g.slug === currentId;
    const cover = g.cover
      ? '<img class="switch-cover" src="' + escapeHtml(g.cover) + '" alt="" loading="lazy">'
      : '<div class="switch-cover-ph">🎮</div>';
    const sub = [g.short || "", (g.tags || []).slice(0, 3).join(" / "),
      (g.cheats && g.cheats.length) ? "金手指 ×" + g.cheats.length : ""]
      .filter(Boolean).join(" · ");
    return '<button type="button" class="switch-row' + (cur ? " is-current" : "") + '"' +
      (cur ? ' aria-current="true" disabled' : "") +
      ' data-switch-slug="' + escapeHtml(g.slug) + '">' + cover +
      '<span class="switch-info"><span class="switch-title">' + escapeHtml(g.title) +
        (cur ? '<span class="switch-current-badge">当前游戏</span>' : "") +
      '</span><span class="switch-sub">' + escapeHtml(sub) + "</span></span>" +
      (cur ? '<span class="switch-go">正在玩</span>'
           : '<span class="switch-go btn btn-sm btn-primary">切换</span>') +
      "</button>";
  }

  function localRowHtml(item, currentId) {
    const gid = "local-" + item.key;
    const cur = gid === currentId;
    return '<button type="button" class="switch-row' + (cur ? " is-current" : "") + '"' +
      (cur ? ' aria-current="true" disabled' : "") +
      ' data-switch-local="' + escapeHtml(item.key) + '">' +
      '<div class="switch-cover-ph">💾</div>' +
      '<span class="switch-info"><span class="switch-title">' + escapeHtml(item.name || "本地游戏") +
        (cur ? '<span class="switch-current-badge">当前游戏</span>' : '<span class="tag">本机</span>') +
      '</span><span class="switch-sub">保存在本浏览器的 ROM' +
        (item.size ? " · " + formatBytes(item.size) : "") + "</span></span>" +
      (cur ? '<span class="switch-go">正在玩</span>'
           : '<span class="switch-go btn btn-sm btn-ghost">切换</span>') +
      "</button>";
  }

  async function renderSwitchList(force) {
    const box = $("#switch-list");
    if (!box) return;
    const token = ++switchListToken;
    if (force || !manifestCache) {
      box.innerHTML = '<div class="loading"><span class="spinner"></span>正在读取游戏清单…</div>';
    }

    let list = manifestCache || [];
    let loadError = null;
    try { list = await loadManifest(!!force); } catch (e) { loadError = e; }

    let locals = [];
    try {
      const keys = await Store.keys("roms");
      for (const k of keys) {
        const v = await Store.get("roms", k);
        if (v) locals.push({ key: k, name: v.name, size: v.size, addedAt: v.addedAt });
      }
      locals.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    } catch (e) { /* IndexedDB 不可用时只列清单游戏 */ }

    if (token !== switchListToken) return;   // 已有更新的一次渲染

    const curId = game ? game.id : null;
    if (loadError && !list.length) {
      box.innerHTML = '<div class="switch-empty">游戏清单加载失败：' + escapeHtml(loadError.message) +
        '<br><button class="btn btn-sm" id="switch-retry" type="button" style="margin-top:10px">重试</button></div>';
      const retry = $("#switch-retry", box);
      if (retry) retry.onclick = () => renderSwitchList(true);
      return;
    }

    let html = '<div class="switch-section-title">游戏库 · ' + list.length + " 款</div>";
    html += list.map((g) => switchRowHtml(g, curId)).join("");
    if (locals.length) {
      html += '<div class="switch-section-title">本机导入 · ' + locals.length + " 个</div>";
      html += locals.map((l) => localRowHtml(l, curId)).join("");
    }
    if (!list.length && !locals.length) {
      html += '<div class="switch-empty">清单里还没有游戏，先在首页导入一个 .gba 文件吧。</div>';
    }
    box.innerHTML = html;
  }

  function openSwitchModal() {
    clearSwitchError();
    // 上次切换成功后状态行会被收起；这里再兜底重置，避免残留「正在启动」转圈
    setSwitchStatus(null);
    renderSwitchList(false);
  }

  function requestSwitch(target) {
    clearSwitchError();
    setSwitchStatus("正在准备切换…");
    switchTo(target, {
      onStatus: (text) => setSwitchStatus(text)
    });
  }

  function initSwitcher() {
    const box = $("#switch-list");
    if (box) {
      // 事件委托：列表每次重绘都不用重新绑
      box.addEventListener("click", (e) => {
        if (!e.target.closest) return;
        const slugEl = e.target.closest("[data-switch-slug]");
        const localEl = e.target.closest("[data-switch-local]");
        if (slugEl && !slugEl.disabled) {
          requestSwitch({ mode: "slug", slug: slugEl.dataset.switchSlug });
        } else if (localEl && !localEl.disabled) {
          requestSwitch({ mode: "local", key: localEl.dataset.switchLocal });
        }
      });
    }
    const refresh = $("#btn-switch-refresh");
    if (refresh) refresh.addEventListener("click", () => renderSwitchList(true));
  }

  /* ---------------- 模拟器启动 ---------------- */
  function bootEmulator(desc, session) {
    const opts = {
      fastForward: "disabled",
      "ff-ratio": speed === 0 ? "unlimited" : String(speed > 1 ? speed : 4),
      "save-state-slot": "1",
      "save-state-location": "browser",
      "save-save-interval": String(P.saveInterval || 30),
      rewindEnabled: "disabled",
      "rewind-granularity": String(P.rewindGranularity || 600),
      shader: "disabled",
      fps: "disabled",
      vsync: "enabled",
      "virtual-gamepad": "enabled"
      // 注意：不要设置 keyboardInput / altKeyboardInput。
      // EmulatorJS 里 keyboardInput="enabled" 表示「交给核心自己处理按键」，
      // 而 mGBA 核心并不接管，结果是键盘完全失灵。
    };

    window.EJS_player = "#game";
    window.EJS_core = "gba";
    window.EJS_gameUrl = desc.romUrl;
    window.EJS_gameName = desc.id;              // 供浏览器存档做 key（与我们的 state key 同 id）
    window.EJS_pathtodata = "data/";
    window.EJS_language = "zh-CN";
    window.EJS_startOnLoaded = true;
    window.EJS_volume = 0.6;
    window.EJS_color = "#3ddc84";
    window.EJS_defaultOptions = opts;
    window.EJS_cheats = (desc.cheats || []).map((c) => [c[0], c[1]]);
    window.EJS_defaultControls = DEFAULT_CONTROLS;   // 默认键位
    window.EJS_Buttons = {
      netplay: false,
      screenRecord: false,
      cacheManager: false,
      diskButton: false
    };

    if (CFG.ads && CFG.ads.enabled && CFG.ads.preRoll && CFG.ads.preRoll.enabled && CFG.ads.preRoll.url) {
      window.EJS_AdUrl = CFG.ads.preRoll.url;
      window.EJS_AdSize = CFG.ads.preRoll.size || ["300px", "250px"];
      window.EJS_AdMode = 0;
      window.EJS_AdTimer = typeof CFG.ads.preRoll.timer === "number" ? CFG.ads.preRoll.timer : 8000;
    }

    // 每次启动都换一个闭包，捕获本次会话；旧 loader 迟到的 start 回调
    // 因为 activeSession 已不是它的会话而直接忽略。
    window.EJS_onGameStart = () => {
      if (activeSession !== session) return;
      if (session.ready) return;
      session.ready = true;
      started = true;
      try { if (window.EJS_emulator) session.ejs = window.EJS_emulator; } catch (e) {}

      document.body.classList.add("playing");
      focusGame();
      const hint = $("#start-hint");
      if (hint) hint.style.display = "none";
      syncSpeedButtons();
      // 恢复上次选的倍速（没选过就是配置里的默认值 / 该游戏自己的记忆）
      normalizeControls();
      hookQuickState();
      initEjsDock(session);
      applySpeed(speed);
      // 尺寸要在 EJS 重写完内联样式之后再应用一次，否则会被冲掉
      applyScale(currentScale, true);
      // 恢复这款游戏之前勾选过的金手指（新内核默认全关）
      const g0 = gm();
      (desc.cheats || []).forEach((c, i) => {
        if (cheatsOn[i] && g0) { try { g0.setCheat(i, true, c[1]); } catch (e) {} }
      });
      // 虚拟手柄是开局时才建出来的，等它出来再决定竖屏排版
      if (!syncVirtualPad()) {
        let tries = 0;
        const t = setInterval(() => {
          if (syncVirtualPad() || ++tries > 20) { clearInterval(t); session.timers.delete(t); }
        }, 300);
        session.timers.add(t);
      }
      // 注意：不要在这里清空 #game —— EJS 启动时已经把它自己的
      // 画布/菜单/手柄 DOM 建在 #game 里了；commit 时放的「正在启动」
      // 提示会被 EJS 构造函数的 innerHTML="" 自然清掉。
    };

    // 重新插入 loader：新的 <script> 元素会重新执行 data/loader.js，
    // 由它 new EmulatorJS(...) 重建内核。URL 保持 ?v=3 与部署约定一致。
    const s = document.createElement("script");
    s.src = "data/loader.js?v=3";
    s.dataset.gbaLoader = "1";
    s.onerror = () => {
      if (activeSession !== session) return;
      showError("模拟器文件加载失败，请检查 data/ 目录是否完整部署");
      setRomStatus("模拟器内核（data/loader.js）加载失败。可以点工具栏的「🔄 切换游戏」换一款，" +
        "或按 Ctrl + Shift + R 强制刷新后重试。");
    };
    document.body.appendChild(s);

    // 模拟器自带的控制条是异步建出来的，轮询几次把它收进抽屉（定时器归会话所有）
    let dockTries = 0;
    const dockTimer = setInterval(() => {
      dockTries++;
      if (initEjsDock(session) || dockTries > 40) {
        clearInterval(dockTimer);
        session.timers.delete(dockTimer);
      }
    }, 400);
    session.timers.add(dockTimer);

    // 兜底提示：一分钟还没进游戏，多半是浏览器留着旧版页面脚本
    const watchdog = setTimeout(() => {
      if (activeSession !== session || session.ready) return;
      const box = $("#player-error");
      if (!box) return;
      box.style.display = "";
      box.innerHTML = '<div class="notice warn"><p>如果一直停在这里没进游戏，多半是浏览器保留了旧版页面。' +
        "按 <strong>⌘ / Ctrl + Shift + R</strong> 强制刷新一次就能恢复。</p></div>";
    }, 60000);
    session.timers.add(watchdog);
  }

  /* ---------------- 加载态文字（首屏 #game 内） ---------------- */
  function setRomStatus(text) {
    const el = document.getElementById("game");
    if (!el) return;
    if (text === null || text === "") { el.innerHTML = ""; return; }
    // 进度会一秒刷新好几次，这里只改文字，不要把节点反复重建
    let box = el.querySelector(".rom-loading");
    if (!box) {
      el.innerHTML = "";
      box = document.createElement("div");
      box.className = "rom-loading";
      el.appendChild(box);
    }
    box.textContent = text;
  }

  /* ---------------- 键盘焦点 ----------------
     EmulatorJS 的 keydown 监听绑在 #game 容器上（不是 document），
     只要焦点跑到工具栏按钮或弹层上，键盘就会完全没反应。
     所以每次点击交互结束后，都主动把焦点还给游戏画面。
     （切换时 #game 节点会被重建，这里每次都按 id 重新取。） */
  function focusGame() {
    const el = document.getElementById("game");
    if (!el || typeof el.focus !== "function") return;
    try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) {} }
  }

  function initFocusGuard() {
    document.addEventListener("click", (e) => {
      if (e.target.closest("a[href]")) return;
      if (e.target.closest("input, textarea, select")) return;
      setTimeout(focusGame, 0);
      setTimeout(focusGame, 260);   // 弹层关闭后再补一次
    });
    window.addEventListener("focus", focusGame);
  }

  // 早期版本把「Direct Keyboard Input」默认设成了 enabled，会彻底关掉按键。
  // 这个设置会被存进浏览器，所以需要一次性把存量数据改回来。
  // 历史上出现过的默认键位（keyCode + 键名）。from 里列的都算「还是默认值」，会被换成 to；
  // 用户自己改过的值不在 from 里，所以不会被碰。
  const KEYMAP_FIXES = [
    { id: 0,  from: [88, "x", 66, "b"], to: 83 },   // B：x →（b）→ s
    { id: 2,  from: [86, "v"],           to: 68 },  // 选择：v → d
    { id: 3,  from: [13, "enter"],       to: 70 },  // 开始：enter → f
    { id: 8,  from: [90, "z"],           to: 65 },  // A：z → a
    { id: 11, from: [69, "e"],           to: 87 },  // R：e → w
  ];

  // 把「还是旧默认值」的按键换成新默认值；用户自己改过的按键保持不变。
  function upgradeKeymap(obj) {
    const cs = obj && obj.controlSettings;
    if (!cs || !cs[0]) return false;
    let changed = false;
    KEYMAP_FIXES.forEach(({ id, from, to }) => {
      const entry = cs[0][id];
      if (!entry || entry.value === undefined || entry.value === null) return;
      const raw = String(entry.value).toLowerCase();
      const isDefault = from.some((v) => Number(entry.value) === v || raw === v);
      if (isDefault && Number(entry.value) !== to) {
        entry.value = to;
        changed = true;
      }
    });
    return changed;
  }

  // 兜底：把浏览器里可能残留的「键名」形式键位统一转成键码，
  // 否则这些按键在游戏里会完全没反应。正常数据本身就是键码，此为幂等操作。
  function normalizeControls() {
    const e = ejs();
    if (!e || typeof e.setupKeys !== "function") return;
    try { e.setupKeys(); } catch (err) { /* 忽略 */ }
  }

  // 模拟器把设置存在 localStorage 的 "ejs-<id>-<核心>-<游戏名>-settings" 里。
  // 早期版本把「Direct Keyboard Input」默认设成了 enabled（会彻底关掉按键），
  // 这个值会随设置一起存进浏览器，所以这里做一次性数据迁移。
  function fixStoredSettings() {
    const MARK = "gba-settings-fix";
    const KEY_RE = /^ejs-.+-settings$/;
    try {
      if (localStorage.getItem(MARK) === "5") return;
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
      keys.forEach((k) => {
        if (!k || !KEY_RE.test(k)) return;
        let obj;
        try { obj = JSON.parse(localStorage.getItem(k)); } catch (e) { return; }
        if (!obj || !obj.controlSettings || typeof obj.controlSettings !== "object") return;
        let dirty = false;
        if (obj.settings) {
          if (obj.settings.keyboardInput === "enabled") { obj.settings.keyboardInput = "disabled"; dirty = true; }
          if (obj.settings.altKeyboardInput === "enabled") { obj.settings.altKeyboardInput = "disabled"; dirty = true; }
        }
        if (upgradeKeymap(obj)) dirty = true;
        if (dirty) { try { localStorage.setItem(k, JSON.stringify(obj)); } catch (e) {} }
      });
      localStorage.setItem(MARK, "4");
    } catch (e) { /* 无痕模式下忽略 */ }
  }

  /* ---------------- 画面尺寸 ----------------
     GBA 原生分辨率 240×160。尺寸作用在 #screen-box 上：
     EmulatorJS 启动时会用 setAttribute("style", ...) 重写 #game 的内联样式，
     直接写在 #game 上的宽高会被冲掉。 */
  const GBA_W = 240, GBA_H = 160;

  function applyScale(scale, dispatch) {
    const box = document.getElementById("screen-box") || document.getElementById("game");
    if (!box) return;
    if (!scale) {
      box.style.width = "";
      box.style.height = "";
      box.style.aspectRatio = "";
    } else {
      const shell = box.closest(".player-shell") || document.body;
      const avail = Math.max(GBA_W, shell.clientWidth);
      const w = Math.min(GBA_W * scale, avail);       // 不超出容器宽度
      box.style.width = w + "px";
      box.style.height = Math.round(w * GBA_H / GBA_W) + "px";
      box.style.aspectRatio = "auto";
    }
    box.dataset.scale = String(scale);
    if (dispatch) window.dispatchEvent(new Event("resize"));
    syncSizeButtons();
  }

  function syncSizeButtons() {
    $$("[data-size]").forEach((b) => {
      b.classList.toggle("on", Number(b.dataset.size) === currentScale);
    });
  }

  function initSize() {
    $$("[data-size]").forEach((b) => {
      b.addEventListener("click", () => {
        currentScale = Number(b.dataset.size);
        if (game) saveChoice("size", game.id, currentScale);
        applyScale(currentScale, true);
        focusGame();
      });
    });
    // 窗口大小变化时重新计算，避免固定档位超出容器
    window.addEventListener("resize", () => {
      if (document.fullscreenElement) return;
      if (currentScale) applyScale(currentScale, false);
    });
    applyScale(currentScale, false);
  }

  /* ---------------- 手机端：全屏 / 沉浸模式 ----------------
     EJS 自带的全屏按钮是把 #game 直接铺满屏幕。GBA 是 3:2 的画面，
     铺满任何一块不是 3:2 的屏幕（几乎所有手机）都会把画面拉变形，
     而且 iPhone Safari 根本没有这个 API —— 按钮点了完全没反应。
     所以这里自己实现：
       1. 先加 fs-mode 类，页面立刻进入沉浸排版（只留画面和手柄，
          画面按 3:2 顶满，多余的地方留黑边），这一步任何浏览器都成立；
       2. 再尝试原生全屏（能进就进，地址栏消失，最沉浸），
          进不去就停在网页内全屏，功能一样完整。                    */
  const FS_HIDE = "fs-mode";
  let nativeFs = false;          // 这次是真的进了原生全屏吗

  function fsOn() { return document.body.classList.contains(FS_HIDE); }

  function syncFsButtons() {
    const on = fsOn();
    $$("[data-fs]").forEach((b) => {
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  // 进/出全屏后容器尺寸变了，得让模拟器重新量一次（否则画面分辨率对不上）
  function fsRefresh() {
    applyScale(currentScale, false);
    window.dispatchEvent(new Event("resize"));
  }

  function enterFs() {
    if (fsOn()) return;
    document.body.classList.add(FS_HIDE);
    fsRefresh();
    syncFsButtons();
    focusGame();
    const el = document.querySelector(".player-shell") || document.body;
    const req = el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen;
    if (!req) return;                     // iPhone：没有 API，就停在网页内全屏
    try {
      const p = req.call(el);
      if (p && typeof p.catch === "function") p.catch(() => {});   // 被拒也一样停在网页内全屏
    } catch (e) {}
  }

  function exitFs() {
    if (!fsOn()) return;
    document.body.classList.remove(FS_HIDE);
    nativeFs = false;
    const ex = document.exitFullscreen || document.webkitExitFullscreen || document.msExitFullscreen;
    if (ex) {
      try {
        const p = ex.call(document);
        if (p && typeof p.catch === "function") p.catch(() => {});
      } catch (e) {}
    }
    fsRefresh();
    syncFsButtons();
    focusGame();
  }

  function toggleFs() { if (fsOn()) exitFs(); else enterFs(); }

  // 用户按系统返回键 / Esc / 浏览器自己的退出方式时，同步收回沉浸排版
  function onFsChange() {
    const inNative = !!(document.fullscreenElement || document.webkitFullscreenElement);
    if (inNative) { nativeFs = true; syncFsButtons(); return; }
    // 退出全屏：是我们自己进去的就连沉浸排版一起收掉，
    // 别的情况（比如用模拟器设置里的全屏）也要重算一次画面尺寸
    const wasNative = nativeFs;
    nativeFs = false;
    if (fsOn() && wasNative) { exitFs(); return; }
    fsRefresh();
    syncFsButtons();
  }

  /* ---------------- 虚拟手柄：确认存在后再排版 ----------------
     只有模拟器真的建出虚拟手柄，竖屏才给画面下面留出手柄的位置，
     免得桌面端、或没手柄的设备平白多出一大块空白。 */
  function syncVirtualPad() {
    if (document.querySelector(".ejs_virtualGamepad_parent")) {
      document.body.classList.add("has-vpad");
      syncRotateHint();
      return true;
    }
    return false;
  }

  // 竖屏提示：只在手机竖屏 + 有手柄 + 用户没点过「知道了」时出现
  const ROTATE_MQ = "(max-width: 700px) and (orientation: portrait)";
  function rotateSeen() {
    try { return localStorage.getItem("gba-rotate-seen") === "1"; } catch (e) { return false; }
  }
  function syncRotateHint() {
    const hint = $("#rotate-hint");
    if (!hint) return;
    const narrow = window.matchMedia(ROTATE_MQ).matches;
    hint.hidden = !(narrow && !rotateSeen() && document.body.classList.contains("has-vpad"));
  }

  function initMobileUx() {
    $$("[data-fs]").forEach((b) => {
      b.addEventListener("click", (e) => { e.preventDefault(); toggleFs(); });
    });
    document.addEventListener("fullscreenchange", onFsChange);
    document.addEventListener("webkitfullscreenchange", onFsChange);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && fsOn() && !nativeFs) exitFs();
    });
    const ok = $("#rotate-hint-ok");
    if (ok) ok.addEventListener("click", () => {
      try { localStorage.setItem("gba-rotate-seen", "1"); } catch (e) {}
      syncRotateHint();
    });
    const mq = window.matchMedia(ROTATE_MQ);
    const onMq = () => syncRotateHint();
    if (mq.addEventListener) mq.addEventListener("change", onMq);
    else if (mq.addListener) mq.addListener(onMq);
    syncFsButtons();
    syncVirtualPad();
  }

  /* ---------------- 加速 ----------------
     两个坑：
     1) ratio = 0 表示 MAX（不限速），不能当成「正常速度」关掉加速。
     2) 浏览器开着垂直同步时，倍速会被锁在 2× 左右
        （实测：垂直同步开启时 ×8 只有 120fps，关闭后 576fps）。
        所以开加速时先把内核的垂直同步关掉，回到 1× 再打开。   */
  function applySpeed(ratio) {
    const g = gm();
    if (!g || !started) return;
    speed = ratio;
    syncSpeedButtons();
    try {
      // 内核在「加速已开启」的状态下改倍率不会生效（实测 ×2 之后切 ×8 仍是 ×2 的速度），
      // 所以要先把加速停掉，隔一帧再按新参数重新打开。
      g.toggleFastForward(0);
      if (speedTimer) clearTimeout(speedTimer);
      speedTimer = setTimeout(() => {
        const gm2 = gm();
        if (!gm2 || !started) return;
        try {
          if (ratio === 1 || ratio === undefined) {
            gm2.setVSync(1);
          } else {
            gm2.setVSync(0);
            gm2.setFastForwardRatio(ratio === 0 || ratio === Infinity ? 0 : ratio);
            gm2.toggleFastForward(1);
          }
        } catch (err) { /* 忽略 */ }
      }, 120);
    } catch (e) { /* 内核未就绪时忽略 */ }
  }

  function syncSpeedButtons() {
    $$("[data-speed]").forEach((b) => {
      const v = Number(b.dataset.speed);
      b.classList.toggle("on", v === speed && !turboOn);
    });
    const tag = $("#speed-tag");
    if (tag) {
      tag.textContent = turboOn ? "加速中 ×" + TURBO_HOLD + "（松开 Shift 恢复）"
        : speed === 0 ? "不限速"
        : speed > 1 ? "已开启 ×" + speed : "正常速度";
    }
  }

  function initSpeed() {
    $$("[data-speed]").forEach((b) => {
      b.addEventListener("click", () => {
        applySpeed(Number(b.dataset.speed));
        if (game) saveChoice("speed", game.id, speed);
      });
    });

    document.addEventListener("keydown", (e) => {
      if (e.key !== "Shift" || turboOn || !started) return;
      const t = document.activeElement && document.activeElement.tagName;
      if (t === "INPUT" || t === "TEXTAREA" || t === "SELECT") return;
      turboOn = true;
      lastSpeedBeforeTurbo = speed;
      applySpeed(speed === 0 ? 0 : Math.max(TURBO_HOLD, speed));
    });
    document.addEventListener("keyup", (e) => {
      if (e.key !== "Shift" || !turboOn) return;
      turboOn = false;
      applySpeed(lastSpeedBeforeTurbo);
    });
    window.addEventListener("blur", () => {
      if (turboOn) { turboOn = false; applySpeed(lastSpeedBeforeTurbo); }
    });

    syncSpeedButtons();   // 内核还没起来，先只更新按钮状态；真正的生效在 onGameStart
  }

  /* ---------------- 缩略图 ----------------
     为什么不用 EmulatorJS 实例上的 screenshot()：
     那个接口是把画面用的 WebGL 画布「转存」成图片，而 WebGL 画布在每帧合成之后
     会被清空，抓到的经常是一张纯黑图（存档列表里就是黑块）。
     内核自己的 gameManager.screenshot() 读的是内核帧缓冲，稳定可靠，
     代价是内核处于暂停状态时它不会响应 —— 所以暂停时先让它跑一下再抓。
  */
  const THUMB_W = 128, THUMB_H = 86;

  function scaledThumb(src) {
    const c = document.createElement("canvas");
    c.width = THUMB_W; c.height = THUMB_H;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, THUMB_W, THUMB_H);
    const sw = src.width || src.naturalWidth, sh = src.height || src.naturalHeight;
    if (!sw || !sh) return null;
    const k = Math.min(THUMB_W / sw, THUMB_H / sh);
    const dw = Math.max(1, Math.round(sw * k)), dh = Math.max(1, Math.round(sh * k));
    ctx.drawImage(src, Math.round((THUMB_W - dw) / 2), Math.round((THUMB_H - dh) / 2), dw, dh);
    return c;
  }

  async function grabThumb() {
    const g = gm(), app = ejs();
    if (!g) return null;
    const wasPaused = !!(app && app.paused);
    let resumed = false;
    try {
      if (wasPaused) { resumed = true; try { app.play(); } catch (err) {} await sleep(140); }
      const bytes = await Promise.race([
        g.screenshot(),
        sleep(1600).then(() => null)
      ]);
      if (bytes && bytes.length) {
        const bmp = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const c = scaledThumb(bmp);
        if (c) return c.toDataURL("image/jpeg", 0.72);
      }
    } catch (err) { /* 走下面的兜底 */ }
    finally {
      if (resumed) { try { app.pause(); } catch (err) {} }
    }
    return await grabThumbFallback();
  }

  // 兜底：万一内核截图不可用，退回画布截图（可能偶尔是黑图，但总比没有好）
  function grabThumbFallback() {
    return new Promise((resolve) => {
      const app = ejs();
      if (!app || typeof app.screenshot !== "function") return resolve(null);
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      setTimeout(() => finish(null), 2000);
      try {
        app.screenshot(async (blob) => {
          try {
            const c = scaledThumb(await createImageBitmap(blob));
            finish(c ? c.toDataURL("image/jpeg", 0.72) : null);
          } catch (e) { finish(null); }
        });
      } catch (e) { finish(null); }
    });
  }

  /* ---------------- 接管模拟器自带的「快速保存/快速加载」 ----------------
     EJS 自带的快速存档（右键菜单里的「快速保存 / 快速加载」、快捷键 1 / 2）
     只把状态写进内存，刷新页面就没了 —— 用户看到的现象就是「点了没用」。
     这里把它接到站内自己的存档库里，和槽位存档一样能跨会话保留。
     每个新会话的 gameManager 都是新对象，start 时重新挂一次。 */
  function hookQuickState() {
    const g = gm();
    if (!g || g.__quickHooked) return;
    g.__quickHooked = true;
    g.quickSave = function () { saveState(QUICK_KEY, true); return true; };
    g.quickLoad = function () { loadState(QUICK_KEY, true); };
  }

  /* ---------------- 模拟器自带控制条（折叠抽屉） ----------------
     小画面时 EJS 会把它做成 300×244 的浮层，鼠标一动就盖住整个游戏画面。
     这里把它从画面里搬出来，收进画面下方的抽屉，点「⚙ 设置」才展开 ——
     键位设置、全屏、音量这些功能都还在，但不会再挡画面。
     抽屉上的监听只绑定一次（抽屉节点在切换游戏时不重建）；
     每个新会话产生的新菜单只负责搬进来 + 清理无用按钮 + 接悬浮 ☰。 */
  function initDockShell() {
    const btn = $("[data-ejs-menu]");
    const dock = $("#ejs-dock");
    if (btn) {
      btn.addEventListener("click", () => {
        if (!dock) return;
        dock.hidden = !dock.hidden;
        btn.classList.toggle("on", !dock.hidden);
        focusGame();
      });
    }
    if (!dock) return;
    // 抽屉里模拟器自带的「进入/退出全屏」，改成走我们自己的那一套
    // （能进原生全屏就进，iPhone 退回网页内全屏）—— 否则桌面端点它会
    // 把画面铺满屏幕拉变形，手机上则是点了完全没反应。
    // 在父节点上抢 capture 阶段，才能拦在模拟器自己的处理函数前面。
    dock.addEventListener("click", (ev) => {
      const b = ev.target.closest && ev.target.closest(".ejs_menu_button");
      if (!b) return;
      const txt = (b.textContent || "").trim();
      if (!/^(进入全屏|退出全屏|Enter Fullscreen|Exit Fullscreen)$/.test(txt)) return;
      ev.preventDefault();
      ev.stopPropagation();
      toggleFs();
    }, true);
  }

  function initEjsDock(session) {
    const app = ejs();
    const dock = $("#ejs-dock");
    const menu = ($("#game .ejs_menu_bar") || document.querySelector(".ejs_menu_bar"));
    if (!app || !dock || !menu) return false;
    if (menu.parentElement !== dock) dock.appendChild(menu);
    // 去掉几个在抽屉里没意义、或会把人搞懵的按钮：
    // 「菜单」是浮层模式用的；缓存管理器/网络游玩 本站没启用；退出模拟器是破坏性操作
    const DROP = /^(菜单|Menu|缓存管理器|网络游玩|退出模拟器|Cache Manager|Netplay|Exit Emulator)$/;
    Array.from(menu.children).forEach((el) => {
      if (DROP.test((el.textContent || "").trim())) el.remove();
    });
    // 手机端游戏画面右上角那个悬浮 ☰ 原本是开 EJS 浮层菜单的。
    // 浮层已经收进抽屉，让它改成开关抽屉，免得变成点了没反应的死按钮。
    const toggle = app.elements && app.elements.menuToggle;
    if (toggle && !toggle.__gbaBound) {
      toggle.__gbaBound = true;
      toggle.addEventListener("click", (ev) => {
        ev.preventDefault(); ev.stopPropagation();
        dock.hidden = !dock.hidden;
        const b = $("[data-ejs-menu]");
        if (b) b.classList.toggle("on", !dock.hidden);
      }, true);
    }
    setDockOpen(false);
    return true;
  }

  function setDockOpen(open) {
    const dock = $("#ejs-dock");
    if (dock) dock.hidden = !open;
    const b = $("[data-ejs-menu]");
    if (b) b.classList.toggle("on", open);
  }

  /* ---------------- 即时存档 ----------------
     关键：存档 key 在「发起时」就按当时的 game.id 固定下来；
     等缩略图等异步结束、真正写 IndexedDB 前，再确认内核会话还是同一个。
     切换游戏会拆旧会话，于是旧回调即使晚到也只会被丢弃，
     绝不会把 A 游戏的状态写进 B 的 key（或反过来）。 */
  async function saveState(slot, quick) {
    const sess = activeSession;
    const g = gm();
    if (!g || !started || !sess) return toast("游戏还没开始");
    const gid = game ? game.id : sess.gameId;
    const gTitle = game ? game.title : "";
    try {
      const data = g.getState();
      if (!data) return toast("取存档失败，稍后再试");
      const thumb = await grabThumb();
      // 异步期间发生过切换 / 内核重启：这份快照属于旧会话，丢弃
      if (activeSession !== sess || gm() !== g) {
        return toast("游戏已切换，本次存档已取消");
      }
      await Store.put("states", stateKeyFor(gid, slot), {
        data: new Blob([data]),
        thumb: thumb,
        time: Date.now(),
        game: gTitle
      });
      toast(quick ? "已快速存档" : "已存到槽位 " + slot);
      if (!quick) renderSlots();
    } catch (e) {
      toast("存档失败：" + e.message);
    }
  }

  async function loadState(slot, quick) {
    const sess = activeSession;
    const g = gm();
    if (!g || !started || !sess) return toast("游戏还没开始");
    const gid = game ? game.id : sess.gameId;
    let rec = null;
    try { rec = await Store.get("states", stateKeyFor(gid, slot)); } catch (e) {}
    if (!rec) return toast(quick ? "还没有快速存档，先点一下「快速存」" : "槽位 " + slot + " 是空的");
    try {
      const buf = new Uint8Array(await rec.data.arrayBuffer());
      // 读档前再确认一次会话没被切换掉
      if (activeSession !== sess || gm() !== g) {
        return toast("游戏已切换，读档已取消");
      }
      // 读档要等主循环再跑一帧才会落到画面上：如果此刻是暂停状态，
      // 先让内核跑 200ms，确认画面已经换成存档里的那一帧，再暂停回去。
      const app = ejs();
      const wasPaused = !!(app && app.paused);
      g.loadState(buf);
      if (wasPaused) {
        try { app.play(); } catch (e) {}
        await sleep(200);
        if (activeSession === sess && gm() === g) { try { app.pause(); } catch (e) {} }
      }
      toast(quick ? "已快速读档" : "已读取槽位 " + slot);
      return true;
    } catch (e) {
      toast("读档失败：" + e.message);
      return false;
    }
  }

  async function delState(slot) {
    if (!game) return;
    await Store.del("states", stateKey(slot));
    toast("已删除槽位 " + slot);
    renderSlots();
  }

  async function exportState() {
    const g = gm();
    if (!g || !started) return toast("游戏还没开始");
    try {
      const data = g.getState();
      downloadBlob(new Blob([data]), game.id + "-" + Date.now() + ".state");
      toast("已导出存档文件");
    } catch (e) { toast("导出失败"); }
  }

  async function importState() {
    const g = gm();
    if (!g || !started) return toast("游戏还没开始");
    const f = await pickFile(".state,.ss0,.ss1");
    if (!f) return;
    try {
      const buf = new Uint8Array(await f.arrayBuffer());
      g.loadState(buf);
      toast("已读取存档文件");
    } catch (e) { toast("这个文件不是有效的即时存档"); }
  }

  async function renderSlots() {
    const box = $("#slot-list");
    if (!box) return;
    const token = ++slotRenderToken;
    const gid = game ? game.id : null;
    const rows = [];
    for (const slot of SLOTS) {
      let rec = null;
      if (gid) { try { rec = await Store.get("states", stateKeyFor(gid, slot)); } catch (e) {} }
      const thumb = rec && rec.thumb
        ? '<img class="slot-thumb" src="' + rec.thumb + '" alt="">'
        : '<div class="slot-thumb"></div>';
      rows.push(
        '<div class="slot-row">' + thumb +
        '<span class="slot-name">槽位 ' + slot + "</span>" +
        '<span class="slot-time">' + (rec ? formatTime(rec.time) : "空") + "</span>" +
        '<button class="btn btn-sm" data-save-slot="' + slot + '">保存</button>' +
        '<button class="btn btn-sm"' + (rec ? "" : " disabled") + ' data-load-slot="' + slot + '">读取</button>' +
        (rec ? '<button class="btn btn-sm btn-ghost" data-del-slot="' + slot + '">删</button>' : "") +
        "</div>"
      );
    }
    // 旧游戏的槽位渲染若晚于新游戏的渲染回来，不能覆盖新列表
    if (token !== slotRenderToken) return;
    box.innerHTML = rows.join("");
    $$("[data-save-slot]", box).forEach((b) => b.onclick = () => saveState(Number(b.dataset.saveSlot)));
    $$("[data-load-slot]", box).forEach((b) => b.onclick = async () => {
      // 读取成功就顺手关掉弹窗，玩家点完就能直接继续玩
      const ok = await loadState(Number(b.dataset.loadSlot));
      if (ok) closeModal("#slots-modal");
    });
    $$("[data-del-slot]", box).forEach((b) => b.onclick = () => delState(Number(b.dataset.delSlot)));
  }

  /* ---------------- 电池存档 .sav ---------------- */
  async function exportSav() {
    const g = gm();
    if (!g || !started) return toast("游戏还没开始");
    try {
      g.saveSaveFiles();
      const data = g.getSaveFile();
      if (!data || !data.length) return toast("还没产生存档，先玩到能存盘的地方");
      downloadBlob(new Blob([data]), game.id + ".sav");
      toast("已导出 .sav");
    } catch (e) { toast("导出失败：" + e.message); }
  }

  async function writeSav(bytes) {
    const g = gm();
    const path = g.getSaveFilePath();
    const parts = path.split("/");
    let cur = "";
    for (let i = 0; i < parts.length - 1; i++) {
      if (!parts[i]) continue;
      cur += "/" + parts[i];
      if (!g.FS.analyzePath(cur).exists) g.FS.mkdir(cur);
    }
    if (g.FS.analyzePath(path).exists) g.FS.unlink(path);
    g.FS.writeFile(path, new Uint8Array(bytes));
    g.loadSaveFiles();
  }

  async function importSav(source) {
    const g = gm();
    if (!g || !started) return toast("等游戏启动完成后再导入存档");
    try {
      let bytes;
      if (source instanceof ArrayBuffer || source instanceof Uint8Array) {
        bytes = source;
      } else {
        const f = await pickFile(".sav,.srm");
        if (!f) return;
        bytes = await f.arrayBuffer();
      }
      await writeSav(bytes);
      toast("存档已导入，重新进游戏即可继续");
      const modal = $("#sav-modal");
      if (modal) modal.classList.remove("open");
    } catch (e) {
      toast("导入失败：" + e.message);
    }
  }

  function renderPresetSaves() {
    const box = $("#preset-saves");
    if (!box) return;
    if (!game || !game.saves || !game.saves.length) { box.innerHTML = ""; return; }
    box.innerHTML = "<p style=\"font-size:.82rem;margin:0 0 8px\">站点自带的进度存档（点一下直接载入）：</p>" +
      '<div class="btn-row" style="justify-content:flex-start">' +
      game.saves.map((s, i) =>
        '<button class="btn btn-sm" data-preset="' + i + '">' + escapeHtml(s.label || s.file) +
        " · " + formatBytes(s.size) + "</button>").join("") +
      "</div>";
    $$("[data-preset]", box).forEach((b) => {
      b.onclick = async () => {
        const s = game.saves[Number(b.dataset.preset)];
        try {
          const res = await fetch(s.file);
          if (!res.ok) throw new Error("文件不存在");
          await importSav(await res.arrayBuffer());
        } catch (e) { toast("载入失败：" + e.message); }
      };
    });
  }

  /* ---------------- 金手指 ----------------
     列表完全来自当前游戏；勾选状态按游戏 id 记忆（cheatsOn），
     切换时在 commitGame 里重置为该游戏自己的勾选，新内核 start 后重新下发。 */
  function renderCheats() {
    const box = $("#cheat-list");
    if (!box) return;
    if (!game || !game.cheats || !game.cheats.length) {
      box.innerHTML = '<p style="margin:0">这款游戏还没有整理金手指。你可以用模拟器自带的「金手指」按钮手动添加代码。</p>';
      return;
    }
    box.innerHTML = game.cheats.map((c, i) =>
      '<label class="cheat-row">' +
      '<input type="checkbox" data-cheat="' + i + '"' + (cheatsOn[i] ? " checked" : "") + ">" +
      '<span><span class="cname">' + escapeHtml(c[0]) + "</span>" +
      "<code>" + escapeHtml(c[1]) + "</code></span>" +
      "</label>").join("");
    $$("[data-cheat]", box).forEach((cb) => {
      cb.onchange = () => {
        const i = Number(cb.dataset.cheat);
        const g = gm();
        cheatsOn[i] = cb.checked;
        persistCheatSelection();
        if (!g || !started) return toast("等游戏启动后再开关金手指");
        try {
          g.setCheat(i, cb.checked, game.cheats[i][1]);
          toast(cb.checked ? "已开启：" + game.cheats[i][0] : "已关闭：" + game.cheats[i][0]);
        } catch (e) { toast("这条代码模拟器没接受：" + e.message); }
      };
    });
  }

  /* ---------------- 弹层 ---------------- */
  function closeModal(id) {
    const m = typeof id === "string" ? $(id) : id;
    if (m) m.classList.remove("open");
  }

  function closeAllModals() {
    $$(".modal.open").forEach((m) => m.classList.remove("open"));
  }

  function initModals() {
    const open = (id) => {
      const m = $(id);
      if (m) m.classList.add("open");
      if (id === "#slots-modal") renderSlots();
      if (id === "#switch-modal") openSwitchModal();
    };
    $$("[data-open]").forEach((b) => b.addEventListener("click", () => open(b.dataset.open)));
    $$(".modal").forEach((m) => {
      m.addEventListener("click", (e) => { if (e.target === m) m.classList.remove("open"); });
      $$(".close", m).forEach((c) => c.addEventListener("click", () => m.classList.remove("open")));
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") $$(".modal.open").forEach((m) => m.classList.remove("open"));
    });
  }

  /* ---------------- 工具栏按钮（无论首屏游戏是否解析成功都先接好，
     这样出错后页面仍然可操作：可以打开切换弹窗换游戏） ---------------- */
  function wirePlayerActions() {
    $$("[data-quicksave]").forEach((b) => b.addEventListener("click", () => saveState(QUICK_KEY, true)));
    $$("[data-quickload]").forEach((b) => b.addEventListener("click", () => loadState(QUICK_KEY, true)));
    const be = $("#btn-export-state"); if (be) be.onclick = exportState;
    const bi = $("#btn-import-state"); if (bi) bi.onclick = importState;
    const bse = $("#btn-export-sav"); if (bse) bse.onclick = exportSav;
    const bsi = $("#btn-import-sav"); if (bsi) bsi.onclick = () => importSav(null);
  }

  /* ---------------- 启动流程 ---------------- */
  document.addEventListener("DOMContentLoaded", async () => {
    initModals();
    initSwitcher();
    wirePlayerActions();

    fixStoredSettings();
    initFocusGuard();
    initSize();
    initMobileUx();
    initSpeed();
    initDockShell();

    // 先把各面板渲染成「无游戏」的安全空态；首屏游戏解析/准备失败时也不报错
    renderSlots();
    renderCheats();
    renderPresetSaves();
    renderSwitchList(false);

    // 首屏进入：和页内切换走同一条流水线（带序号、可被后续切换作废）
    const target = targetFromLocation();
    await switchTo(target, {
      initial: true,
      onStatus: (text) => setRomStatus(text)
    });
  });

  window.addEventListener("beforeunload", () => {
    if (activeSession) {
      activeSession.blobUrls.forEach((u) => { try { URL.revokeObjectURL(u); } catch (e) {} });
    }
  });

  /* ---------------- 对外 / 自动化验收接口 ----------------
     验收脚本（或控制台）可以直接：
       PlayerPage.switchTo("dark-phantom-50ex-bw")
       PlayerPage.switchTo({ mode: "slug", slug: "..." })
       PlayerPage.switchTo({ mode: "local", key: "..." })
     返回 Promise，在该次选择提交（或失败落定）后 resolve。 */
  window.PlayerPage = {
    version: 2,
    switchTo: (target) => switchTo(normalizeTarget(target)),
    switchSlug: (slug) => switchTo({ mode: "slug", slug: slug }),
    switchLocal: (key) => switchTo({ mode: "local", key: key }),
    get currentGame() { return game; },
    get currentSeq() { return activeSession ? activeSession.seq : 0; },
    get lastError() { return lastError; },
    get bootLog() { return bootLog.slice(); },
    get pendingCount() { return pendingAttempts.size; },
    async listGames() { return (await loadManifest(false)).map((g) => ({ slug: g.slug, title: g.title })); }
  };
})();
