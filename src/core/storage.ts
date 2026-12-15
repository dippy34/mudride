// Safe localStorage wrapper (storage can be missing or throw in sandboxed frames).
const PREFIX = 'mudride:';
const mem = new Map<string, string>();

export function loadJSON<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(PREFIX + key);
    if (raw == null) return mem.has(key) ? (JSON.parse(mem.get(key)!) as T) : fallback;
    return JSON.parse(raw) as T;
  } catch {
    try { return mem.has(key) ? (JSON.parse(mem.get(key)!) as T) : fallback; } catch { return fallback; }
  }
}

export function saveJSON(key: string, value: unknown) {
  const str = JSON.stringify(value);
  mem.set(key, str);
  try { window.localStorage.setItem(PREFIX + key, str); } catch { /* quota or disabled */ }
}

export function removeKey(key: string) {
  mem.delete(key);
  try { window.localStorage.removeItem(PREFIX + key); } catch { /* ignore */ }
}
