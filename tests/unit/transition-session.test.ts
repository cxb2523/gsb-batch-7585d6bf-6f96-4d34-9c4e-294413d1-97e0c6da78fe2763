// ==============================================
// TransitionSession 单元测试：
// 验证“切换模型 → 旧过渡循环失效、新会话从初始值重开、定时器取消、销毁隔离”
// ==============================================
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { Events } from '../../src/reall3d/events/Events';
import { RunLoopByFrame } from '../../src/reall3d/events/EventConstants';
import { TransitionSession, getTransitionSession } from '../../src/reall3d/meshs/splatmesh/TransitionSession';

/**
 * 构造一个最小帧总线：注册 RunLoopByFrame 后捕获回调，
 * 并按 SetupCommonUtils 中 RunLoopByFrame 的契约手动驱动帧
 * （注册即立即执行一次；每帧执行 run；continue 返回 false 后停止链）。
 */
function createFrameBus() {
    const events = new Events();
    const loops: Array<{ run: (n?: number) => void; cont: () => boolean }> = [];

    events.on(RunLoopByFrame, (fnRun: Function, fnIsContinue?: Function | null, _div?: number) => {
        const loop = {
            run: fnRun as (n?: number) => void,
            cont: (fnIsContinue as () => boolean) || (() => true),
        };
        loops.push(loop);
        loop.run(1); // 与真实实现一致：注册后立即跑一帧
        return loops;
    });

    let frame = 1;
    function pump(frames = 1) {
        for (let k = 0; k < frames; k++) {
            frame++;
            for (const loop of [...loops]) {
                loop.run(frame);
                if (!loop.cont()) {
                    const idx = loops.indexOf(loop);
                    if (idx >= 0) loops.splice(idx, 1);
                }
            }
        }
    }

    return { events, loops, pump };
}

describe('TransitionSession 加载会话隔离', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('同 Events 总线通过 WeakMap 共享同一个会话实例', () => {
        const events = new Events();
        expect(getTransitionSession(events)).toBe(getTransitionSession(events));
        expect(getTransitionSession(new Events())).not.toBe(getTransitionSession(new Events()));
    });

    it('新会话 beginLoad 后，旧帧循环的 run 不再执行、continue 为 false', () => {
        const bus = createFrameBus();
        const session = getTransitionSession(bus.events);
        const oldRun = vi.fn();
        const oldContinue = vi.fn(() => true);

        // 生产顺序：SplatLoadSessionReset → beginLoad()，之后过渡循环才注册
        session.beginLoad();
        const oldToken = session.runFrameLoop(bus.events, { run: oldRun, continue: oldContinue });
        expect(oldToken).toBe(1);
        // 注册时立即执行了一次
        expect(oldRun).toHaveBeenCalledTimes(1);

        // 模拟若干帧推进，旧循环正常运行
        bus.pump(3);
        expect(oldRun).toHaveBeenCalledTimes(4);

        // 切换模型：开始新的加载会话
        const newGen = session.beginLoad();
        expect(newGen).toBe(2);
        expect(session.isActive(oldToken)).toBe(false);

        // 旧循环即使被调度到下一帧，回调也必须短路
        bus.pump(2);
        expect(oldRun).toHaveBeenCalledTimes(4); // 没有新增调用

        // 会话裁决：旧 token 已失效（真实 RAF 链据此停止）
        expect(session.isActive(oldToken)).toBe(false);
        expect(oldContinue).toHaveBeenCalled();
    });

    it('新会话注册的帧循环在换代后正常推进，且绑定新代次', () => {
        const bus = createFrameBus();
        const session = new TransitionSession();

        session.beginLoad(); // gen=1（模拟首次 addModel 的 reset）
        const runA = vi.fn();
        const tokenA = session.runFrameLoop(bus.events, { run: runA, continue: () => true });
        expect(tokenA).toBe(1);
        expect(runA).toHaveBeenCalledTimes(1);
        bus.pump(2);
        expect(runA).toHaveBeenCalledTimes(3);

        // 再次切换
        session.beginLoad(); // gen=2
        bus.pump(2);
        expect(runA).toHaveBeenCalledTimes(3); // A 停

        const runB = vi.fn();
        const tokenB = session.runFrameLoop(bus.events, { run: runB, continue: () => true });
        expect(tokenB).toBe(2);
        expect(runB).toHaveBeenCalledTimes(1);
        bus.pump(5);
        expect(runB).toHaveBeenCalledTimes(6);
        expect(session.isActive(tokenB)).toBe(true);
    });

    it('setSessionTimeout 在会话换代时被取消，旧延迟回调不会执行', () => {
        const session = new TransitionSession();
        const oldFn = vi.fn();
        session.setSessionTimeout(oldFn, 100);
        vi.advanceTimersByTime(50);
        expect(oldFn).not.toHaveBeenCalled();

        session.beginLoad(); // 切换模型 → 清掉旧定时器
        vi.advanceTimersByTime(500);
        expect(oldFn).not.toHaveBeenCalled();

        const newFn = vi.fn();
        session.setSessionTimeout(newFn, 100);
        vi.advanceTimersByTime(100);
        expect(newFn).toHaveBeenCalledTimes(1);
    });

    it('dispose 后所有活动失效、定时器清除', () => {
        const session = new TransitionSession();
        const fn = vi.fn();
        const token = session.currentGeneration;
        session.setSessionTimeout(fn, 1000);
        session.dispose();
        expect(session.isActive(token)).toBe(false);
        vi.advanceTimersByTime(2000);
        expect(fn).not.toHaveBeenCalled();
    });

    it('clearSessionTimeout 可手动取消指定定时器', () => {
        const session = new TransitionSession();
        const fn = vi.fn();
        const id = session.setSessionTimeout(fn, 100);
        session.clearSessionTimeout(id);
        vi.advanceTimersByTime(200);
        expect(fn).not.toHaveBeenCalled();
    });
});
