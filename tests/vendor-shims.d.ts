// Ambient shims for third-party packages whose real type declarations are not
// installed in the isolated type-check workspace. Only the surface used by the
// framework-free model/service layer is declared.
declare module 'react' {
  export type MutableRefObject<T> = { current: T };
  export type ReactNode = unknown;
  export type ReactElement = unknown;
  export type ChangeEvent<T> = { target: T };
  export type MouseEvent<T = Element> = { clientX: number; clientY: number };
  export type TouchEvent<T = Element> = { touches: Array<{ clientX: number; clientY: number }> };
  export type KeyboardEvent = { key: string; ctrlKey: boolean; preventDefault: () => void };
  export type ClipboardEvent = { clipboardData: DataTransfer | null };
  namespace React {
    type MutableRefObject<T> = { current: T };
    type ReactNode = unknown;
  }
  export function useCallback<T extends (...args: never[]) => unknown>(fn: T, deps?: unknown[]): T;
  export function useEffect(effect: () => void | (() => void), deps?: unknown[]): void;
  export function useRef<T>(initial: T): { current: T };
  export function useState<T>(initial: T): [T, (value: T | ((prev: T) => T)) => void];
  export function createElement(...args: unknown[]): unknown;
  const ReactDefault: unknown;
  export default ReactDefault;
}

declare module 'react/jsx-runtime' {
  export const Fragment: unknown;
  export function jsx(...args: unknown[]): unknown;
  export function jsxs(...args: unknown[]): unknown;
}

declare module 'lucide-react' {
  export const Undo: unknown;
  export const Copy: unknown;
  export const Download: unknown;
  export const Palette: unknown;
}

declare namespace JSX {
  interface IntrinsicElements {
    [elemName: string]: unknown;
  }
}
