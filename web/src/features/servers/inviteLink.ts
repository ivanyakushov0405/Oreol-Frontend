import type { MouseEvent } from 'react';
import { api, ApiError } from '../../shared/api';
import { t } from '../../shared/i18n';
import { readPreview, savePreview } from '../../shared/previewCache';
import type { ServerInvitePreview } from './ServerCard';

export const OPEN_SERVER_INVITE = 'oreol:open-server-invite';
export const INVITE_UNAVAILABLE = 'oreol:invite-unavailable';

export function reportInviteUnavailable(path: string, message: string) {
  previews.delete(path);
  savePreview(path, null, 0);
  window.dispatchEvent(new CustomEvent(INVITE_UNAVAILABLE, { detail: { path, message } }));
}

type PreviewEntry = { until: number; result: Promise<ServerInvitePreview>; preview?: ServerInvitePreview; failure?: string };
const previews = new Map<string, PreviewEntry>();

export function cachedInvitePreview(path: string) {
  const entry = previews.get(path);
  const preview = entry ? entry.preview : readPreview<ServerInvitePreview>(path);
  return preview && (!preview.expiresAt || Date.parse(preview.expiresAt) > Date.now()) ? preview : undefined;
}

export function cachedInviteFailure(path: string) {
  const entry = previews.get(path);
  if (entry?.failure) return entry.failure;
  if (entry?.preview?.expiresAt && Date.parse(entry.preview.expiresAt) <= Date.now()) return t('Приглашение истекло');
  return '';
}

export function loadInvitePreview(path: string) {
  const now = Date.now();
  const cached = previews.get(path);
  const expiresAt = cached?.preview?.expiresAt;
  if (cached && cached.until > now && (!expiresAt || Date.parse(expiresAt) > now)) return cached.result;
  const result = api<ServerInvitePreview>(path, { priority: 'high' });
  const entry: PreviewEntry = { until: now + 20_000, result, preview: cachedInvitePreview(path), failure: cached?.failure };
  if (!entry.preview) {
    void result.then((preview) => {
      if (preview.card.private) return;
      entry.preview = preview;
      previews.set(path, entry);
      if (previews.size > 100) previews.delete(previews.keys().next().value!);
      savePreview(path, preview, 60_000);
    }, () => undefined);
    return result;
  }
  previews.set(path, entry);
  if (previews.size > 100) previews.delete(previews.keys().next().value!);
  void result.then(
    (preview) => {
      if (preview.card.private) {
        if (previews.get(path) === entry) {
          previews.delete(path);
          savePreview(path, null, 0);
        }
        return;
      }
      entry.preview = preview;
      entry.failure = undefined;
      if (previews.get(path) === entry) savePreview(path, preview, 60_000);
    },
    (err) => {
      if (err instanceof ApiError && (err.status === 404 || err.status === 410)) {
        entry.preview = undefined;
        entry.failure = err.message;
        if (previews.get(path) === entry) savePreview(path, null, 0);
      } else if (previews.get(path) === entry) {
        previews.delete(path);
      }
    },
  );
  return result;
}

export function invitePreviewPath(url: string) {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== location.origin) return null;
    const serverId = /^\/servers\/([a-f0-9]{24})\/?$/.exec(parsed.pathname)?.[1];
    return serverId ? `/api/servers/${serverId}/join` : null;
  } catch {
    return null;
  }
}

export function openInviteLink(e: MouseEvent, path: string | null) {
  if (!path || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  window.dispatchEvent(new CustomEvent(OPEN_SERVER_INVITE, { detail: path }));
}
