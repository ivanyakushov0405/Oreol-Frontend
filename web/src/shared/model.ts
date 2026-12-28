import { lang, t } from './i18n';
import type { ImageFraming } from './api';

export type Status = 'online' | 'idle' | 'dnd' | 'offline';

export interface Channel {
  id: string;
  name: string;
  welcome?: boolean;
  kind: 'text' | 'voice';
  room: string;
  /** Category id, null outside categories. */
  category?: number | null;
  /** The server's main text or voice channel: it cannot be deleted. */
  base?: boolean;
}

export interface Category {
  id: number;
  name: string;
  /** One of the two categories every server starts with. */
  base?: 'text' | 'voice' | null;
}

export interface ServerRole {
  id: number;
  name: string;
  color: string;
  members: string[];
}

export const OWNER_ROLE_COLOR = 'var(--accent-cyan-text)';
export const EVERYONE_ROLE_NAME = 'everyone';
export const EVERYONE_ROLE_DOT_COLOR = 'var(--role-everyone)';

export interface Server {
  id: string;
  short: string;
  name: string;
  about: string;
  gradient: string;
  bannerGradient?: string | null;
  banner?: string | null;
  avatar?: string | null;
  avatarFraming?: ImageFraming | null;
  bannerFraming?: ImageFraming | null;
  ownerId?: number | null;
  private?: boolean;
  categories: Category[];
  welcomeTemplate?: string;
  memberCount?: number;
  roles?: ServerRole[];
  rootOrder?: string[];
  channels: Channel[];
}

/** Base channels and categories without a name of their own show the default one in the reader's language. */
export function localizeServer(s: Server): Server {
  return {
    ...s,
    categories: (s.categories ?? []).map((g) => (g.name ? g : { ...g, name: g.base === 'voice' ? t('Голосовые каналы') : t('Текстовые каналы') })),
    channels: s.channels.map((c) => (c.name ? c : { ...c, name: c.welcome ? t('Новые участники') : c.kind === 'voice' ? t('Основной войс') : t('Основной чат') })),
  };
}

export type ServerId = Server['id'];
export type ServerMemberCounts = Record<ServerId, { total: number; online: number }>;

/** Window event with a fresh copy of one server (a channel was added): the server list replaces it. */
export const SERVER_UPDATED = 'oreol:server-updated';
export const SERVER_DELETED = 'oreol:server-deleted';
export const SERVER_LEFT = 'oreol:server-left';
export const SERVER_MEMBER_REMOVED = 'oreol:server-member-removed';
export const SERVER_NICKNAME_CHANGED = 'oreol:server-nickname-changed';
export const SERVER_MEMBERSHIPS = 'oreol:server-memberships';
export const SERVER_REMOVED = 'oreol:server-removed';
export const SERVER_TIMEOUT = 'oreol:server-timeout';
export const VOICE_MODERATED = 'oreol:voice-moderated';
export type ServerTimeout = { serverId: string; username: string; timeoutUntil: number | null };
export type VoiceModeration = { serverId: string; source: string; destination?: string };
export type ServerMemberRemoved = { serverId: string; username: string };
export type ServerNicknameChange = { serverId: string; username: string; nickname: string };

export function serverBackground(server: Pick<Server, 'avatar' | 'avatarFraming' | 'gradient'>) {
  return server.avatar && !server.avatarFraming ? `url("${server.avatar}") center / cover no-repeat, ${server.gradient}` : server.gradient;
}

export type WelcomePart = { type: 'text' | 'bold' | 'mention'; text: string; user?: string };

export interface ChatMessage {
  id: string | number;
  clientSendId?: string;
  /** Deleted message still on screen while its leave animation plays (client only). */
  leaving?: boolean;
  user: string;
  content: string;
  ts: string | null;
  edited?: string | null;
  pinned?: boolean;
  reply?: { id: number | string; user?: string; content?: string; photo?: string | null; deleted?: boolean } | null;
  fwd?: { user: string; ts: string | null } | null;
  serverAuthor?: Pick<Server, 'name' | 'short' | 'avatar' | 'avatarFraming' | 'gradient'> & { id?: string; channelId?: string; channelName?: string };
  welcomeData?: { count?: number; parts?: WelcomePart[] };
  joinAvatar?: string;
  joinBanner?: string;
  sys?: string | null;
  replies?: number;
  attachments?: Attachment[];
  reactions?: Reaction[];
}

export function isMembershipMessage(m: Pick<ChatMessage, 'sys'>) {
  return m.sys === 'member-joined' || m.sys === 'member-left';
}

export function isUnreadMessage(m: Pick<ChatMessage, 'sys' | 'user'>, me: string) {
  return m.user !== me && (!m.sys || m.sys === 'pin' || isMembershipMessage(m) || m.sys === 'server-welcome');
}

export interface Reaction {
  e: string;
  users: string[];
}

export const REACTIONS = ['👍', '❤️', '😂', '😢', '🔥', '👎', '🤡', '🎉', '🙏'];

export interface Attachment {
  color?: string;
  id: number;
  url: string;
  w: number;
  h: number;
  /** A small copy for grid tiles, only for large photos. */
  thumb?: string;
  video?: boolean;
  /** A document: downloaded, never shown inline. */
  file?: boolean;
  name?: string;
  size?: number;
}

/** Photo limits; the server checks the same ones. */
export const MAX_PHOTOS = 10;
export const MAX_PHOTO_MB = 10;
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
export const VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'];
export const MAX_VIDEO_MB = 50;
export const MAX_FILE_MB = 50;

export const isMedia = (a: Attachment) => !a.file;

export function fileSize(bytes = 0) {
  if (bytes < 1024) return t('{0} Б', { 0: bytes });
  const units = [t('КБ'), t('МБ'), t('ГБ')];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? (lang === 'ru' ? v.toFixed(1).replace('.', ',') : v.toFixed(1)) : Math.round(v)} ${units[i]}`;
}

/** Zalgo text: hundreds of combining marks on one letter. Keep at most two (old messages from before server-side cleanup). */
export const cleanText = (t: string) => t.replace(/(\p{Mn}{2})[\p{Mn}\p{Me}]+/gu, '$1');

export const firstPhotoUrl = (atts?: Attachment[]) => atts?.find((a) => !a.video && !a.file)?.url;

const callMessageStages: Readonly<Record<string, number>> = {
  'call-started': 1,
  'call-unanswered': 2,
  'call-declined': 2,
  'call-missed': 2,
  'call-answered': 3,
  'call-finished': 4,
  'call-ended': 4,
};

export function callMessageStage(m: Pick<ChatMessage, 'sys'>) {
  return callMessageStages[m.sys ?? ''] ?? 0;
}

export function isCallMessage(m: Pick<ChatMessage, 'sys'>) {
  return callMessageStage(m) > 0;
}

export function previewText(m: Pick<ChatMessage, 'content' | 'attachments'>) {
  if (m.content) return cleanText(m.content);
  const list = m.attachments ?? [];
  const n = list.length;
  if (!n) return '';
  const f = list.filter((a) => a.file).length;
  if (f === n) return n === 1 ? list[0].name || t('Файл') : t('Файлы · {0}', { 0: n });
  const v = list.filter((a) => a.video).length;
  const label = f ? t('Вложения') : v === n ? t('Видео') : v ? t('Медиа') : t('Фото');
  return n === 1 ? label : `${label} · ${n}`;
}

export const NAME_RE = /^[A-Za-z][A-Za-z0-9 ._-]{1,31}$/;

/** Names that cannot be taken (same list as the server): @everyone and @here ping the whole chat. */
const RESERVED_NAMES = new Set(['everyone', 'here', 'all', 'channel', 'admin', 'administrator', 'moderator', 'system', 'oreol', 'support']);
export const reservedName = (name: string) => RESERVED_NAMES.has(name.toLowerCase().replace(/[^a-z0-9]/g, ''));
export const MENTION_ALL = ['@everyone', '@here'];

export function normalizeName(raw: string) {
  return raw.replace(/\s+/g, ' ').trim();
}

export function handleOf(name: string) {
  return '@' + name.replace(/\s+/g, '.');
}

const AVATAR_GRADS = [
  'linear-gradient(135deg, var(--grad-start), var(--grad-mid))',
  'linear-gradient(135deg, var(--role-blue), var(--grad-end))',
  'linear-gradient(135deg, var(--name-3), var(--role-admin))',
  'linear-gradient(135deg, var(--role-healer), var(--role-moderator))',
  'linear-gradient(135deg, var(--role-pink), var(--role-raid-lead))',
];

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export function nameColor(_name: string) {
  return 'var(--text-primary)';
}

export function avatarGradient(name: string) {
  return AVATAR_GRADS[hash(name) % AVATAR_GRADS.length];
}

export function initials(name: string) {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '?';
}
