# 连续切换模型 · 状态隔离本地样例

本目录是 Reall3dViewer 针对“连续 `addModel` 切换模型/场景时，旧加载与过渡过程不得污染新模型”
的**可在浏览器直接复现的本地样例**，并附带自动化验收测试（`../tests/e2e/switch-models.spec.ts`）。

## 1. 准备与启动

```bash
# 1) 安装依赖（仓库根目录）
npm ci

# 2) 生成两个本地微型 .splat 模型 + meta.json（已随仓库生成，可重复执行）
npm run gen:sample
#    产物：
#    public/sample-models/model-a.splat        360 点，暖色调球体（MODEL-A）
#    public/sample-models/model-a.meta.json    watermark=MODEL-A, showWatermark=true
#    public/sample-models/model-b.splat        320 点，冷色调立方体（MODEL-B）
#    public/sample-models/model-b.meta.json    watermark=MODEL-B, showWatermark=true

# 3) 启动样例专用 Vite（端口 3199，不自动开浏览器）
npm run dev:sample
```

浏览器打开：

- 人工观察 / 手动操作：<http://localhost:3199/sample/switch-models.html>
- 无头自动化（测试用，不自动加载）：<http://localhost:3199/sample/switch-models.html?manual=1>

> 样例默认用页面内的**本地字形桩**拦截 `https://reall3d.com/gsfont/api/getGaussianText`，
> 水印点阵离线即可生成；加 `?realwm=1` 可改用真实字形服务。

也可以用主开发服务器 `npm run dev`（端口 3100）后访问
<http://localhost:3100/sample/switch-models.html>（Vite 会直接服务 `sample/` 与 `public/`）。

## 2. 页面上有什么

- 左上控制面板：
  - **加载模型 A / 加载模型 B**：分别 `viewer.addModel('/sample-models/model-a.splat')` 与 B；
    `addModel` 会自动拉取同名 `.meta.json`（水印文字、`showWatermark`、质量/排序默认值）。
  - **自动交替 A ⇄ B**：A 过渡收尾后再切 B，循环验证。
  - **A 过渡中立即切 B（竞态）**：加载 A 后一旦采样到 `currentVisibleRadius > 0.03`
    立刻 `addModel(B)`，复现验收 A2。
  - **dispose() 后重建 Viewer**：`viewer.dispose()` 后在同一 `#gsviewer` 容器 `new Reall3dViewer(...)`
    并重新加载 A，对应验收 A5。
  - 质量级别 / 排序类型 / 点云模式 / 禁用加载过渡 + **应用 viewer.options()**：
    验证 `viewer.options()`（内部同步 `splatMesh.options()`）的写入落到当前新模型。
- 左上 HUD（每 6 帧刷新）：
  - `seq / gen`：本次加载序号与 `TransitionSession` 会话代次（每次 `addModel` +1）。
  - `watermark（缓存）`：`GetCachedWaterMark` 返回的当前水印文字，应随 A/B 切换为 `MODEL-A` / `MODEL-B`。
  - `pointMode uniform`、`shDegree uniform`、`quality / sort`、`disableTransition`。
  - `currentVisibleRadius` / `currentLightRadius` 数值与进度条。
- 右下/面板内**曲线图**：青色 = `currentVisibleRadius`（小场景圆圈扩大 reveal），
  紫色 = `currentLightRadius`（ModelCenterCirccle 光圈扫过），白色虚线 = 切换边界。
- 日志区：记录每次加载、竞态切换时的半径/代次、`OnSmallSceneShowDone` 收尾、options 写入与异常。

## 3. 如何观察“过渡重新开始、旧过渡停止”

### 肉眼 / 曲线

1. 先点 **加载模型 A**：画面先以点云模式出现一个从小变大的圆形揭示区域
   （青线 `currentVisibleRadius` 从 ~0.01 爬升），数据就绪后触发光圈过渡
   （紫线 `currentLightRadius` 从 `maxRadius*0.001` 扫到 `maxRadius`），
   结束时收敛为正常高斯模式，水印 `MODEL-A` 以黄色高斯文字显示。
2. 再点 **加载模型 B**：
   - **青线在切换边界处立即跌回 0 并从 ~0.01 重新爬升**——新模型完整重走加载过渡（验收 A1），
     而不是因为“上一轮已结束 / 一次性标志已置位”而直接静态显示；
   - **紫线同样从初始小半径重新扫一圈**；
   - 画面颜色/形状从暖橙球体变为冷蓝立方体，水印变为 `MODEL-B`，不残留 `MODEL-A` 文字（验收 A3）。
3. 点 **A 过渡中立即切 B（竞态）**：
   - 切换瞬间 A 的青/紫曲线**戛然而止**（旧 `RunLoopByFrame` 回调被会话代次短路，
     不再写共享 uniform）；
   - B 的曲线从 0 重新爬升。HUD 的 `gen` 加 1，日志打印竞态时刻 A 的半径与旧代次。

### 控制台 API（`window.__switchLab`）

页面把驱动/观察台暴露为 `window.__switchLab`，可在 DevTools Console 或自动化中使用：

```js
await window.__switchLab.load('A');                 // 加载 A，返回 seq
await window.__switchLab.waitSettled(1);            // 等 A 过渡收尾（OnSmallSceneShowDone）
await window.__switchLab.load('B');                 // 切 B
window.__switchLab.getState();
// { currentModel:'B', seq:2, generation:2,
//   visibleRadius: 1.23, lightRadius: 0.45, pointMode:false, showWaterMark:true,
//   shDegree:0, qualityLevel:5, sortType:1,
//   disableTransitionEffectOnLoad:false, watermark:'MODEL-B', canvasCount:1, ... }

window.__switchLab.trace;   // 逐帧采样 [{t,seq,gen,vr,lr,pm,sh}, ...]（环形 1500 条）
await window.__switchLab.raceSwitch();              // A 中途切 B 的竞态复现
window.__switchLab.applyOptions({ qualityLevel:3, sortType:2 });
await window.__switchLab.recreate();                // dispose + 同容器重建
```

判定要点（与自动化测试一致）：

- `trace` 中属于新 `seq` 的样本，其 `vr` 最小值 `< 0.05`（从初始值开始），
  且该 seq 内 `max(vr) > 0.5`、`max(lr) > 0.01`（过渡真实重放）；
- 新 seq 的样本全部属于同一个新 `gen`；旧代次 `session.isActive(oldGen) === false`；
- `getState().watermark` 等于新模型 meta 的 `watermark/name`；
- `applyOptions({qualityLevel:3})` 后 `getState().minPixelDiameter === 2`（L3 PC 档位），
  证明 options 写入到达当前模型材质/参数链路。

## 4. 自动化测试

```bash
# 纯逻辑单测（TransitionSession 代次失效/定时器取消 + 夹具校验）
npm test

# 浏览器端到端（首次需安装 Playwright Chromium：
#   npx playwright install chromium
# 或用本机 Chrome：CHROME_EXECUTABLE="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" npm run test:e2e）
npm run test:e2e
```

e2e 用例（`../tests/e2e/switch-models.spec.ts`）对应验收编号：

- **A1/A3/A4**：A 完整结束后切 B，断言 B 的半径曲线重放、水印换 B、options（quality/sort/point/disable）落地；
  并通过 `window.__switchLab.samplePixels()` 对 WebGL 画布做像素取色——A 画面暖橙像素占主导、
  B 画面冷蓝像素占主导（防止“状态字符串正确但画布仍是旧模型”的残留）；
- **A2**：A 过渡中途切 B，断言旧代次失效、旧半径停推、B 从初始值重开；
- **A5**：`dispose()` 后同容器 `new Reall3dViewer` + addModel，无 `pageerror`/`console.error`、canvas 唯一、水印为新实例的 B；
- **A6**：真实点击页面按钮完成 A⇄B 的 UI 冒烟。

> 样例的 Viewer 使用 `preserveDrawingBuffer: true` 的自定义 renderer，像素取色可随时进行；
> 自动化默认使用 Playwright 自带 Chromium + SwiftShader 软件 WebGL（`npm run test:e2e` 会自动
> 复用 3199 端口的样例服务，或由 Playwright 自行启动 `npm run dev:sample`）。

失败时 Playwright 会保留 trace 与截图（`test-results/`），并在 `test-results/e2e/*.png` 留有
A 完成后 / 竞态 / 重建后的画面截图。

## 5. 本次修复的源码要点（为什么旧过渡不会污染新模型）

- 新增 `src/reall3d/meshs/splatmesh/TransitionSession.ts`：按“加载会话代次”统一管理
  `RunLoopByFrame` 帧循环与 `setTimeout` 定时器/光圈进程；`SplatMesh.addModel` 每次触发
  新事件 `SplatLoadSessionReset`，`beginLoad()` 使上一代所有回调短路、清掉定时器与光圈进程。
- `SetupSplatMesh` 的 `SplatMeshCycleZoom` / `SplatMeshSwitchDisplayMode` 改为经由会话注册循环；
  会话重置时把 `currentVisibleRadius/currentLightRadius` uniform 归零，并按
  “新 meta → 显式 options 基线 → 默认（小场景点云开场）”重新收敛 pointcloudMode、
  disableTransitionEffectOnLoad、showWatermark 与质量去重状态。
- `SetupDataManager`：会话重置时复位 `triggerOnce/texture0/palettesUpdated/...` 并 abort 旧模型下载；
  合并泵、计数轮询、水印生成、延迟收尾定时器全部绑定会话/模型身份，旧任务不得写新模型。
- `Reall3dViewer`：`GetMeta/GetOrignMetaString` 改为 init 时注册一次、可变持有更新
  （修复重复 `on` 被 Events 丢弃导致一直返回旧 meta）；`GetRenderQualityLevel` 改为读当前
  `opts.qualityLevel`（修复每模型重复注册失败后排序 worker 用旧 meta 质量）；
  `options()` 把 pointcloudMode 同步到 `splatMesh.options` 基线；`dispose()` 停止渲染循环、
  移除拖拽监听并容错；`addModel/addScene` 在 await 后检查实例是否已销毁。
- `SetupSplatMesh` 材质上传层：`OnSmallSceneShowDone` 每轮会把 `dataTexture0/1` 等的
  `image.data` 置空以释放 CPU 备份，且分块上传游标 `lastLayer` 只增不减；同一 SplatMesh
  连续 `addModel` 时，新模型的纹理上传会抛 `null.set` 或跳过图层，导致画面残留旧模型。
  现在材质内部也监听 `SplatLoadSessionReset`，在新模型加载时复位 `lastLayer/isLastEmpty`
  并重建可写 backing 数组，Sgl/Dbl 上传处理另有 null 兜底。
