/* ============================================================
   公共脚本：小工具函数、导航、广告位注入
   ============================================================ */
(function () {
  const CFG = window.SITE_CONFIG || {};

  window.$ = (sel, root) => (root || document).querySelector(sel);
  window.$$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  window.escapeHtml = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  };

  window.formatBytes = function (bytes) {
    if (!bytes && bytes !== 0) return "—";
    const u = ["B", "KB", "MB", "GB"];
    let i = 0, n = bytes;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i === 0 ? n : n.toFixed(n >= 100 ? 0 : 1)) + " " + u[i];
  };

  window.formatTime = function (ts) {
    if (!ts) return "—";
    const d = new Date(ts), p = (n) => String(n).padStart(2, "0");
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) +
           " " + p(d.getHours()) + ":" + p(d.getMinutes());
  };

  window.toast = function (msg, ms) {
    let box = document.getElementById("toast");
    if (!box) {
      box = document.createElement("div");
      box.id = "toast";
      box.style.cssText =
        "position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:300;" +
        "background:#1d2532;border:1px solid #33404f;color:#e7edf5;padding:10px 18px;" +
        "border-radius:10px;font-size:.88rem;box-shadow:0 10px 30px rgba(0,0,0,.5);" +
        "opacity:0;transition:opacity .18s ease;pointer-events:none;max-width:80vw;text-align:center";
      document.body.appendChild(box);
    }
    box.textContent = msg;
    box.style.opacity = "1";
    clearTimeout(box._t);
    box._t = setTimeout(() => { box.style.opacity = "0"; }, ms || 2200);
  };

  /* ---------- 导航 ---------- */
  function initNav() {
    const btn = $(".menu-toggle"), nav = $(".nav");
    if (btn && nav) btn.addEventListener("click", () => nav.classList.toggle("open"));

    // 高亮当前页
    const here = location.pathname.split("/").pop() || "index.html";
    $$(".nav a").forEach((a) => {
      const target = (a.getAttribute("href") || "").split("/").pop();
      if (target && target === here) a.classList.add("active");
    });
  }

  /* ---------- 广告位 ---------- */
  // 侧边栏里没有真正填上广告时，把整列一起收掉。
  // 否则 .layout-with-rail 的 grid 会一直给右侧留 300px 的空白。
  function collapseEmptyRails() {
    $$(".layout-with-rail").forEach((layout) => {
      const rail = $(".side-rail", layout);
      if (!rail) return;
      const filled = $$(".ad", rail).some((n) =>
        n.dataset.filled === "1" && getComputedStyle(n).display !== "none");
      rail.hidden = !filled;
      layout.classList.toggle("no-rail", !filled);
    });
  }

  function initAds() {
    const ads = (CFG.ads || {});
    if (!ads.enabled) {
      // 还没接入广告联盟：占位框、侧边栏整列都收起来，页面上不留空框也不留空白
      $$(".ad").forEach((n) => { n.style.display = "none"; });
      collapseEmptyRails();
      return;
    }
    if (ads.head) {
      const box = document.createElement("div");
      box.innerHTML = ads.head;
      Array.from(box.childNodes).forEach((n) => document.head.appendChild(n));
    }
    const map = {
      topBanner: ".ad-slot-top",
      inArticle: ".ad-slot-inline",
      sideRail: ".ad-slot-rail",
      belowPlayer: ".ad-slot-below-player"
    };
    Object.keys(map).forEach((key) => {
      const code = ads[key];
      if (!code) return;
      $$(map[key]).forEach((node) => {
        node.innerHTML = code;
        node.dataset.filled = "1";
      });
    });
    // 没拿到代码的位子直接收起来，避免留白
    $$(".ad").forEach((n) => {
      if (n.dataset.filled !== "1") n.style.display = "none";
    });
    collapseEmptyRails();
  }

  /* ---------- 统计 ---------- */
  function initAnalytics() {
    if (!CFG.cfAnalyticsToken) return;
    const s = document.createElement("script");
    s.defer = true;
    s.src = "https://static.cloudflareinsights.com/beacon.min.js";
    s.setAttribute("data-cf-beacon", JSON.stringify({ token: CFG.cfAnalyticsToken }));
    document.head.appendChild(s);
  }

  /* ---------- 品牌名注入 ---------- */
  function initBrand() {
    if (CFG.name) {
      $$("[data-site-name]").forEach((n) => { n.textContent = CFG.name; });
      if (document.title.indexOf("%SITE%") >= 0) {
        document.title = document.title.replace("%SITE%", CFG.name);
      }
    }
    $$("[data-contact-email]").forEach((n) => {
      n.textContent = CFG.contactEmail || "";
      if (n.tagName === "A") n.href = "mailto:" + (CFG.contactEmail || "");
    });
    $$("[data-year]").forEach((n) => { n.textContent = new Date().getFullYear(); });
  }

  document.addEventListener("DOMContentLoaded", () => {
    initNav(); initBrand(); initAds(); initAnalytics();
  });
})();
