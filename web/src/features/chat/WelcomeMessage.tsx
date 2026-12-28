import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { ServerAvatarPhoto } from '../servers/ServerImages';
import { handleOf, serverBackground, type ChatMessage, type WelcomePart } from '../../shared/model';
import { t } from '../../shared/i18n';
import { Icon } from '../../shared/icons';
import { Avatar, Banner } from '../../shared/ui/Avatar';
import { openProfile } from '../profile/profile';
import { messageMentionsMe, withMentions } from './mentions';

export function welcomeParts(template: string, username: string, server: string, count: number): WelcomePart[] {
  return template.split(/({(?:username|server|count)})/g).filter(Boolean).map((text): WelcomePart => {
    if (text === '{username}') return { type: 'mention', text: handleOf(username), user: username };
    if (text === '{server}') return { type: 'bold', text: server };
    if (text === '{count}') return { type: 'bold', text: String(count) };
    return { type: 'text', text };
  });
}

export function ServerMembershipMessage({ message, press, reactions }: {
  message: ChatMessage;
  press?: ComponentPropsWithoutRef<'div'>;
  reactions: ReactNode;
}) {
  const showProfile = () => openProfile(message.user, { inChat: true });
  if (message.sys === 'member-left') {
    const text = t('{0} покинул(а) сервер', { 0: message.content });
    return <div className="sys-row membership-message" data-mid={message.id} {...press}>
      <button type="button" className="date-pill sys-note sn-one server-leave-note" title={text} onClick={showProfile}>
        <Icon name="logout" size={16} /><span className="sn-text">{text}</span>
      </button>
      {reactions}
    </div>;
  }
  return <div className="sys-row membership-message" data-mid={message.id} {...press}>
    <button type="button" className="join-message-card" onClick={showProfile}>
      <Banner name={message.user} as="span" imageOnly fallbackBanner={message.joinBanner} aria-hidden="true" />
      <Avatar name={message.user} size={72} fallbackAvatar={message.joinAvatar} />
      <span className="join-message-title"><strong>{message.content}</strong> {t('вступил(а) на сервер')}</span>
      <span className="join-message-handle">{handleOf(message.user)}</span>
      {message.welcomeData?.count != null && <span className="join-message-count">{t('Участник №{0}', { 0: message.welcomeData.count })}</span>}
    </button>
    {reactions}
  </div>;
}

export function WelcomeMessage({ message, time, myTag, preview = false }: { message: ChatMessage; time: string; myTag: string; preview?: boolean }) {
  const server = message.serverAuthor;
  if (!server) return null;
  const parts = message.welcomeData?.parts;
  const mentioned = !preview && messageMentionsMe(message, myTag, myTag.slice(1));
  return <div className={'msg welcome-message' + (preview ? ' welcome-preview-message' : '') + (mentioned ? ' mention-me' : '')} data-mid={preview ? undefined : message.id}>
    <span className="msg-ava"><span className="avatar" style={{ width: 34, height: 34, background: serverBackground(server) }}>{!server.avatar && server.short}<ServerAvatarPhoto server={server} /></span></span>
    <div className="bubble">
      <div className="meta"><strong className="msg-nick">{server.name}</strong><time>{time}</time></div>
      <div className="text">{parts ? parts.map((part, i) => part.type === 'bold' ? <strong key={i}>{part.text}</strong> : part.type === 'mention' ?
        <span key={i} className={'mention' + (part.text.toLowerCase() === myTag.toLowerCase() ? ' me' : '')} role={preview ? undefined : 'button'} tabIndex={preview ? undefined : 0} onClick={preview ? undefined : () => part.user && openProfile(part.user, { inChat: true })} onKeyDown={preview ? undefined : (e) => { if ((e.key === 'Enter' || e.key === ' ') && part.user) { e.preventDefault(); openProfile(part.user, { inChat: true }); } }}>{part.text}</span> :
        <span key={i}>{preview ? part.text : withMentions(part.text, myTag)}</span>) : withMentions(message.content, myTag)}</div>
    </div>
  </div>;
}
