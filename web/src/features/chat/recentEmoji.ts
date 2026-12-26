import { REACTIONS } from '../../shared/model';

const unsavedRecent = new Map<number, string[]>();
const storageKey = (userId: number) => `oreol.recent-emoji.${userId}`;

function readRecentEmoji(userId: number): string[] {
  const unsaved = unsavedRecent.get(userId);
  if (unsaved) return unsaved;
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey(userId)) ?? '[]');
    if (Array.isArray(saved)) {
      return saved.filter((emoji): emoji is string => typeof emoji === 'string' && emoji.length > 0).slice(0, REACTIONS.length);
    }
  } catch {
    // Storage can be blocked or the saved value can be invalid.
  }
  return [];
}

export function rememberEmoji(userId: number, emoji: string) {
  const next = [emoji, ...readRecentEmoji(userId).filter((item) => item !== emoji)].slice(0, REACTIONS.length);
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(next));
    unsavedRecent.delete(userId);
  } catch {
    unsavedRecent.set(userId, next);
  }
}

export function quickReactions(userId: number): string[] {
  return [...new Set([...readRecentEmoji(userId), ...REACTIONS])].slice(0, REACTIONS.length);
}
