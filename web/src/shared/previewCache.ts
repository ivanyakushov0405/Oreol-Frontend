import { slowLoadingPreview } from './loadingPreview';

const KEY = 'oreol.preview-cache';
const LIMIT = 80;
type Entry = { value: unknown; until: number };

function entries(): [string, Entry][] {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? '[]');
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

export function readPreview<T>(key: string): T | undefined {
  if (slowLoadingPreview) return undefined;
  const entry = entries().find(([id]) => id === key)?.[1];
  return entry && entry.until > Date.now() ? entry.value as T : undefined;
}

export function savePreview(key: string, value: unknown, ttl: number) {
  if (slowLoadingPreview) return;
  try {
    const now = Date.now();
    const saved = entries().filter(([id, entry]) => id !== key && entry.until > now);
    if (ttl > 0) saved.push([key, { value, until: now + ttl }]);
    sessionStorage.setItem(KEY, JSON.stringify(saved.slice(-LIMIT)));
  } catch {
    // Previews still work when storage is disabled.
  }
}

export function clearSavedPreviews() {
  try { sessionStorage.removeItem(KEY); } catch { /* Storage is unavailable. */ }
}
