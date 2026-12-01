<div align="center">

# 宝可梦改版 GBA 在线玩

**不用装模拟器，打开网页就能玩宝可梦改版（口袋妖怪改版）**
**Play Pokémon ROM hacks in your browser — no emulator, no install.**

### 👉 [gba.suilang.net](https://gba.suilang.net)

[![首页游戏库](screens/library.png)](https://gba.suilang.net)

<sub>首页游戏库 —— 点开即玩，不用注册、不用下载</sub>

</div>

---

## 这是什么

一个纯静态的网页版 GBA 掌机站。访客打开浏览器就能玩宝可梦改版 ——
不用下载模拟器、不用注册、手机上也能玩，存档直接存在自己的浏览器里。

这个仓库是**站点本身的前端代码**，用来交流怎么做这类站点。
仓库里**不含任何游戏文件**，也没有模拟器内核（那两样要自己准备，见下面「本地跑起来」）。

## 界面预览

**播放页**：倍速、画面档位、即时存档、金手指、全屏，全在上面那一条工具栏里。

![播放页：工具栏 + 游戏画面](screens/player.png)

| 即时存档 | 键位设置 |
| :---: | :---: |
| <img src="screens/save-slots.png" width="420"> | <img src="screens/keymap.png" width="420"> |
| 5 个槽位，每格带一张真实画面缩略图，全部存在访客自己的浏览器里 | 默认 <kbd>A</kbd>/<kbd>S</kbd> = A/B 键，<kbd>Q</kbd>/<kbd>W</kbd> = L/R，改过就记在这台设备上 |

**全屏**：有原生全屏就用原生全屏；iPhone Safari 上没有这个 API 时自动退化成「网页内全屏」，
画面始终按 3:2 显示，不会被拉变形。

![全屏](screens/fullscreen.png)

## 手机端

竖屏时虚拟手柄整体排在画面下方、一点都不挡画面；横过来点「🔳 全屏」就能拿到整屏画面。

| 竖屏 | 横屏 + 全屏 |
| :---: | :---: |
| <img src="screens/mobile-portrait.png" width="250"> | <img src="screens/mobile-landscape.png" width="520"> |

## 收录的改版与画面

| 封面 | 游戏 | 说明 |
| :---: | --- | --- |
| <img src="og/ultimate-emerald-5.jpg" width="170"> | **究极绿宝石 V-5** | 国人自制的大型绿宝石改版，覆盖地图、精灵、剧情与系统，支持 MEGA 进化和自定义难度 |
| <img src="og/dark-phantom-50ex-bw.jpg" width="120"> <img src="og/dark-phantom-50ex-dp.jpg" width="120"> | **漆黑的魅影 5.0EX 无尽混沌 · BW / DP** | 经典中文改版的两个分支，御三家与部分精灵分布不同，剧情扩充型 |
| <img src="og/pokemon-unbound-211-cn.jpg" width="170"> | **宝可梦解放 v2.1.1 汉化修订版** | 海外知名改版 Pokémon Unbound 的汉化版，原创地区与剧情 |
| <img src="og/rocket-edition-cn.jpg" width="170"> | **西班牙火箭队 一至五周目（汉化版）** | 以火箭队视角展开的改版，一周目到五周目剧情连贯 |

下面都是站上的真实游戏画面，点一张就能进站开玩。

### 究极绿宝石 V-5

<img src="shots/ultimate-emerald-5-1.png" width="200"> <img src="shots/ultimate-emerald-5-2.png" width="200"> <img src="shots/ultimate-emerald-5-3.png" width="200"> <img src="shots/ultimate-emerald-5-4.png" width="200">

### 漆黑的魅影 5.0EX 无尽混沌 · BW

<img src="shots/dark-phantom-50ex-bw-1.png" width="200"> <img src="shots/dark-phantom-50ex-bw-2.png" width="200"> <img src="shots/dark-phantom-50ex-bw-3.png" width="200"> <img src="shots/dark-phantom-50ex-bw-4.png" width="200">

### 漆黑的魅影 5.0EX 无尽混沌 · DP

<img src="shots/dark-phantom-50ex-dp-1.png" width="200"> <img src="shots/dark-phantom-50ex-dp-2.png" width="200"> <img src="shots/dark-phantom-50ex-dp-3.png" width="200">

### 宝可梦解放 v2.1.1 汉化修订版（Pokémon Unbound）

<img src="shots/pokemon-unbound-211-cn-1.png" width="200"> <img src="shots/pokemon-unbound-211-cn-2.png" width="200"> <img src="shots/pokemon-unbound-211-cn-3.png" width="200"> <img src="shots/pokemon-unbound-211-cn-4.png" width="200">

### 西班牙火箭队 一至五周目（汉化版）

<img src="shots/rocket-edition-cn-1.png" width="200"> <img src="shots/rocket-edition-cn-2.png" width="200"> <img src="shots/rocket-edition-cn-3.png" width="200"> <img src="shots/rocket-edition-cn-4.png" width="200">

## 功能

- ⚡ **倍速**：×1 / ×2 / ×4 / ×8 / MAX 不限速，按住 <kbd>Shift</kbd> 临时加速，松开恢复
- 🔄 **页内切换游戏**：播放页工具栏 / 标题栏的「切换游戏」可直接换一款，重新解析清单、重新准备 ROM 并重启模拟器，不用整页刷新；快速存档、5 个槽位、金手指勾选都按游戏 id 隔离，倍速与画面档位按游戏各自记忆；连续快速点选只保留最后一次，旧下载结果与 blob / 定时器都会释放
- 💾 **即时存档**：5 个槽位，每个带一张真实画面缩略图，全部存在访客自己的浏览器（IndexedDB）里
- 📁 **存档搬家**：`.sav` 电池存档一键导出 / 导入，能接着别的桌面模拟器玩
- ✨ **金手指**：内置常见改版的金手指列表，勾选即生效，也支持自己粘贴代码
- 🎮 **手机适配**：自动出现虚拟手柄；**竖屏时手柄整体排在画面下方、一点都不挡画面**，横屏画面能大出一倍多
- 🔳 **全屏**：能用原生全屏就用；iPhone Safari 没有这个 API 时自动退化成「网页内全屏」，画面始终按 3:2 显示、不会被拉变形
- ⌨️ **键位自定义**：默认 <kbd>A</kbd> = A 键、<kbd>S</kbd> = B 键、<kbd>Q</kbd>/<kbd>W</kbd> = L/R，改过就记在本机
- 📂 **本地 ROM**：把 `.gba` 文件拖进页面就能玩，**文件不上传**，只留在自己电脑上
- 📱 **响应式**：手机、平板、电脑同一套页面，没有单独 App

## 技术栈

| | |
| --- | --- |
| 模拟器 | [EmulatorJS](https://github.com/EmulatorJS/EmulatorJS) 4.2.3 + mGBA 内核（WebAssembly） |
| 前端 | 原生 HTML / CSS / JavaScript，**没有框架、没有构建步骤**，改完直接刷新就能看 |
| 托管 | Cloudflare Workers 静态资源 + 全球 CDN |
| 存档 | 浏览器 IndexedDB（`assets/store.js`） |
| 游戏文件 | gzip 压缩后交给浏览器解压 —— Cloudflare 单个文件上限 25 MiB，而 GBA ROM 是 32 MiB |

## 目录结构

```
├── index.html            首页：游戏库
├── play.html             播放页：模拟器 + 自建工具栏（倍速 / 存档槽 / 金手指）
├── assets/
│   ├── config.js         ★ 站点配置都在这一个文件里（站名、域名、邮箱、广告位）
│   ├── player.js         播放器逻辑：尺寸、倍速、存档、手机虚拟手柄排版、全屏
│   ├── store.js          存档库（IndexedDB）
│   ├── app.js            首页游戏库的渲染与搜索
│   ├── common.js         导航、页脚、百度统计这类全站通用脚本
│   └── style.css         全站样式
├── games/                每个游戏一个介绍页（SEO 用，脚本生成）
├── pages/                关于 / 版权与删除请求 / 隐私 / 条款
├── roms/games.json       ★ 游戏清单：标题、简介、金手指、截图、预设存档都在这
├── screens/              README 里的界面预览图（首页 / 播放页 / 手机端 / 全屏）
├── shots/  og/           站内游戏截图，以及分享到微信、Twitter 时用的缩略图
└── _headers  _redirects  Cloudflare 的响应头与跳转规则
```

## 本地跑起来

> ⚠️ 仓库里**没有**游戏文件，也**没有**模拟器内核，这两样要自己准备。

1. 克隆下来

   ```bash
   git clone https://github.com/lovehin/pokemon-gba-online.git
   cd pokemon-gba-online
   ```

2. 去 [EmulatorJS 的 Releases](https://github.com/EmulatorJS/EmulatorJS/releases) 下载 4.2.3，
   把解压出来的 `data/` 整个目录放进项目根目录（和 `index.html` 同级）。
   它没放进本仓库的原因：一是体积（3 MB 多），二是 `data/` 是 **GPL-3.0** 的第三方库，
   让它保持独立来源更干净。

3. 放入自己的游戏：把 `.gba` 压成 `.gba.gz` 放进 `roms/`，再到 `roms/games.json` 里照着
   已有的条目加一段（标题、简介、标签、金手指、截图路径）。

4. 起一个静态服务（浏览器直接打开 `file://` 不行，模拟器要读本地文件）：

   ```bash
   python3 -m http.server 8099
   ```

   然后打开 <http://127.0.0.1:8099>。

## 部署到 Cloudflare

`wrangler.jsonc` 已经配好了（无后缀地址自动对应同名 `.html`、找不到的地址回落到站内 404 页）：

```bash
npx wrangler deploy
```

绑定自己的域名：Cloudflare 控制台 → Workers & Pages → 你的 Worker → Settings → Domains & Routes。

两个踩过的坑，写在 `_redirects` 的注释里也有一份：

- **不要写** `/play → /play.html` 这类跳转。Cloudflare 会把 `/play.html` 自动归一成 `/play`，
  两边互指就会无限重定向，表现为「重定向次数过多」打不开。
- 改了 `assets/` 里的文件之后，记得把 HTML 里的 `?v=N` 一起 +1，否则老访客的浏览器会继续用旧缓存。

## 关于使用与版权

- 本仓库只包含**站点代码**，不含任何游戏本体、模拟器内核或存档。
- 线上站点只提供开源模拟器的网页运行环境，不制作、不销售、不主张任何游戏作品的权利。
  所有游戏名称、商标与内容版权归各自权利人所有（Nintendo / Game Freak / The Pokémon Company，
  以及各改版作者）。如权利人认为内容不当，请联系 **contact@suilang.cc**，我们会在 24 小时内处理。
- 这个仓库是拿出来给大家参考的：代码可以看、可以学、可以拿去改成自己的站点。
  但本站在运营的文案、页面设计、以及自己制作的分享图（`og/site.jpg` 等）请不要原样搬到别的域名上。

---

## English

A **static, framework-free front-end** for playing **Pokémon ROM hacks in the browser**,
built on [EmulatorJS](https://github.com/EmulatorJS/EmulatorJS) with the mGBA core (WebAssembly).

**▶ Play now: [gba.suilang.net](https://gba.suilang.net)** — the UI is in Chinese, and the games are
Chinese-localized ROM hacks (Ultimate Emerald V-5, Dark Phantom 5.0EX, Pokémon Unbound CN,
Team Rocket Edition CN).

Screenshots of the player, save slots, key remapping, fullscreen mode and the phone layout are in
[`screens/`](screens) and shown in the gallery above; in-game shots for each hack are in
[`shots/`](shots).

**This repository contains no ROMs and no emulator core — site code only.** You supply both:
drop EmulatorJS 4.2.3's `data/` folder into the project root, put your own `.gba.gz` files in
`roms/` and register them in `roms/games.json`, then `python3 -m http.server 8099`.

Features:

- Fast-forward up to unlimited (hold <kbd>Shift</kbd> for temporary turbo)
- 5 in-browser save states with real frame thumbnails, plus `.sav` import/export
- Built-in cheat code lists per hack
- **Phone-ready**: an on-screen gamepad that moves *below* the screen in portrait so it never
  covers the game, and a fullscreen mode that degrades gracefully where the Fullscreen API is
  missing (iPhone Safari) while keeping the 3:2 aspect ratio
- Remappable keys, drag-and-drop local ROMs (never uploaded), no build step anywhere

Licensing: the site code here is published for reference and learning — please don't redeploy this
site's copy and artwork as-is on another domain. Game names, trademarks and artwork belong to their
respective owners.
