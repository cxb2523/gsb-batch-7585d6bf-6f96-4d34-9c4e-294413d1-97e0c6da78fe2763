/**
 * test/dom-mock.ts
 *
 * A minimal, dependency-free mock of the browser DOM pieces that Graphika
 * touches (window, document, HTMLCanvasElement and a Canvas 2D context). The
 * library only needs element lookup, event listener registration and the 2D
 * drawing API, so a full DOM implementation is unnecessary and keeps the test
 * suite runnable in a plain Node/vitest environment.
 */

export type RafCallback = (time: number) => void;

/**
 * A controllable `requestAnimationFrame` implementation. Callbacks are queued
 * instead of running automatically so tests can flush frames deterministically
 * (and assert on what gets cancelled).
 */
export class RafController {
    private queue = new Map<number, RafCallback>();
    private nextId = 1;
    private currentTime = 0;

    request = (callback: RafCallback): number => {
        const id = this.nextId++;
        this.queue.set(id, callback);
        return id;
    };

    cancel = (id: number): void => {
        this.queue.delete(id);
    };

    /** Number of frames currently waiting to run. */
    get pendingCount(): number {
        return this.queue.size;
    }

    /** Run every currently queued frame, advancing the mock clock. */
    flush(durationMs: number = 16): void {
        const entries = [...this.queue.entries()];
        this.queue.clear();
        this.currentTime += durationMs;
        for (const [, callback] of entries) {
            callback(this.currentTime);
        }
    }

    /** Run queued frames repeatedly until the queue is empty or the cap is hit. */
    flushAll(maxFrames: number = 1000): void {
        let frames = 0;
        while (this.queue.size > 0 && frames < maxFrames) {
            this.flush();
            frames++;
        }
    }

    install(): void {
        globalThis.requestAnimationFrame = this.request;
        globalThis.cancelAnimationFrame = this.cancel;
    }
}

type Listener = (event: unknown) => void;

/** Minimal Path2D mock: it only needs to accumulate path-building calls. */
export class MockPath2D {
    readonly calls: { name: string; args: unknown[] }[] = [];

    moveTo(...args: number[]): void {
        this.calls.push({ name: "moveTo", args });
    }

    lineTo(...args: number[]): void {
        this.calls.push({ name: "lineTo", args });
    }

    quadraticCurveTo(...args: number[]): void {
        this.calls.push({ name: "quadraticCurveTo", args });
    }

    bezierCurveTo(...args: number[]): void {
        this.calls.push({ name: "bezierCurveTo", args });
    }

    closePath(): void {
        this.calls.push({ name: "closePath", args: [] });
    }
}

/** Minimal EventTarget-style implementation backing the mock canvas. */
class MockEventTarget {
    private listeners = new Map<string, Set<Listener>>();

    addEventListener(type: string, listener: Listener): void {
        let set = this.listeners.get(type);
        if (!set) {
            set = new Set();
            this.listeners.set(type, set);
        }
        set.add(listener);
    }

    removeEventListener(type: string, listener: Listener): void {
        this.listeners.get(type)?.delete(listener);
    }

    /** Number of active listeners for an event type. */
    listenerCount(type: string): number {
        return this.listeners.get(type)?.size ?? 0;
    }

    /** Dispatch an event to every registered listener for its type. */
    dispatch(type: string, event: unknown): void {
        const set = this.listeners.get(type);
        if (!set) return;
        for (const listener of [...set]) {
            listener(event);
        }
    }
}

/**
 * A no-op CanvasRenderingContext2D. Every drawing method is stubbed and text
 * measurement returns a deterministic width based on string length so padding
 * calculations remain meaningful.
 */
export class MockCanvasRenderingContext2D {
    canvas: MockCanvas;
    fillStyle: string | CanvasGradient | CanvasPattern = "#000";
    strokeStyle: string | CanvasGradient | CanvasPattern = "#000";
    lineWidth = 1;
    lineDash: number[] = [];
    lineJoin = "miter";
    lineCap = "butt";
    globalAlpha = 1;
    textAlign: CanvasTextAlign = "start";
    textBaseline: CanvasTextBaseline = "alphabetic";
    font = "16px sans-serif";
    shadowColor = "transparent";
    shadowBlur = 0;
    shadowOffsetX = 0;
    shadowOffsetY = 0;

    /** Record of every drawing call, allowing assertions in tests. */
    calls: { name: string; args: unknown[] }[] = [];

    constructor(canvas: MockCanvas) {
        this.canvas = canvas;
    }

    private record(name: string, args: unknown[]): void {
        this.calls.push({ name, args });
    }

    save(): void {
        this.record("save", []);
    }

    restore(): void {
        this.record("restore", []);
    }

    scale(): void {
        this.record("scale", []);
    }

    setTransform(): void {
        this.record("setTransform", []);
    }

    translate(): void {
        this.record("translate", []);
    }

    clearRect(...args: number[]): void {
        this.record("clearRect", args);
    }

    fillRect(...args: number[]): void {
        this.record("fillRect", args);
    }

    strokeRect(...args: number[]): void {
        this.record("strokeRect", args);
    }

    beginPath(): void {
        this.record("beginPath", []);
    }

    closePath(): void {
        this.record("closePath", []);
    }

    moveTo(...args: number[]): void {
        this.record("moveTo", args);
    }

    lineTo(...args: number[]): void {
        this.record("lineTo", args);
    }

    arc(...args: number[]): void {
        this.record("arc", args);
    }

    quadraticCurveTo(...args: number[]): void {
        this.record("quadraticCurveTo", args);
    }

    bezierCurveTo(...args: number[]): void {
        this.record("bezierCurveTo", args);
    }

    fill(): void {
        this.record("fill", []);
    }

    stroke(): void {
        this.record("stroke", []);
    }

    setLineDash(dash: number[]): void {
        this.lineDash = [...dash];
        this.record("setLineDash", [dash]);
    }

    getLineDash(): number[] {
        return [...this.lineDash];
    }

    fillText(text: string, ...args: number[]): void {
        this.record("fillText", [text, ...args]);
    }

    strokeText(text: string, ...args: number[]): void {
        this.record("strokeText", [text, ...args]);
    }

    measureText(text: string): TextMetrics {
        // Deterministic width: each character is 8px.
        const width = String(text).length * 8;
        return {
            width,
            actualBoundingBoxLeft: 0,
            actualBoundingBoxRight: width,
            actualBoundingBoxAscent: 8,
            actualBoundingBoxDescent: 2,
            fontBoundingBoxAscent: 8,
            fontBoundingBoxDescent: 2,
            emHeightAscent: 8,
            emHeightDescent: 2,
            hangingBaseline: 0,
            alphabeticBaseline: 0,
            ideographicBaseline: 0,
        } as TextMetrics;
    }

    createLinearGradient(): CanvasGradient {
        return { addColorStop(): void {} } as CanvasGradient;
    }

    resetCalls(): void {
        this.calls = [];
    }

    /** All recorded calls matching a given method name. */
    callsNamed(name: string): { name: string; args: unknown[] }[] {
        return this.calls.filter((call) => call.name === name);
    }
}

/** Minimal HTMLCanvasElement mock. */
export class MockCanvas extends MockEventTarget {
    width: number;
    height: number;
    clientWidth: number;
    clientHeight: number;
    style: Record<string, string> = {};
    private context: MockCanvasRenderingContext2D;
    private boundingRect: DOMRect;

    constructor(width: number = 800, height: number = 600) {
        super();
        this.width = width;
        this.height = height;
        this.clientWidth = width;
        this.clientHeight = height;
        this.context = new MockCanvasRenderingContext2D(this);
        this.boundingRect = {
            x: 0,
            y: 0,
            top: 0,
            left: 0,
            right: width,
            bottom: height,
            width,
            height,
            toJSON(): unknown {
                return {};
            },
        } as DOMRect;
    }

    getContext(): MockCanvasRenderingContext2D {
        return this.context;
    }

    get nodeName(): string {
        return "canvas";
    }

    getBoundingClientRect(): DOMRect {
        return this.boundingRect;
    }
}

/** Minimal document mock that maps element ids to elements. */
export class MockDocument {
    private elements = new Map<string, MockContainer>();

    registerElement(id: string, element: MockContainer): void {
        this.elements.set(id, element);
    }

    getElementById(id: string): MockContainer | undefined {
        return this.elements.get(id);
    }
}

/** A container element (the graph's mount point) holding a canvas. */
export class MockContainer extends MockEventTarget {
    childNodes: MockCanvas[] = [];
    style: Record<string, string> = {};

    constructor(
        public readonly id: string,
        canvas: MockCanvas
    ) {
        super();
        this.childNodes = [canvas];
    }

    get nodeName(): string {
        return "div";
    }
}

export interface InstalledDom {
    document: MockDocument;
    window: { devicePixelRatio: number };
    raf: RafController;
    containers: Map<string, MockContainer>;
}

/**
 * Install the DOM/RAF globals required to construct a `BasicGraph`. Returns
 * handles that tests use to register canvases and control animation frames.
 */
export function installDomMock(): InstalledDom {
    const raf = new RafController();
    raf.install();

    const documentMock = new MockDocument();
    const windowMock = { devicePixelRatio: 1 };

    (globalThis as { document: unknown }).document = documentMock;
    (globalThis as { window: unknown }).window = windowMock;
    (globalThis as { Path2D: unknown }).Path2D = MockPath2D;

    return {
        document: documentMock,
        window: windowMock,
        raf,
        containers: new Map<string, MockContainer>(),
    };
}

/**
 * Register a canvas inside a uniquely-id'd container and return both. Mirrors
 * the real DOM expectation that `document.getElementById(id)` returns an
 * element containing a `<canvas>`.
 */
export function createGraphCanvas(
    dom: InstalledDom,
    id: string,
    width: number = 800,
    height: number = 600
): { container: MockContainer; canvas: MockCanvas } {
    const canvas = new MockCanvas(width, height);
    const container = new MockContainer(id, canvas);
    dom.document.registerElement(id, container);
    dom.containers.set(id, container);
    return { container, canvas };
}
