// The plugin uses window timers (popout-window safe); give Node tests a window.
const g = globalThis as unknown as { window?: unknown };
if (typeof g.window === "undefined") g.window = globalThis;
export {};
