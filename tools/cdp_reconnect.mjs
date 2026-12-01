// 断线重连名单/暴躁状态同步的端到端验收（?debug 钩子 + 真 Chrome + 真联机服）。
//
// 对应任务验收项 A1..A5：
//   A1 连接建立后按当前探针数据重发名单与暴躁集合（npcRosterSig/hotSentSig 与 farm 一致）；
//   A2 断线期间数据变化（增删节点/任务、CPU 越阈值）后重连，签名与 npcs 内容是最新集合；
//   A3 同一连接连续重复发送相同名单 → 服务端幂等（裸 WS 观察者数快照 ns id 多重集）；
//   A4 快照先于本地数据到达的鸡不永久丢弃，数据到位后补建；
//   A5 连续 ~3 秒不在快照里的鸡按超时规则 dispose 并从 npcs 删除。
//
// 用法: node tools/cdp_reconnect.mjs [页面URL] [CDP端口]
//   默认: http://127.0.0.1:8899/chicken/?debug&cc=JP&ws=ws://127.0.0.1:28910&nomodels
// 跑之前需要：MOCK_API=1 python mock/serve.py 8899 与 python server/farm_server.py --port 28910。
// 注意：在本工作台的隔离 shell 里启动 Chrome 时，要把 USERPROFILE/LOCALAPPDATA/TEMP 指回
//       真实用户目录，否则 Chromium 的 PathService 拿不到 LocalAppData、CDP 端口不起。
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const URL_ = process.argv[2] || 'http://127.0.0.1:8899/chicken/?debug&cc=JP&ws=ws://127.0.0.1:28910&nomodels';
const PORT = Number(process.argv[3] || 9414);
const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find(existsSync);
if (!CHROME) { console.error('no chrome found'); process.exit(1); }

// 从页面 URL 的 ws 参数推出观察者要连的地址（没有就用默认 28910）。
const wsParam = new URL(URL_).searchParams.get('ws') || 'ws://127.0.0.1:28910';
const OBS_WS = wsParam.replace(/\/$/, '') + (/\/ws$/.test(wsParam) ? '' : '/ws');

mkdirSync('shots', { recursive: true });
const profile = `${process.env.LOCALAPPDATA || process.env.TMPDIR || process.env.TEMP || '/tmp'}/cdp-reconnect-${Date.now()}`;
const proc = spawn(CHROME, [
  '--headless=new', '--remote-debugging-port=' + PORT, '--remote-allow-origins=*',
  `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
  '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--hide-scrollbars',
  '--window-size=1280,800', '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
], { stdio: 'ignore' });
// 任何提前退出/崩溃都带走本脚本启动的 Chrome（只用记录在案的 proc PID，不按进程名清理）
process.on('exit', () => { try { proc.kill(); } catch { /* ignore */ } });
process.on('uncaughtException', (e) => { console.error('FATAL', e); try { proc.kill(); } catch { } process.exit(2); });
// 总看门狗：健康跑完全程约 1 分钟；任何意外挂起都在 200s 后明确失败退出，而不是占着后台
const watchdog = setTimeout(() => {
  console.error('WATCHDOG: 重连验收超过 200s 未结束（某一步挂起）');
  try { proc.kill(); } catch { /* ignore */ }
  process.exit(4);
}, 200000);
watchdog.unref?.();

let wsUrl = null;
for (let i = 0; i < 80 && !wsUrl; i++) {
  await sleep(300);
  try { wsUrl = (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl; } catch { }
}
if (!wsUrl) { console.error('chrome 调试端口没起来'); try { proc.kill(); } catch { } process.exit(1); }
const ws = new WebSocket(wsUrl);
await new Promise((res) => ws.addEventListener('open', res));
let id = 0, sessionId = null;
const pending = new Map(), pageErrors = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') {
    pageErrors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  }
});
function send(method, params = {}, useSession = true) {
  const msg = { id: ++id, method, params };
  if (useSession && sessionId) msg.sessionId = sessionId;
  ws.send(JSON.stringify(msg));
  return new Promise((res) => pending.set(msg.id, res));
}
const target = await send('Target.createTarget', { url: 'about:blank' }, false);
sessionId = (await send('Target.attachToTarget', { targetId: target.result.targetId, flatten: true }, false)).result.sessionId;
await send('Runtime.enable'); await send('Page.enable');

async function evalJS(expr, awaitPromise = false) {
  // 单次 CDP 求值也要有看门狗：CDP 响应丢失时不能让整个测试永久挂住
  const work = (async () => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise });
    if (r.result?.exceptionDetails) {
      return { __error: r.result.exceptionDetails.text + ' ' + (r.result.exceptionDetails.exception?.description || '') };
    }
    return r.result?.result?.value;
  })();
  let timer;
  const timeout = new Promise((res) => { timer = setTimeout(() => res({ __error: 'eval-timeout' }), 20000); });
  try { return await Promise.race([work, timeout]); } finally { clearTimeout(timer); }
}
async function poll(expr, pred, { timeout = 15000, interval = 400 } = {}) {
  const t0 = Date.now();
  let last = undefined;
  while (Date.now() - t0 < timeout) {
    last = await evalJS(expr);
    if (last && !last.__error && pred(last)) return { ok: true, value: last, waited: Date.now() - t0 };
    await sleep(interval);
  }
  return { ok: false, value: last };
}

const results = [];
function check(label, ok, extra = '') {
  results.push({ label, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ' — ' + extra : ''}`);
}

// ---- Node 侧裸 WS 观察者：只收快照，用来从服务端真实下发内容核对 id 多重集 ----
const obs = new WebSocket(OBS_WS);
const obsSnaps = [];
let obsOpen = false;
obs.addEventListener('open', () => { obsOpen = true; obs.send(JSON.stringify({ t: 'hi', name: '重连验收观察者' })); });
obs.addEventListener('message', (ev) => {
  let m; try { m = JSON.parse(ev.data); } catch { return; }
  if (m.t === 's') { obsSnaps.push(m); if (obsSnaps.length > 40) obsSnaps.shift(); }
});
await new Promise((r) => { if (obsOpen) r(); else obs.addEventListener('open', () => r(), { once: true }); });
await sleep(300);

// 页面状态快照：签名 / farm 推导集合 / npcs 实际内容 / 血量与场景归属
const stateExpr = `(() => {
  const a = window.__farm;
  if (!a) return null;
  let roster = [];
  try { roster = JSON.parse(a.npcRosterSig || '[]'); } catch (e) { roster = []; }
  const farmIds = [...a.farm.nodes].map(n => 'n' + n.id)
    .concat([...a.farm.tasks.keys()].map(t => 't' + t));
  const hotExpected = [...a.farm.nodes].filter(n => a.farm.isAggressive(n)).map(n => 'n' + n.id).sort();
  return {
    mode: a.mode, netId: a.net ? a.net.id : null,
    rosterIds: roster.map(x => x.id),
    rosterKinds: Object.fromEntries(roster.map(x => [x.id, x.kind])),
    farmIds,
    hotSig: a.hotSentSig || '',
    hotExpected,
    npcIds: [...a.npcs.keys()],
    npcCount: a.npcs.size,
    hotFlags: [...a.npcs.values()].filter(n => String(n.id)[0] === 'n')
      .map(n => [n.id, !!(n.info && n.info.hot)]).sort(),
    hpOk: [...a.npcs.values()].every(n => n.hp == null || Math.round(n.chicken.hp) === Math.round(n.hp)),
    hpBad: [...a.npcs.values()]
      .filter(n => n.hp != null && Math.round(n.chicken.hp) !== Math.round(n.hp))
      .map(n => [n.id, n.hp, n.chicken.hp, n.kind]),
    sceneOk: [...a.npcs.values()].every(n => n.group.parent === a.scene),
    remotes: a.remotes.size,
    remoteNames: [...a.remotes.values()].map(r => r.name),
    remoteInScene: [...a.remotes.values()].every(r => r.chicken.group.parent === a.scene),
  };
})()`;

await send('Page.navigate', { url: URL_ });

// ---- 阶段 0（A1）：首连收敛，签名必须等于当前 farm 推导的名单/暴躁集合 ----
const ready = await poll(`!!(window.__farm && window.__farm.mode)`, (v) => v === true, { timeout: 30000 });
check('?debug 钩子 window.__farm 已挂上', ready.ok, JSON.stringify(ready.value));

const base = await poll(stateExpr,
  (s) => s && s.mode === 'online' && s.rosterIds.length >= 10 && s.npcCount >= s.rosterIds.length + 3
    && new Set(s.rosterIds).size === s.rosterIds.length,
  { timeout: 45000, interval: 500 });
check('A1 首连：进入 online，npcRosterSig 非空、id 无重复，npcs 数量 = 名单 + 鹅/狗',
  base.ok, base.ok ? `roster=${base.value.rosterIds.length} npcs=${base.value.npcCount}` : JSON.stringify(base.value).slice(0, 220));
if (!base.ok) {
  console.log('页面异常:', pageErrors.slice(0, 5).join('\n'));
  try { proc.kill(); } catch { }
  process.exit(1);
}
const B = base.value;
const baseRosterSet = new Set(B.rosterIds);
check('A1 npcRosterSig 内容严格由当前探针数据重建（= farm.nodes + farm.tasks，不含 g/d）',
  B.rosterIds.length === B.farmIds.length && B.farmIds.every((id) => baseRosterSet.has(id))
  && !B.rosterIds.some((id) => id[0] === 'g' || id[0] === 'd'),
  `sig=${JSON.stringify(B.rosterIds)} farm=${JSON.stringify(B.farmIds)}`);

const hot0 = await poll(stateExpr, (s) => s && s.hotSig === s.hotExpected.join(','), { timeout: 25000, interval: 500 });
check('A1 hotSentSig = 按当前探针数据算出的暴躁集合（不依赖模型是否已建）',
  hot0.ok, `sig="${hot0.value?.hotSig}" expected="${hot0.value?.hotExpected.join(',')}"`);
check('A1 npcs 里探针鸡暴躁标记与 farm 一致、名牌血量=快照血量、模型都在场景中',
  B.hotFlags.every(([id, hot]) => hot === B.hotExpected.includes(id)) && B.hpOk && B.sceneOk,
  `hotFlags=${JSON.stringify(B.hotFlags)} hpOk=${B.hpOk} hpBad=${JSON.stringify(B.hpBad)} sceneOk=${B.sceneOk}`);
// 裸观察者是第二条真实连接：页面 roster 处理应把它收进 remotes（这也顺带验收 remotes 实际内容）
check('?debug 可读 remotes 实际内容：观察者作为别的玩家出现在 remotes 且模型在场景',
  B.remotes >= 1 && B.remoteNames.includes('重连验收观察者') && B.remoteInScene,
  `remotes=${B.remotes} names=${JSON.stringify(B.remoteNames)} inScene=${B.remoteInScene}`);
await send('Page.captureScreenshot', { format: 'png' }).then((r) => {
  if (r.result?.data) writeFileSync('shots/reconnect-0-baseline.png', Buffer.from(r.result.data, 'base64'));
}).catch(() => { });

// ---- 阶段 1：模拟断开（干净关 socket → 客户端 onclose → drop 清场）----
const closed = await evalJS(`(() => { const a = window.__farm; if (!a.net.ws) return 'no-ws'; a.net.ws.close(); return 'closed'; })()`);
const dropped = await poll(stateExpr, (s) => s && s.mode === 'local' && s.npcCount === 0, { timeout: 10000, interval: 200 });
check('断开：客户端收到 close 后进入 local 并清空 npcs（旧鸡模型全部 dispose）',
  closed === 'closed' && dropped.ok, `close=${closed} state=${JSON.stringify(dropped.value && { mode: dropped.value.mode, npc: dropped.value.npcCount })}`);

// 先停掉数据轮询并等一个在途周期落地，避免改动被 6s 轮询冲掉（同 cdp_test 的手法）。
await evalJS(`(() => { const f = window.__farm.farm; f.refreshNodes = async () => {}; f.refreshPing = async () => {}; return true; })()`);
await sleep(1600);

// ---- 阶段 2（A2）：断线期间数据源变化：删一只基线节点 + 一个基线任务，
//      新增高 CPU 节点 n999 与任务 t888，并把一只保留节点 CPU 拉过阈值 ----
const mutation = await evalJS(`(() => {
  const a = window.__farm, f = a.farm;
  const nIds = f.nodes.map(n => n.id);
  const tIds = [...f.tasks.keys()];
  // 优先删 n7/t9（fixture 里的固定 id），否则删名单里最后一个
  const removedNodeId = nIds.includes(7) ? 7 : nIds[nIds.length - 1];
  const removedTaskId = tIds.includes(9) ? 9 : tIds[tIds.length - 1];
  f.nodes = f.nodes.filter(n => n.id !== removedNodeId);
  const heated = f.nodes.find(n => n.id !== removedNodeId) || f.nodes[0];
  const heatedId = heated ? heated.id : null;
  if (heated) heated.metrics = Object.assign({}, heated.metrics, { cpu: 99 });
  f.nodes.push({ id: 999, name: '断线新增节点', online: true, last_seen_ago: 0, country: 'XX',
    cpu_cores: 1, cpu_name: 'TEST CPU', mem_total: 2147483648, disk_total: 1000000000,
    metrics: { cpu: 90, mem_used: 104857600, mem_total: 2147483648, disk_used: 104857600,
      net_rx: 1000, net_tx: 1000, uptime: 12, procs: 1 } });
  if (removedTaskId != null) f.tasks.delete(removedTaskId);
  f.tasks.set(888, { id: 888, name: '断线新增任务', avg: 42, n: 3, loss: 0, best: null, worst: null,
    totalUp: 3, totalDown: 0, nUnit: '台' });
  f._emit();
  return { removedNodeId, removedTaskId, heatedId,
    postNodeIds: f.nodes.map(n => n.id), postTaskIds: [...f.tasks.keys()] };
})()`);
if (mutation?.__error) { console.log('mutation error', mutation.__error); process.exit(1); }
const removedN = `n${mutation.removedNodeId}`;
const removedT = mutation.removedTaskId == null ? null : `t${mutation.removedTaskId}`;
const heatedN = `n${mutation.heatedId}`;
const expectedPost = new Set(B.rosterIds);
expectedPost.delete(removedN);
if (removedT) expectedPost.delete(removedT);
expectedPost.add('n999');
expectedPost.add('t888');
check('A2 断线期间本地探针数据已变化（删 ' + removedN + (removedT ? '/' + removedT : '') + '，增 n999/t888，' + heatedN + ' CPU=99）',
  mutation.postNodeIds.includes(999) && !mutation.postNodeIds.includes(mutation.removedNodeId)
  && mutation.postTaskIds.includes(888)
  && (removedT === null || !mutation.postTaskIds.includes(mutation.removedTaskId)),
  JSON.stringify(mutation).slice(0, 260));

// ---- 阶段 3（A1/A2）：模拟重连（主动 connect，不等 15s 退避）----
await evalJS(`(() => { window.__farm.net.connect(); return true; })()`);
const after = await poll(stateExpr, (s) => s && s.mode === 'online' && s.netId !== B.netId
  && s.rosterIds.length === expectedPost.size
  && [...expectedPost].every((id) => s.rosterIds.includes(id))
  && !s.rosterIds.includes(removedN) && (!removedT || !s.rosterIds.includes(removedT))
  && s.hotSig === s.hotExpected.join(',')
  && s.hotSig.split(',').includes(heatedN) && s.hotSig.split(',').includes('n999'),
  { timeout: 20000, interval: 300 });
const A = after.value;
check('重连拿到新连接 id（新连接在服务端是一份全新 per-connection 状态）',
  !!A && A.netId !== B.netId, `旧=${B.netId} 新=${A ? A.netId : '?'}`);
check('A2 重连后 npcRosterSig = 断线期间的最新名单（按当前探针数据重建，增删都生效）',
  after.ok, A ? `sig=${JSON.stringify(A.rosterIds)}` : JSON.stringify(after).slice(0, 220));
check('A2 重连后 hotSentSig = 最新暴躁集合（CPU 越阈的 ' + heatedN + ' 与新增 n999 都在）',
  !!A && A.hotSig === A.hotExpected.join(',')
  && A.hotSig.split(',').includes(heatedN) && A.hotSig.split(',').includes('n999'),
  `hotSig="${A?.hotSig}" farmExpected="${A?.hotExpected.join(',')}"`);

// 等模型按新快照重建齐（服务端自养 g1/g2/d1 始终在 ns 里）
const rebuilt = await poll(stateExpr, (s) => s && s.npcCount === expectedPost.size + 3
  && [...expectedPost].every((id) => s.npcIds.includes(id))
  && ['g1', 'g2', 'd1'].every((id) => s.npcIds.includes(id))
  && !s.npcIds.includes(removedN) && (!removedT || !s.npcIds.includes(removedT))
  && s.hpOk && s.sceneOk,
  { timeout: 20000, interval: 400 });
const R = rebuilt.value;
check('A2 npcs 实际内容 = 最新名单 + 服务端鹅/狗：新增鸡出现、删除鸡消失、无重复 id',
  rebuilt.ok, R ? `npcIds=${JSON.stringify(R.npcIds)}` : JSON.stringify(rebuilt).slice(0, 220));
check('A2 每只探针鸡名牌暴躁标记与最新集合一致（' + heatedN + '/n999 暴躁，其余不暴躁）',
  !!R && R.hotFlags.every(([id, hot]) => (id === heatedN || id === 'n999') === hot),
  JSON.stringify(R?.hotFlags));
check('名牌血量与服务端快照血量一致、模型都挂在场景里（hpOk/sceneOk）',
  !!R && R.hpOk && R.sceneOk, `hpOk=${R?.hpOk} hpBad=${JSON.stringify(R?.hpBad)} sceneOk=${R?.sceneOk}`);
// drop 时 remotes 被清空；重连后服务端 roster 广播应把仍在线的观察者重新放回 remotes
const remoteBack = await poll(stateExpr,
  (s) => s && s.remotes >= 1 && s.remoteNames.includes('重连验收观察者') && s.remoteInScene,
  { timeout: 10000, interval: 400 });
check('重连后 remotes 重新同步：观察者那只别人的鸡被重建且在场景中',
  remoteBack.ok, JSON.stringify(remoteBack.value && { remotes: remoteBack.value.remotes, names: remoteBack.value.remoteNames }));
await send('Page.captureScreenshot', { format: 'png' }).then((r) => {
  if (r.result?.data) writeFileSync('shots/reconnect-1-after.png', Buffer.from(r.result.data, 'base64'));
}).catch(() => { });

// ---- 阶段 4（A3）：同一连接连发 3 次相同名单/暴躁集合 → 服务端幂等 ----
const dup = await evalJS(`(async () => {
  const a = window.__farm;
  const roster = JSON.parse(a.npcRosterSig || '[]');
  const hotIds = (a.hotSentSig || '').split(',').filter(Boolean);
  for (let i = 0; i < 3; i++) {
    a.net.send({ t: 'npcs', list: roster });
    a.net.send({ t: 'hot', ids: hotIds });
    await new Promise(r => setTimeout(r, 120));
  }
  return { rosterN: roster.length, hotIds };
})()`, true);
await sleep(1500);
const lastSnap = obsSnaps[obsSnaps.length - 1];
const nsIds = (lastSnap?.ns || []).map((e) => e[0]);
const counts = new Map();
for (const id of nsIds) counts.set(id, (counts.get(id) || 0) + 1);
const dupIds = [...counts.entries()].filter(([, n]) => n > 1).map(([id, n]) => `${id}×${n}`);
const nsProbeSet = new Set(nsIds.filter((id) => id[0] === 'n' || id[0] === 't'));
check('A3 同一连接重复发送相同名单后，服务端快照里每个 id 仍只有一只（不重复生成鸡）',
  !!lastSnap && dupIds.length === 0, `重复=${JSON.stringify(dupIds)}`);
check('A3 重复上报后服务端名单仍是最新集合（删除的不残留、新增的在）',
  expectedPost.size === nsProbeSet.size && [...expectedPost].every((id) => nsProbeSet.has(id))
  && !nsProbeSet.has(removedN) && (!removedT || !nsProbeSet.has(removedT)),
  `ns(n/t)=${JSON.stringify([...nsProbeSet].sort())}`);
check('A3 服务端快照仍带着自养的 g1/g2 与 d1', ['g1', 'g2', 'd1'].every((id) => counts.has(id)),
  `ns=${JSON.stringify(nsIds)}`);

// ---- 阶段 5（A4）：快照先到、本地数据缺失 → 不丢弃；数据到位 → 补建 ----
obs.send(JSON.stringify({ t: 'npcs', list: [{ id: 'n777', name: '竞态鸡', kind: 'probe' }] }));
await sleep(1600);
const raceMissing = await evalJS(`window.__farm.npcs.has('n777')`);
check('A4 服务端下发的鸡在本地数据里暂时找不到时不建空壳、也不被永久丢弃（地图中暂无）',
  raceMissing === false, `npcs.has(n777)=${raceMissing}`);
await evalJS(`(() => {
  const a = window.__farm;
  a.farm.nodes.push({ id: 777, name: '竞态补建鸡', online: true, last_seen_ago: 0, country: 'JP',
    cpu_cores: 1, cpu_name: 'RACE', metrics: { cpu: 12, mem_used: 1, mem_total: 2147483648,
      disk_used: 1, net_rx: 1, net_tx: 1, uptime: 1, procs: 1 } });
  a.farm._emit();
  return true;
})()`);
const raceBuilt = await poll(`(() => {
  const n = window.__farm.npcs.get('n777');
  return n ? { has: true, inScene: n.group.parent === window.__farm.scene, title: n.info && n.info.title } : { has: false };
})()`, (s) => s && s.has === true && s.inScene === true && s.title === '竞态补建鸡',
  { timeout: 10000, interval: 300 });
check('A4 本地探针数据到位后，之前下发的鸡能补建出模型并填上名牌', raceBuilt.ok, JSON.stringify(raceBuilt.value));
// 观察者这份临时名单清掉（浏览器自己的 roster 现在也包含 n777，服务端仍保留）
obs.send(JSON.stringify({ t: 'npcs', list: [] }));

// ---- 阶段 6（A5）：t888 连续 ~3 秒不在快照 → 超时收模型 + dispose 释放 ----
const timeoutPrep = await evalJS(`(() => {
  const a = window.__farm;
  const victim = a.npcs.get('t888');
  if (!victim) return { ok: false };
  window.__t888 = victim;                 // 留引用，删除后查模型是否已离场景/释放
  a.farm.tasks.delete(888);                // 数据源删掉任务 → 下一次 roster 不再上报 t888
  a.farm._emit();
  return { ok: true };
})()`);
const timeoutGone = await poll(`({ has: window.__farm.npcs.has('t888'), parent: window.__t888 ? window.__t888.group.parent : 'no-ref' })`,
  (s) => s && s.has === false, { timeout: 9000, interval: 300 });
await sleep(300);
const released = await evalJS(`(() => {
  const v = window.__t888;
  if (!v) return { ref: false };
  return { ref: true, groupParent: v.group.parent, chickenParent: v.chicken.group.parent, ringNull: v.ring === null };
})()`);
check('A5 t888 连续约 3 秒未出现在快照后被按现有超时规则从 npcs 删除',
  timeoutPrep?.ok === true && timeoutGone.ok, JSON.stringify(timeoutGone.value));
check('A5 被收掉的鸡模型已移出场景并释放（dispose：group 离场景、ring 回收）',
  released && released.ref === true && released.groupParent === null && released.chickenParent === null,
  JSON.stringify(released));

// ---- 控制台异常兜底 ----
await sleep(500);
const fatalErrors = pageErrors.filter((e) => e && !/WebSocket connection to .* failed/.test(e));
check('页面没有未捕获异常（CDP Runtime.exceptionThrown）', fatalErrors.length === 0, fatalErrors.slice(0, 3).join(' | '));

console.log('\n--- 结果 ---');
const fails = results.filter((r) => !r.ok);
console.log(`=== ${results.length - fails.length}/${results.length} 通过 ===`);
if (fails.length) console.log('失败：' + fails.map((f) => f.label).join('；'));

// ---- 清理：先关观察者 WS，再按记录的 PID 树收掉本脚本启动的 Chrome；
//      不要在关闭 CDP 连接之后再 await CDP 命令（响应永远不会回来，进程会挂住）。 ----
try { obs.close(); } catch { /* ignore */ }
try { proc.kill(); } catch { /* ignore */ }
if (process.platform === 'win32' && proc.pid) {
  try { spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignore */ }
}
try { ws.close(); } catch { /* ignore */ }
clearTimeout(watchdog);
process.exit(fails.length ? 1 : 0);
