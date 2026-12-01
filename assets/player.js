/* ============================================================
   播放器页：mGBA 内核 + 自建加速/存档/金手指面板
   ============================================================ */
(function () {
  const CFG = window.SITE_CONFIG || {};
  const P = CFG.player || {};
  const SPEEDS = [1, 2, 4, 8, 0];          // 0 = 不限速
  const SLOTS = [1, 2, 3, 4, 5];
  const QUICK_KEY = "q";                   // 快速存档单独占一个槽位（和 EJS 自带快捷键 1/2 打通）
  const TURBO_HOLD = 4;                    // 按住 Shift 时的临时倍率

  let game = null;        // 当前游戏信息
  let romUrl = null;      // 需要 revoke 的 blob url
  let romBusy = false;    // 正在下载 / 解压游戏文件
  let started = false;    // 内核是否已启动
  const DEFAULT_SPEED = typeof P.defaultSpeed === "number" ? P.defaultSpeed : 1;
  const DEFAULT_SIZE = typeof P.defaultSize === "number" ? P.defaultSize : 3;
  const REMEMBER = P.rememberChoices !== false;
  let speed = DEFAULT_SPEED;
  let turboOn = false;
  let lastSpeedBeforeTurbo = speed;
  let cheatsOn = [];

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
  function ejs() { return window.EJS_emulator; }
  function gm() { return window.EJS_emulator && window.EJS_emulator.gameManager; }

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

  function stateKey(slot) { return "state:" + game.id + ":" + slot; }

  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  /* ---------------- 解析要玩哪个游戏 ---------------- */
  async function resolveGame() {
    const params = new URLSearchParams(location.search);
    const slug = params.get("g");
    const localKey = params.get("local");

    if (localKey) {
      const rec = await Store.get("roms", localKey);
      if (!rec || !rec.blob) throw new Error("本地游戏不存在，可能已被清理");
      romUrl = URL.createObjectURL(rec.blob);
      return {
        id: "local-" + localKey,
        title: rec.name || "本地游戏",
        romUrl: romUrl,
        cheats: [],
        saves: [],
        shots: [],
        isLocal: true,
        size: rec.size
      };
    }

    const res = await fetch("roms/games.json", { cache: "no-cache" });
    if (!res.ok) throw new Error("站点还没有配置游戏清单");
    const data = await res.json();
    const list = data.games || [];
    const g = list.find((x) => x.slug === slug) || list[0];
    if (!g) throw new Error("没有找到可玩的游戏");
    return {
      id: g.slug,
      title: g.title,
      romUrl: g.rom,
      cheats: g.cheats || [],
      saves: g.saves || [],
      shots: g.shots || [],
      desc: g.desc,
      tags: g.tags || [],
      size: g.size,
      isLocal: false
    };
  }

  /* ---------------- 游戏文件：下载 + 解压 ----------------
     站点上的游戏文件是 gzip 压缩后存放的。原因：Cloudflare Pages 单个文件上限 25 MiB，
     而 GBA 游戏本身有 32 MiB，不压缩根本传不上去。
     压缩后 8～19 MiB，访客这边在浏览器里解压，不需要装任何软件。 */
  function setRomStatus(text) {
    const el = $("#game");
    if (!el) return;
    if (text === null) { el.innerHTML = ""; return; }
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

  async function prepareRom() {
    if (!/\.gz$/i.test(game.romUrl || "")) return;   // 本地导入的原始文件，不用处理
    if (typeof DecompressionStream !== "function") {
      throw new Error("浏览器版本过旧，无法在线解压游戏文件。请更新到较新的 Chrome / Edge / Firefox / Safari 再试。");
    }
    romBusy = true;

    setRomStatus("正在下载游戏文件…");
    const res = await fetch(game.romUrl);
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
        setRomStatus("正在下载游戏文件… " + Math.round((got / total) * 100) + "%");
      }
      buf = new Uint8Array(got);
      let off = 0;
      chunks.forEach((c) => { buf.set(c, off); off += c.length; });
    } else {
      buf = new Uint8Array(await res.arrayBuffer());
    }

    // 万一托管平台自己把 .gz 解开了（返回的已不是 gzip 数据），这里两种情况都能用
    if (buf[0] === 0x1f && buf[1] === 0x8b) {
      setRomStatus("正在解压游戏文件…");
      const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
      buf = new Uint8Array(await new Response(stream).arrayBuffer());
    }

    romUrl = URL.createObjectURL(new Blob([buf], { type: "application/octet-stream" }));
    game.romUrl = romUrl;
    romBusy = false;
    setRomStatus(null);
  }

  /* ---------------- 启动模拟器 ---------------- */
  function boot() {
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
    window.EJS_gameUrl = game.romUrl;
    window.EJS_gameName = game.id;              // 供浏览器存档做 key
    window.EJS_pathtodata = "data/";
    window.EJS_language = "zh-CN";
    window.EJS_startOnLoaded = true;
    window.EJS_volume = 0.6;
    window.EJS_color = "#3ddc84";
    window.EJS_defaultOptions = opts;
    window.EJS_cheats = (game.cheats || []).map((c) => [c[0], c[1]]);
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

    window.EJS_onGameStart = () => {
      started = true;
      document.body.classList.add("playing");
      focusGame();
      const hint = $("#start-hint");
      if (hint) hint.style.display = "none";
      syncSpeedButtons();
      // 恢复上次选的倍速（没选过就是配置里的默认值）
      normalizeControls();
      hookQuickState();
      initEjsDock();
      applySpeed(speed);
      // 尺寸要在 EJS 重写完内联样式之后再应用一次，否则会被冲掉
      applyScale(currentScale, true);
      // 虚拟手柄是开局时才建出来的，等它出来再决定竖屏排版
      if (!syncVirtualPad()) {
        let tries = 0;
        const t = setInterval(() => { if (syncVirtualPad() || ++tries > 20) clearInterval(t); }, 300);
      }
    };

    const s = document.createElement("script");
    s.src = "data/loader.js?v=3";
    s.onerror = () => showError("模拟器文件加载失败，请检查 data/ 目录是否完整部署");
    document.body.appendChild(s);

    // 兜底提示：一分钟还没进游戏，多半是浏览器留着旧版页面脚本
    // （旧版不会解压游戏文件，模拟器会报「无法开始游戏」）
    setTimeout(() => {
      if (started || romBusy) return;
      const box = $("#player-error");
      if (!box) return;
      box.style.display = "";
      box.innerHTML = '<div class="notice warn"><p>如果一直停在这里没进游戏，多半是浏览器保留了旧版页面。' +
        '按 <strong>⌘ / Ctrl + Shift + R</strong> 强制刷新一次就能恢复。</p></div>';
    }, 60000);
  }

  /* ---------------- 键盘焦点 ---------------- */
  // EmulatorJS 的 keydown 监听绑在 #game 容器上（不是 document），
  // 只要焦点跑到工具栏按钮或弹层上，键盘就会完全没反应。
  // 所以每次点击交互结束后，都主动把焦点还给游戏画面。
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

  /* ---------------- 画面尺寸 ---------------- */
  const GBA_W = 240, GBA_H = 160;   // GBA 原生分辨率
  let currentScale = DEFAULT_SIZE;  // 0 = 适应宽度，1~5 = 整数倍

  function applyScale(scale, dispatch) {
    // 注意：尺寸要作用在 #screen-box 上。
    // EmulatorJS 启动时会用 setAttribute("style", ...) 重写 #game 的内联样式，
    // 直接写在 #game 上的宽高会被冲掉。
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
    try {
      if (REMEMBER) {
        const saved = localStorage.getItem("gba-size");
        if (saved !== null && saved !== "" && !isNaN(Number(saved))) currentScale = Number(saved);
      }
    } catch (e) {}
    $$("[data-size]").forEach((b) => {
      b.addEventListener("click", () => {
        currentScale = Number(b.dataset.size);
        try { localStorage.setItem("gba-size", String(currentScale)); } catch (e) {}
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

  /* ---------------- 虚拟手柄：确认存在后再排版 ---------------- */
  // 只有模拟器真的建出虚拟手柄，竖屏才给画面下面留出手柄的位置，
  // 免得桌面端、或没手柄的设备平白多出一大块空白。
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
  let speedTimer = null;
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
        try { localStorage.setItem("gba-speed", String(speed)); } catch (e) {}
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

    try {
      if (REMEMBER) {
        const saved = localStorage.getItem("gba-speed");
        if (saved !== null && saved !== "" && !isNaN(Number(saved))) speed = Number(saved);
      }
    } catch (e) {}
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
  */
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
     键位设置、全屏、音量这些功能都还在，但不会再挡画面。            */
  function initEjsDock() {
    const app = ejs();
    const dock = $("#ejs-dock");
    const menu = document.querySelector(".ejs_menu_bar");
    if (!app || !dock || !menu) return false;
    if (menu.parentElement !== dock) dock.appendChild(menu);
    const setOpen = (open) => {
      dock.hidden = !open;
      const b = $("[data-ejs-menu]");
      if (b) b.classList.toggle("on", open);
    };
    if (!app.__dockReady) {
      app.__dockReady = true;
      // 去掉几个在抽屉里没意义、或会把人搞懵的按钮：
      // 「菜单」是浮层模式用的；缓存管理器/网络游玩 本站没启用；退出模拟器是破坏性操作
      const DROP = /^(菜单|Menu|缓存管理器|网络游玩|退出模拟器|Cache Manager|Netplay|Exit Emulator)$/;
      Array.from(menu.children).forEach((el) => {
        if (DROP.test((el.textContent || "").trim())) el.remove();
      });
      const btn = $("[data-ejs-menu]");
      if (btn) btn.onclick = () => { setOpen(dock.hidden); focusGame(); };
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
      // 手机端游戏画面右上角那个悬浮 ☰ 原本是开 EJS 浮层菜单的。
      // 浮层已经收进抽屉，让它改成开关抽屉，免得变成点了没反应的死按钮。
      const toggle = app.elements && app.elements.menuToggle;
      if (toggle) {
        toggle.addEventListener("click", (ev) => {
          ev.preventDefault(); ev.stopPropagation();
          setOpen(dock.hidden);
        }, true);
      }
    }
    setOpen(false);
    return true;
  }

  /* ---------------- 即时存档 ---------------- */
  async function saveState(slot, quick) {
    const g = gm();
    if (!g || !started) return toast("游戏还没开始");
    try {
      const data = g.getState();
      if (!data) return toast("取存档失败，稍后再试");
      const thumb = await grabThumb();
      await Store.put("states", stateKey(slot), {
        data: new Blob([data]),
        thumb: thumb,
        time: Date.now(),
        game: game.title
      });
      toast(quick ? "已快速存档" : "已存到槽位 " + slot);
      if (!quick) renderSlots();
    } catch (e) {
      toast("存档失败：" + e.message);
    }
  }

  async function loadState(slot, quick) {
    const g = gm();
    if (!g || !started) return toast("游戏还没开始");
    let rec = null;
    try { rec = await Store.get("states", stateKey(slot)); } catch (e) {}
    if (!rec) return toast(quick ? "还没有快速存档，先点一下「快速存」" : "槽位 " + slot + " 是空的");
    try {
      const buf = new Uint8Array(await rec.data.arrayBuffer());
      // 读档要等主循环再跑一帧才会落到画面上：如果此刻是暂停状态，
      // 先让内核跑 200ms，确认画面已经换成存档里的那一帧，再暂停回去。
      const app = ejs();
      const wasPaused = !!(app && app.paused);
      g.loadState(buf);
      if (wasPaused) {
        try { app.play(); } catch (e) {}
        await sleep(200);
        try { app.pause(); } catch (e) {}
      }
      toast(quick ? "已快速读档" : "已读取槽位 " + slot);
      return true;
    } catch (e) {
      toast("读档失败：" + e.message);
      return false;
    }
  }

  async function delState(slot) {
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
    const rows = [];
    for (const slot of SLOTS) {
      let rec = null;
      try { rec = await Store.get("states", stateKey(slot)); } catch (e) {}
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
    if (!game.saves || !game.saves.length) { box.innerHTML = ""; return; }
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

  /* ---------------- 金手指 ---------------- */
  function renderCheats() {
    const box = $("#cheat-list");
    if (!box) return;
    if (!game.cheats || !game.cheats.length) {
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

  function initModals() {
    const open = (id) => {
      const m = $(id);
      if (m) m.classList.add("open");
      if (id === "#slots-modal") renderSlots();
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

  function showError(msg) {
    const box = $("#player-error");
    if (!box) return alert(msg);
    box.style.display = "";
    box.innerHTML = '<div class="notice warn"><p><strong>启动失败：</strong>' +
      escapeHtml(msg) + "</p></div>";
  }

  /* ---------------- 启动流程 ---------------- */
  document.addEventListener("DOMContentLoaded", async () => {
    initModals();
    try {
      game = await resolveGame();
    } catch (e) {
      showError(e.message);
      return;
    }

    document.title = game.title + " 在线玩 - " + (CFG.name || "GBA 在线玩");
    if ($("#game-title")) $("#game-title").textContent = game.title;
    if ($("#game-title-h")) $("#game-title-h").textContent = game.title;
    if ($("#game-meta")) {
      $("#game-meta").textContent = (game.size ? formatBytes(game.size) + " · " : "") +
        (game.isLocal ? "本地游戏" : "mGBA 内核");
    }
    if ($("#game-desc")) $("#game-desc").textContent = game.desc || "";
    if ($("#game-tags")) {
      $("#game-tags").innerHTML = (game.tags || []).map((t) =>
        '<span class="tag">' + escapeHtml(t) + "</span>").join("");
    }
    // 截图
    const shots = $("#shots");
    if (shots) {
      if (game.shots && game.shots.length) {
        shots.innerHTML = game.shots.map((s) =>
          '<img src="' + escapeHtml(s) + '" alt="' + escapeHtml(game.title) + ' 截图" loading="lazy" ' +
          'style="width:100%;border-radius:10px;border:1px solid var(--line);image-rendering:pixelated">'
        ).join("");
      } else {
        shots.closest("section").style.display = "none";
      }
    }

    $$("[data-quicksave]").forEach((b) => b.addEventListener("click", () => saveState(QUICK_KEY, true)));
    $$("[data-quickload]").forEach((b) => b.addEventListener("click", () => loadState(QUICK_KEY, true)));

    const be = $("#btn-export-state"); if (be) be.onclick = exportState;
    const bi = $("#btn-import-state"); if (bi) bi.onclick = importState;
    const bse = $("#btn-export-sav"); if (bse) bse.onclick = exportSav;
    const bsi = $("#btn-import-sav"); if (bsi) bsi.onclick = () => importSav(null);

    fixStoredSettings();
    initFocusGuard();
    initSize();
    initMobileUx();

    try {
      await prepareRom();
    } catch (e) {
      showError(e.message);
      return;
    }

    boot();
    // 模拟器自带的控制条是异步建出来的，轮询几次把它收进抽屉
    let dockTries = 0;
    const dockTimer = setInterval(() => {
      dockTries++;
      if (initEjsDock() || dockTries > 40) clearInterval(dockTimer);
    }, 400);
    renderSlots();
    renderCheats();
    renderPresetSaves();
    initSpeed();
  });

  window.addEventListener("beforeunload", () => {
    if (romUrl) URL.revokeObjectURL(romUrl);
  });
})();
