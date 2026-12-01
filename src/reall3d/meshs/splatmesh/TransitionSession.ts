// ==============================================
// Copyright (c) 2025 reall3d.com, MIT license
// ==============================================
import { Events } from '../../events/Events';
import { RunLoopByFrame } from '../../events/EventConstants';

/**
 * 一次模型/场景加载的过渡状态基线。
 * 由 SplatMesh 在 addModel 时根据“显式配置”（构造参数 / options() 写入）生成，
 * 不包含上一轮过渡动画运行期间被改写过的运行时值。
 */
export interface LoadBaseline {
    /** 新模型加载开始时的点云/正常模式（小场景默认 true：先点云渐进 reveal） */
    pointcloudMode: boolean;
    /** 新模型是否禁用加载过渡特效 */
    disableTransitionEffectOnLoad: boolean;
}

export interface FrameLoopOptions {
    /** 每帧执行的回调（被会话失效保护包裹：旧会话不会再触碰渲染状态） */
    run: (frameCount?: number) => void | Promise<void>;
    /**
     * 是否继续请求下一帧；返回 false 停止循环。
     * 除自身条件外，会话换代 / dispose 后循环会被强制停止。
     */
    continue?: () => boolean;
    /** 帧分频（对应 RunLoopByFrame 的 div 参数，0 表示每帧） */
    div?: number;
}

export interface SwitchProcess {
    /** 外部置 true 后该光圈进程立即停止推进 */
    stop: boolean;
}

interface TrackedTimer {
    id: ReturnType<typeof setTimeout>;
    token: number;
}

/**
 * 管理单个 SplatMesh 实例上“按加载会话隔离”的过渡动画生命周期。
 *
 * 背景：SplatMesh 会被同一个 viewer 反复用于 addModel/addScene（实例不重建），
 * 而 SplatMeshCycleZoom / SplatMeshSwitchDisplayMode 里的 RunLoopByFrame 链
 * 以及屏幕中心过渡的 setTimeout 原本只靠各自闭包里的 stop/disposed 收尾，
 * 切换模型时旧循环可能仍在推进共享 uniform（currentVisibleRadius /
 * currentLightRadius），新模型也可能因上一轮的一次性标志（triggerOnce、
 * isSmallSceneShowDone、已 resolved 的计数 Promise 等）而跳过加载过渡。
 *
 * 本控制器用“会话代次（generation）”统一裁决：
 * - beginLoad() 在每次新模型加载时递增代次，并取消所有受管帧循环/定时器/光圈进程；
 * - 通过 runFrameLoop 注册的回调在旧代次下直接短路，绝不再写 uniform；
 * - setSessionTimeout 注册的定时器在换代时 clearTimeout，回调也带代次校验；
 * - SwitchProcess 列表在换代时全部 stop，旧光圈进程不再推进 currentLightRadius。
 *
 * 纯逻辑、不依赖 WebGL/DOM（定时器句柄类型按最小结构声明），可直接单测。
 */
export class TransitionSession {
    /** 当前加载会话代次，从 0 开始；每次 beginLoad 后 +1 */
    private generation: number = 0;
    /** 实例是否已销毁 */
    private disposed: boolean = false;
    /** 受管定时器（屏幕中心过渡等） */
    private timers: Set<TrackedTimer> = new Set();
    /** 光圈过渡进程（ModelCenterCirccle） */
    private switchProcesses: Set<SwitchProcess> = new Set();

    /** 当前代次 */
    public get currentGeneration(): number {
        return this.generation;
    }

    /** 会话是否仍有效（未销毁且代次匹配） */
    public isActive(token: number): boolean {
        return !this.disposed && token === this.generation;
    }

    /**
     * 开始一次新的加载会话：使上一代所有过渡循环/定时器/光圈进程失效。
     * @returns 新的代次 token
     */
    public beginLoad(): number {
        this.generation += 1;
        this.cancelAllTimers();
        this.cancelSwitchProcesses();
        return this.generation;
    }

    /**
     * 注册一个按帧执行的循环（经由事件总线的 RunLoopByFrame 驱动）。
     * 循环自动绑定当前代次：换代或销毁后，run 不再执行、continue 返回 false。
     * @returns 该循环绑定的代次 token
     */
    public runFrameLoop(events: Events, options: FrameLoopOptions): number {
        const token = this.generation;
        const { run, continue: fnIsContinue, div = 0 } = options;

        const wrappedRun = (frameCount?: number) => {
            // 关键：旧会话的最后一帧也不能再推进新模型的 uniform
            if (!this.isActive(token)) return;
            run(frameCount);
        };
        const wrappedContinue = (): boolean => {
            if (!this.isActive(token)) return false;
            return fnIsContinue ? !!fnIsContinue() : true;
        };

        events.fire(RunLoopByFrame, wrappedRun, wrappedContinue, div);
        return token;
    }

    /**
     * 注册一个与会话绑定的 setTimeout；换代/dispose 时自动清除，
     * 且回调执行前再次校验代次，避免旧过渡延迟回调污染新模型。
     */
    public setSessionTimeout(fn: () => void, delay?: number): ReturnType<typeof setTimeout> {
        const token = this.generation;
        const tracked: TrackedTimer = { id: null as unknown as ReturnType<typeof setTimeout>, token };
        const id = setTimeout(() => {
            this.timers.delete(tracked);
            if (!this.isActive(token)) return;
            fn();
        }, delay);
        tracked.id = id;
        this.timers.add(tracked);
        return id;
    }

    /** 取消指定定时器（若仍受管） */
    public clearSessionTimeout(id: ReturnType<typeof setTimeout>): void {
        for (const t of this.timers) {
            if (t.id === id) {
                clearTimeout(t.id);
                this.timers.delete(t);
                return;
            }
        }
        clearTimeout(id);
    }

    /** 创建并登记一个光圈过渡进程；新会话开始或被新切换取代时会被 stop */
    public createSwitchProcess<T extends SwitchProcess = SwitchProcess>(process: T): T {
        this.switchProcesses.add(process);
        return process;
    }

    /** 停止并移除全部光圈进程（切换模型 / 新一轮光圈切换时调用） */
    public cancelSwitchProcesses(): void {
        this.switchProcesses.forEach(p => (p.stop = true));
        this.switchProcesses.clear();
    }

    /** 从受管集合移除一个已自然结束的光圈进程 */
    public removeSwitchProcess(process: SwitchProcess): void {
        this.switchProcesses.delete(process);
    }

    /** 销毁：停止一切受管活动，之后 isActive 恒为 false */
    public dispose(): void {
        this.disposed = true;
        this.cancelAllTimers();
        this.cancelSwitchProcesses();
    }

    private cancelAllTimers(): void {
        this.timers.forEach(t => clearTimeout(t.id));
        this.timers.clear();
    }
}

/**
 * 每个 SplatMesh 的事件总线对应一个 TransitionSession 实例。
 * setupDataManager 与 setupSplatMesh 分别在不同模块中注册事件，
 * 通过 WeakMap 共享同一会话，避免改 setup 函数签名。
 */
const sessionMap: WeakMap<Events, TransitionSession> = new WeakMap();

export function getTransitionSession(events: Events): TransitionSession {
    let session = sessionMap.get(events);
    if (!session) {
        session = new TransitionSession();
        sessionMap.set(events, session);
    }
    return session;
}
