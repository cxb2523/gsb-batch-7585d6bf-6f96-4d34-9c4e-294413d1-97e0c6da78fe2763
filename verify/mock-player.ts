/**
 * Minimal in-process Video.js player double + tiny DOM shim used by the
 * integration verification. It implements exactly the surface of the real
 * player that chapters.ts touches:
 *   log, isDisposed, readyState, one, duration, el, $, textTracks,
 *   remoteTextTracks, addRemoteTextTrack, removeRemoteTextTrack,
 *   getChild, addChild, on/off.
 *
 * No jsdom / browser required; runs under plain Node after esbuild bundling.
 */

class MockEventTarget {
  private readonly listeners = new Map<string, Set<(event?: unknown) => void>>();

  addEventListener(type: string, handler: (event?: unknown) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(handler);
  }

  removeEventListener(type: string, handler: (event?: unknown) => void): void {
    this.listeners.get(type)?.delete(handler);
  }

  dispatchEvent(type: string, event?: unknown): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const handler of [...set]) handler(event ?? { type });
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

export class MockTextTrack extends MockEventTarget {
  kind = '';
  mode: string = 'disabled';
  language = '';
  label = '';
  readonly cues: Array<{ startTime: number; endTime: number; text: string }> = [];
  activeCues: Array<{ startTime: number; endTime: number; text: string }> = [];

  addCue(cue: { startTime: number; endTime: number; text: string }): void {
    this.cues.push(cue);
  }
}

/** Array-like TextTrackList with EventTarget behavior (change events). */
export class MockTextTrackList extends Array<MockTextTrack> {
  private readonly target = new MockEventTarget();

  addEventListener(type: string, handler: (event?: unknown) => void): void {
    this.target.addEventListener(type, handler);
  }

  removeEventListener(type: string, handler: (event?: unknown) => void): void {
    this.target.removeEventListener(type, handler);
  }

  dispatchEvent(type: string, event?: unknown): void {
    this.target.dispatchEvent(type, event);
  }

  listenerCount(type: string): number {
    return this.target.listenerCount(type);
  }
}

class FakeClassList {
  private readonly tokens = new Set<string>();
  add(...tokens: string[]): void {
    tokens.forEach((t) => this.tokens.add(t));
  }
  remove(...tokens: string[]): void {
    tokens.forEach((t) => this.tokens.delete(t));
  }
  contains(token: string): boolean {
    return this.tokens.has(token);
  }
  /** Mirror the effect of setAttribute('class', ...) in a real DOM. */
  reset(tokens: string[]): void {
    this.tokens.clear();
    tokens.forEach((t) => this.tokens.add(t));
  }
}

function compoundMatches(element: FakeElement, compound: string): boolean {
  const classes = compound.split('.').filter(Boolean);
  return classes.every((c) => element.classList.contains(c));
}

function querySelectorAll(root: FakeElement, selector: string): FakeElement[] {
  const parts = selector.trim().split(/\s+/);
  const all: FakeElement[] = [];
  const walk = (el: FakeElement): void => {
    for (const child of el.children) {
      all.push(child);
      walk(child);
    }
  };
  walk(root);

  if (parts.length === 1) {
    return all.filter((el) => compoundMatches(el, parts[0]));
  }

  return all.filter((el) => {
    if (!compoundMatches(el, parts[parts.length - 1])) return false;
    let ancestor = el.parentNode;
    let pi = parts.length - 2;
    while (ancestor && pi >= 0) {
      if (compoundMatches(ancestor, parts[pi])) pi -= 1;
      ancestor = ancestor.parentNode;
    }
    return pi < 0;
  });
}

export class FakeElement {
  readonly tagName: string;
  readonly children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  readonly classList = new FakeClassList();
  readonly style: Record<string, string> = {};
  innerText = '';
  textContent = '';
  private readonly attributes = new Map<string, string>();

  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
  }

  setAttribute(name: string, value: unknown): void {
    this.attributes.set(name, String(value));
    // A real DOM reflects the class attribute into classList and vice versa;
    // the chapters code creates the label holder via setAttribute('class').
    if (name === 'class') {
      this.classList.reset(String(value).split(/\s+/).filter(Boolean));
    }
  }

  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? this.attributes.get(name)! : null;
  }

  appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    this.children.push(child);
    child.parentNode = this;
    return child;
  }

  removeChild(child: FakeElement): void {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.parentNode = null;
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  querySelector(selector: string): FakeElement | null {
    return querySelectorAll(this, selector)[0] ?? null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    return querySelectorAll(this, selector);
  }

  addEventListener(): void {
    /* elements do not receive listeners in the chapters path */
  }
  removeEventListener(): void {
    /* no-op */
  }
}

/** Install the minimal document/VTTCue globals the production code touches. */
export function installDomShim(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  if (!g.document) {
    g.document = { createElement: (tag: string) => new FakeElement(tag) };
  }
  if (!g.VTTCue) {
    g.VTTCue = class FakeVTTCue {
      constructor(
        public startTime: number,
        public endTime: number,
        public text: string
      ) {}
    };
  }
}

export interface MockChapterControl {
  name: string;
  options: { chapters: Array<{ startTime: number; endTime: number; label: string }> };
  disposed: boolean;
  dispose(): void;
}

export interface MockRemoteChapterTrack {
  kind: string;
  track: MockTextTrack;
}

export interface MockPlayer {
  player: Record<string, unknown>;
  root: FakeElement;
  textTrackList: MockTextTrackList;
  remoteTracks: MockRemoteChapterTrack[];
  controlsCreated: MockChapterControl[];
  logs: { warn: string[]; error: string[] };
  chaptersButtonUpdates: number;
  addSubtitle(lang: string, mode?: string): MockTextTrack;
  selectLanguage(lang: string): void;
  chapterTracks(): MockTextTrack[];
  currentChapterTrack(): MockTextTrack;
  liveChapterControl(): MockChapterControl | undefined;
  chapterDisplayElements(): FakeElement[];
  chapterLabelText(): string;
  fireCueChangeForCurrentChapter(index?: number): void;
  changeListenerCount(): number;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createMockPlayer(duration = 600): MockPlayer {
  installDomShim();

  // Minimal control-bar DOM: .vjs-control-bar > .vjs-spacer
  const root = new FakeElement('div');
  root.classList.add('video-js');
  const controlBarEl = new FakeElement('div');
  controlBarEl.classList.add('vjs-control-bar');
  const spacer = new FakeElement('div');
  spacer.classList.add('vjs-spacer');
  controlBarEl.appendChild(spacer);
  root.appendChild(controlBarEl);

  const textTrackList = new MockTextTrackList();
  const remoteTracks: MockRemoteChapterTrack[] = [];
  const controlsCreated: MockChapterControl[] = [];
  const logs = { warn: [] as string[], error: [] as string[] };
  let chaptersButtonUpdates = 0;
  let durationValue = duration;

  const chaptersButton = {
    update: () => {
      chaptersButtonUpdates += 1;
    },
  };
  const controlBar = {
    getChild: (name: string) => (name === 'ChaptersButton' ? chaptersButton : undefined),
  };
  const children = new Map<string, unknown>();
  children.set('ControlBar', controlBar);

  const player = {
    log: {
      info: (...args: unknown[]) => logs.warn.push(args.map(String).join(' ')),
      warn: (...args: unknown[]) => logs.warn.push(args.map(String).join(' ')),
      error: (...args: unknown[]) => logs.error.push(args.map(String).join(' ')),
      debug: () => {},
    },
    isDisposed: () => false,
    readyState: () => 1,
    one: () => {},
    duration: () => durationValue,
    el: () => root,
    $: (selector: string) => root.querySelector(selector),
    textTracks: () => textTrackList,
    remoteTextTracks: () => remoteTracks,
    addRemoteTextTrack: (options: { kind: string; default?: boolean }) => {
      const track = new MockTextTrack();
      track.kind = options.kind;
      track.mode = options.default ? 'showing' : 'hidden';
      const remote = { kind: options.kind, track };
      remoteTracks.push(remote);
      textTrackList.push(track);
      return remote;
    },
    removeRemoteTextTrack: (remote: MockRemoteChapterTrack) => {
      const remoteIndex = remoteTracks.indexOf(remote);
      if (remoteIndex >= 0) remoteTracks.splice(remoteIndex, 1);
      const trackIndex = textTrackList.indexOf(remote.track);
      if (trackIndex >= 0) textTrackList.splice(trackIndex, 1);
    },
    getChild: (name: string) => children.get(name) ?? undefined,
    addChild: (name: string, options: unknown) => {
      if (name === 'ChapterMarkersProgressBarControl') {
        const control: MockChapterControl = {
          name,
          options: options as MockChapterControl['options'],
          disposed: false,
          dispose() {
            this.disposed = true;
            children.delete(name);
          },
        };
        controlsCreated.push(control);
        children.set(name, control);
        return control;
      }
      return undefined;
    },
    on: () => {},
    off: () => {},
  };

  const api: MockPlayer = {
    player,
    root,
    textTrackList,
    remoteTracks,
    controlsCreated,
    logs,
    get chaptersButtonUpdates() {
      return chaptersButtonUpdates;
    },
    addSubtitle(lang: string, mode = 'disabled') {
      const track = new MockTextTrack();
      track.kind = 'subtitles';
      track.language = lang;
      track.mode = mode;
      textTrackList.push(track);
      return track;
    },
    selectLanguage(lang: string) {
      for (const track of textTrackList) {
        if (track.kind === 'subtitles' || track.kind === 'captions') {
          track.mode = 'disabled';
        }
      }
      const target = Array.from(textTrackList).find(
        (track) =>
          (track.kind === 'subtitles' || track.kind === 'captions') &&
          track.language === lang
      );
      if (!target) throw new Error(`MockPlayer: no subtitle track with language ${lang}`);
      target.mode = 'showing';
      textTrackList.dispatchEvent('change');
    },
    chapterTracks() {
      return remoteTracks.filter((r) => r.kind === 'chapters').map((r) => r.track);
    },
    currentChapterTrack() {
      const tracks = api.chapterTracks();
      if (tracks.length === 0) throw new Error('MockPlayer: no chapter track mounted');
      return tracks[tracks.length - 1];
    },
    liveChapterControl() {
      return children.get('ChapterMarkersProgressBarControl') as MockChapterControl | undefined;
    },
    chapterDisplayElements() {
      return root.querySelectorAll('.vjs-control-bar-chapter-display');
    },
    chapterLabelText() {
      const els = api.chapterDisplayElements();
      return els.length > 0 ? els[els.length - 1].innerText : '';
    },
    fireCueChangeForCurrentChapter(index = 0) {
      const track = api.currentChapterTrack();
      track.activeCues = [track.cues[index]];
      track.dispatchEvent('cuechange');
    },
    changeListenerCount() {
      return textTrackList.listenerCount('change');
    },
  };

  return api;
}
