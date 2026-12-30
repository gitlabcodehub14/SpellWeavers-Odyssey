let autoSaveTimer: number | null = null;

export async function loadState<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function saveState<T>(key: string, value: T): Promise<void> {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export async function deleteState(key: string): Promise<void> {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

export function registerAutoSave(
  getSnapshot: () => Record<string, unknown> | undefined,
  options: { intervalMs?: number } = {}
): () => void {
  if (autoSaveTimer !== null) {
    window.clearInterval(autoSaveTimer);
    autoSaveTimer = null;
  }
  const intervalMs = options.intervalMs ?? 12000;
  autoSaveTimer = window.setInterval(() => {
    const payload = getSnapshot();
    if (!payload) return;
    for (const [key, value] of Object.entries(payload)) {
      void saveState(key, value);
    }
  }, intervalMs);

  return () => {
    if (autoSaveTimer !== null) {
      window.clearInterval(autoSaveTimer);
      autoSaveTimer = null;
    }
  };
}

export interface TouchButtonConfig {
  label: string;
  key: string;
}

export interface TouchControlsConfig {
  dpad?: string;
  a?: TouchButtonConfig;
  b?: TouchButtonConfig;
  x?: TouchButtonConfig;
  y?: TouchButtonConfig;
  look?: (dx: number, dy: number) => void;
}

export function setTouchControls(_config: TouchControlsConfig | null): void {
  // No-op in standalone AI Studio runtime (keyboard, mouse, and Gamepad API remain active).
}
