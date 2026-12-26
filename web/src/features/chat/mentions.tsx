import type { ReactNode } from 'react';
import { userByTag } from '../../shared/api';
import { cleanText, handleOf, MENTION_ALL, type ChatMessage } from '../../shared/model';
import { openProfile } from '../profile/profile';
import { invitePreviewPath, openInviteLink } from '../servers/inviteLink';

export const MENTION_EVENT = 'oreol:mention';

export const LONG_PRESS_MS = 420;

// Latin and Cyrillic; a trailing dot ("@ivan.") is not part of the mention.
const MENTION_RE = /(^|[^\p{L}\p{N}_.@])(@[\p{L}\p{N}_](?:[\p{L}\p{N}._]*[\p{L}\p{N}_])?)/giu;
export function mentionsMe(text: string, myTag: string) {
  const mine = myTag.toLowerCase();
  for (const m of text.matchAll(MENTION_RE)) {
    const t = m[2].toLowerCase();
    if (t === mine || MENTION_ALL.includes(t)) return true;
  }
  return false;
}
export function messageMentionsMe(message: Pick<ChatMessage, 'content' | 'sys' | 'welcomeData'>, tag: string, username: string) {
  if (message.sys === 'member-joined' || message.sys === 'member-left') return false;
  const parts = message.welcomeData?.parts;
  return parts ? parts.some((part) => part.type === 'text' ? mentionsMe(part.text, tag) : part.type === 'mention' &&
    (part.user?.toLowerCase() === username.toLowerCase() || part.text.toLowerCase() === tag.toLowerCase())) : mentionsMe(message.content || '', tag);
}
const URL_RE = /(?<![A-Za-z0-9_./@])(?:https?:\/\/|www\.)[^\s<>"]+[^\s<>".,;:!?)\]}'»]/gi;
export const linkHref = (u: string) => (/^https?:/i.test(u) ? u : 'https://' + u);
export const linksInText = (text: string) => [...new Set(text.match(URL_RE) ?? [])].map(linkHref);
export function firstLink(text: string) {
  const m = text.match(URL_RE);
  return m ? linkHref(m[0]) : null;
}
export function firstInvitePath(text: string) {
  for (const match of text.matchAll(URL_RE)) {
    const path = invitePreviewPath(linkHref(match[0]));
    if (path) return path;
  }
  return null;
}
function withLinks(text: string, keyBase: number, paint: (start: number, end: number) => ReactNode): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const i = m.index ?? 0;
    const href = linkHref(m[0]);
    if (i > last) out.push(paint(keyBase + last, keyBase + i));
    out.push(
      <a
        key={`l${keyBase + i}`}
        className="msg-link"
        href={href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        onClick={(e) => {
          e.stopPropagation();
          openInviteLink(e, invitePreviewPath(href));
        }}
      >
        {paint(keyBase + i, keyBase + i + m[0].length)}
      </a>,
    );
    last = i + m[0].length;
  }
  if (last < text.length) out.push(paint(keyBase + last, keyBase + text.length));
  return out;
}
export function withMentions(text: string, myTag: string | null, search = ''): ReactNode {
  text = cleanText(text);
  const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches = escaped ? [...text.matchAll(new RegExp(escaped, 'giu'))] : [];
  const paint = (start: number, end: number): ReactNode => {
    const parts: ReactNode[] = [];
    let at = start;
    for (const match of matches) {
      const from = Math.max(start, match.index!);
      const to = Math.min(end, match.index! + match[0].length);
      if (from >= to) continue;
      if (at < from) parts.push(text.slice(at, from));
      parts.push(<mark className="msg-search-match" key={from}>{text.slice(from, to)}</mark>);
      at = to;
    }
    if (!parts.length) return text.slice(start, end);
    if (at < end) parts.push(text.slice(at, end));
    return <span key={start}>{parts}</span>;
  };
  if (myTag === null) return withLinks(text, 0, paint);
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(MENTION_RE)) {
    const start = (m.index ?? 0) + m[1].length;
    if (start > last) out.push(...withLinks(text.slice(last, start), last, paint));
    const tag = m[2];
    if (MENTION_ALL.includes(tag.toLowerCase())) {
      out.push(
        <span key={start} className="mention me">
          {paint(start, start + tag.length)}
        </span>,
      );
      last = start + tag.length;
      continue;
    }
    out.push(
      <span
        key={start}
        className={'mention' + (tag.toLowerCase() === myTag ? ' me' : '')}
        role="button"
        tabIndex={0}
        onClick={(e) => {
          const u = userByTag(tag, handleOf);
          if (!u) return;
          e.stopPropagation();
          openProfile(u.username, { inChat: true });
        }}
      >
        {paint(start, start + tag.length)}
      </span>,
    );
    last = start + tag.length;
  }
  if (last < text.length) out.push(...withLinks(text.slice(last), last, paint));
  return out.length === 1 && typeof out[0] === 'string' ? out[0] : out;
}
