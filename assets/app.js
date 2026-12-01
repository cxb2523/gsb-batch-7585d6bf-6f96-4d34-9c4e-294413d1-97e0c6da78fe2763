/* ============================================================
   首页：游戏库 + 本地 ROM 导入
   ============================================================ */
(function () {
  const CFG = window.SITE_CONFIG || {};
  let BUILTIN = [];

  function cardHtml(g) {
    const cover = g.cover
      ? '<img src="' + escapeHtml(g.cover) + '" alt="' + escapeHtml(g.title) + ' 画面" loading="lazy">'
      : '<div class="placeholder">🎮</div>';
    const tags = (g.tags || []).slice(0, 3)
      .map((t) => '<span class="tag">' + escapeHtml(t) + "</span>").join("");
    const cheatBadge = (g.cheats && g.cheats.length)
      ? '<span class="card-badge">金手指 ×' + g.cheats.length + "</span>"
      : "";
    return (
      '<article class="card" data-title="' + escapeHtml((g.title + " " + (g.tags || []).join(" ")).toLowerCase()) + '">' +
        '<a class="card-cover" href="games/' + encodeURIComponent(g.slug) + '.html">' +
          cover + cheatBadge +
        "</a>" +
        '<div class="card-body">' +
          "<h3><a href=\"games/" + encodeURIComponent(g.slug) + '.html" style="color:inherit">' +
            escapeHtml(g.title) + "</a></h3>" +
          '<p class="desc">' + escapeHtml(g.desc || "") + "</p>" +
          '<div class="card-tags">' + tags + "</div>" +
          '<div class="card-foot">' +
            '<a class="btn btn-primary btn-sm" href="play.html?g=' + encodeURIComponent(g.slug) + '">开始玩</a>' +
            '<span class="meta">' + formatBytes(g.size) + "</span>" +
          "</div>" +
        "</div>" +
      "</article>"
    );
  }

  function localCardHtml(item) {
    const key = item.key, name = item.name || "本地游戏";
    return (
      '<article class="card" data-title="' + escapeHtml(name.toLowerCase()) + '">' +
        '<a class="card-cover" href="play.html?local=' + encodeURIComponent(key) + '">' +
          '<div class="placeholder">💾</div><span class="card-badge">本地</span>' +
        "</a>" +
        '<div class="card-body">' +
          "<h3><a href=\"play.html?local=" + encodeURIComponent(key) + '" style="color:inherit">' +
            escapeHtml(name) + "</a></h3>" +
          '<p class="desc">保存在你自己浏览器里的 ROM，不会上传到服务器。</p>' +
          '<div class="card-tags"><span class="tag">仅自己可见</span></div>' +
          '<div class="card-foot">' +
            '<a class="btn btn-primary btn-sm" href="play.html?local=' + encodeURIComponent(key) + '">继续玩</a>' +
            '<button class="btn btn-ghost btn-sm" data-remove="' + escapeHtml(key) + '" style="margin-left:auto">删除</button>' +
          "</div>" +
        "</div>" +
      "</article>"
    );
  }

  async function renderBuiltin() {
    const box = $("#library");
    try {
      const res = await fetch("roms/games.json", { cache: "no-cache" });
      if (!res.ok) throw new Error("no manifest");
      const data = await res.json();
      BUILTIN = data.games || [];
    } catch (e) {
      BUILTIN = [];
    }

    const rail = $("#rail-ad");
    if (BUILTIN.length) {
      box.innerHTML = BUILTIN.map(cardHtml).join("");
      box.removeAttribute("data-loading");
    } else {
      box.innerHTML =
        '<div class="empty" style="grid-column:1/-1">' +
        "<p>站点还没有内置游戏。你可以直接拖一个 <code>.gba</code> 文件到页面任意位置，" +
        "文件只留在你自己的浏览器里。</p></div>";
    }
    const count = $("#lib-count");
    if (count) count.textContent = BUILTIN.length ? BUILTIN.length + " 款" : "0 款";

  }

  async function renderLocal() {
    const box = $("#local-library");
    if (!box) return;
    if (!Store.supported()) { box.closest("section").style.display = "none"; return; }
    let items = [];
    try {
      const keys = await Store.keys("roms");
      for (const k of keys) {
        const v = await Store.get("roms", k);
        if (v) items.push({ key: k, name: v.name, size: v.size, addedAt: v.addedAt });
      }
      items.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    } catch (e) { /* 忽略 */ }

    if (!items.length) { box.closest("section").style.display = "none"; return; }
    box.closest("section").style.display = "";
    box.innerHTML = items.map(localCardHtml).join("");
    $$("[data-remove]", box).forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.preventDefault();
        await Store.del("roms", btn.dataset.remove);
        toast("已删除");
        renderLocal();
      });
    });
  }

  /* ---------- 导入本地 ROM ---------- */
  function newKey() {
    return "local-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  }

  async function importFiles(files) {
    if (!Store.supported()) { toast("浏览器不支持本地保存，请用 Chrome/Edge/Safari"); return; }
    const list = Array.from(files || []).filter((f) => /\.(gba|agb|zip|7z)$/i.test(f.name));
    if (!list.length) { toast("请选择 .gba 文件"); return; }

    let firstKey = null;
    for (const f of list) {
      if (/\.(zip|7z)$/i.test(f.name)) { toast("压缩包需要先解压出 .gba 文件"); continue; }
      const key = newKey();
      await Store.put("roms", key, {
        name: f.name.replace(/\.gba$/i, ""),
        size: f.size,
        blob: f,
        addedAt: Date.now()
      });
      if (!firstKey) firstKey = key;
    }
    if (firstKey) {
      toast("已导入本地游戏");
      location.href = "play.html?local=" + encodeURIComponent(firstKey);
    }
  }

  function initDropzone() {
    const zone = $("#dropzone");
    const input = $("#rom-input");
    if (input) input.addEventListener("change", () => importFiles(input.files));
    const heroBtn = $("#pick-local");
    if (heroBtn) heroBtn.addEventListener("click", () => input && input.click());
    if (zone) zone.addEventListener("click", (e) => { if (e.target.tagName !== "A") input.click(); });

    ["dragenter", "dragover"].forEach((ev) => {
      document.addEventListener(ev, (e) => {
        e.preventDefault();
        if (zone) zone.classList.add("dragover");
      });
    });
    ["dragleave", "drop"].forEach((ev) => {
      document.addEventListener(ev, (e) => {
        e.preventDefault();
        if (ev === "drop" || e.target === document.documentElement) {
          if (zone) zone.classList.remove("dragover");
        }
      });
    });
    document.addEventListener("drop", (e) => {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        importFiles(e.dataTransfer.files);
      }
    });
  }

  /* ---------- 搜索 ---------- */
  function initSearch() {
    const box = $("#search");
    if (!box) return;
    box.addEventListener("input", () => {
      const q = box.value.trim().toLowerCase();
      let shown = 0;
      $$(".card").forEach((c) => {
        const hit = !q || (c.dataset.title || "").indexOf(q) >= 0;
        c.style.display = hit ? "" : "none";
        if (hit) shown++;
      });
      const n = $("#search-count");
      if (n) n.textContent = q ? "匹配 " + shown + " 款" : "";
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    renderBuiltin();
    renderLocal();
    initDropzone();
    initSearch();
  });
})();
