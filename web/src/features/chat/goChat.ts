import { api } from '../../shared/api';

export interface GoChatAuthor {
  id: string;
  username: string;
  display_name: string;
  avatar: boolean;
}

export interface GoChatAttachment {
  id: string;
  name: string;
  content_type: string;
  size: number;
  kind: 'image' | 'file';
}

export interface GoChatMessage {
  id: string;
  channel_id: string;
  seq: number;
  body: string;
  created_at: string;
  edited_at?: string | null;
  author: GoChatAuthor;
  attachments?: GoChatAttachment[];
}

type MessagePage = { messages: GoChatMessage[]; has_more: boolean };
type ChatChange =
  | { op: 'message' | 'message_edited'; channel_id: string; message: GoChatMessage }
  | { op: 'message_deleted'; channel_id: string; message_id: string }
  | { op: 'profile'; channel_id: string; profile: GoChatAuthor };
type SocketEvent = ChatChange
  | { op: 'subscribed'; channel_id: string }
  | { op: 'error'; error: string };

function messagesPath(channelId: string) {
  return `/api/channels/${encodeURIComponent(channelId)}/messages`;
}

export function listGoMessages(channelId: string, query: { before?: number; after?: number; limit?: number } = {}) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) params.set(name, String(value));
  }
  return api<MessagePage>(`${messagesPath(channelId)}?${params}`);
}

function messageBody(body: string, files: readonly File[], remove?: readonly string[]) {
  if (!files.length) return remove ? { body, remove } : { body };
  const form = new FormData();
  form.set('body', body);
  for (const file of files) form.append('file', file);
  for (const id of remove ?? []) form.append('remove', id);
  return form;
}

export function sendGoMessage(channelId: string, body: string, files: readonly File[] = []) {
  return api<GoChatMessage>(messagesPath(channelId), { method: 'POST', body: messageBody(body, files) });
}

export async function editGoMessage(
  channelId: string, messageId: string, body: string, remove: readonly string[] = [], files: readonly File[] = [],
) {
  const message = await api<GoChatMessage | Record<string, never>>(`${messagesPath(channelId)}/${encodeURIComponent(messageId)}`, {
    method: 'PATCH',
    body: messageBody(body, files, remove),
  });
  return message.id ? message : null;
}

export function deleteGoMessage(channelId: string, messageId: string) {
  return api<void>(`${messagesPath(channelId)}/${encodeURIComponent(messageId)}`, { method: 'DELETE' });
}

export function goMessageFileUrl(channelId: string, messageId: string, fileId: string) {
  return `${messagesPath(channelId)}/${encodeURIComponent(messageId)}/files/${encodeURIComponent(fileId)}`;
}

interface GoChatCallbacks {
  cursor(channelId: string): number | undefined;
  page(channelId: string, page: MessagePage, initial: boolean): void;
  change(event: ChatChange): void;
  error(error: unknown): void;
}

export function createGoChatSubscription(callbacks: GoChatCallbacks) {
  let socket: WebSocket | undefined;
  let channelId: string | undefined;
  let version = 0;
  let retry: ReturnType<typeof setTimeout>;
  let delay = 1000;
  let disposed = false;
  let pending: ChatChange[] | undefined;

  function subscribe() {
    if (!channelId || socket?.readyState !== WebSocket.OPEN) return;
    pending = [];
    socket.send(JSON.stringify({ op: 'subscribe', channel_id: channelId }));
  }

  async function synchronize(ws: WebSocket, channel: string, currentVersion: number) {
    const isCurrent = () => socket === ws && version === currentVersion && !disposed;
    let cursor = callbacks.cursor(channel);
    try {
      for (;;) {
        const page = await listGoMessages(channel, { after: cursor });
        if (!isCurrent()) return;
        callbacks.page(channel, page, cursor === undefined);
        if (cursor === undefined || !page.has_more) break;
        const next = page.messages.reduce((max, message) => Math.max(max, message.seq), cursor);
        if (next === cursor) {
          ws.close();
          return;
        }
        cursor = next;
      }
      const queued = pending;
      pending = undefined;
      queued?.forEach((event) => {
        if (isCurrent()) callbacks.change(event);
      });
      delay = 1000;
    } catch (error) {
      if (!isCurrent()) return;
      callbacks.error(error);
      ws.close();
    }
  }

  function connect() {
    if (disposed || !channelId) return;
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${location.host}/api/ws`);
    socket = ws;
    ws.onopen = subscribe;
    ws.onmessage = ({ data }) => {
      if (socket !== ws || disposed) return;
      const event = JSON.parse(data) as SocketEvent;
      if (event.op === 'error') {
        callbacks.error(event.error);
        return;
      }
      if (event.channel_id !== channelId) return;
      if (event.op === 'subscribed') {
        void synchronize(ws, event.channel_id, version);
      } else if (pending) {
        pending.push(event);
      } else {
        callbacks.change(event);
      }
    };
    ws.onclose = () => {
      if (socket !== ws || disposed) return;
      socket = undefined;
      retry = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 15000);
    };
  }

  return {
    select(channel: string) {
      if (disposed || channel === channelId) return;
      channelId = channel;
      version += 1;
      if (socket?.readyState === WebSocket.OPEN) subscribe();
      else if (!socket) {
        clearTimeout(retry);
        connect();
      }
    },
    close() {
      disposed = true;
      pending = undefined;
      clearTimeout(retry);
      socket?.close();
    },
  };
}
