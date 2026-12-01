/* ============================================================
   站点配置文件 —— 只需要改这一个文件
   ============================================================ */
window.SITE_CONFIG = {

  /* ---------- 基本信息 ---------- */
  name: "宝可梦改版 GBA 在线玩",
  tagline: "宝可梦改版（口袋妖怪改版）在线玩，不用装模拟器，打开网页就能玩",
  domain: "gba.suilang.cc",              // 站点域名（影响分享链接与搜索引擎收录）
  contactEmail: "contact@suilang.cc",    // 版权投诉 / 联系邮箱（Cloudflare 邮件路由转发到你的邮箱）

  /* ---------- 统计（可选） ---------- */
  // Cloudflare Web Analytics：Pages 后台开启后把 token 填这里
  cfAnalyticsToken: "",

  /* ---------- 广告 ---------- */
  // 广告位填「广告联盟给的 HTML/JS 代码片段」即可，留空则显示占位框。
  // 没填之前不会加载任何外部脚本，方便先上线观察。
  ads: {
    enabled: false,        // ← 上线拿到联盟代码后改成 true

    // 注入到 <head> 的代码（例如 AdSense 的 loader script）
    head: "",

    // 顶部通栏（建议 728x90 / 自适应）
    topBanner: "",

    // 正文里的信息流/矩形位（建议 336x280）
    inArticle: "",

    // 侧边栏竖幅（建议 160x600 / 300x600，仅在宽屏显示）
    sideRail: "",

    // 播放器下方
    belowPlayer: "",

    // 游戏开始前的贴片（由模拟器内置的 iframe 广告位实现）
    preRoll: {
      enabled: false,
      url: "",                    // 广告页/联盟 iframe 地址
      size: ["300px", "250px"],
      // 关闭按钮出现时间(毫秒)。-1 = 一直显示不自动关；0 = 不显示计时
      timer: 8000
    }
  },

  /* ---------- 播放器默认值（只影响「第一次来」的人，之后记住用户自己的选择） ---------- */
  player: {
    // 默认加速倍率：1 = 正常速度，2 / 4 / 8 = 倍速，0 = 不限速(MAX)
    defaultSpeed: 1,

    // 默认画面尺寸：按 GBA 原生 240×160 的倍数放大
    //   0 = 适应宽度（撑满容器）   1~5 = 整数倍
    defaultSize: 3,

    // 是否记住用户上次选的倍速和画面尺寸（true = 记住，建议保持开着）
    rememberChoices: true,

    // 还原敏感度（每秒存一个快照，数值越小越吃内存）
    rewindGranularity: 600,
    // 电池存档自动落盘间隔（秒）
    saveInterval: 30,
    // 是否允许联网对战（EmulatorJS 的实验功能，默认关）
    netplay: false
  }
};
