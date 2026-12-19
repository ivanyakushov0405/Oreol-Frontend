import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AppState } from '../../app/useAppState';
import type { Channel } from '../../shared/model';
import { Icon } from '../../shared/icons';
import { t } from '../../shared/i18n';

type MenuProps = { app: AppState; chat: AppState['general']; channel: Channel; mobile?: boolean; onSearch?: () => void };

export function ChatMoreItems({ app, chat, channel, mobile, close, onPinned, onSearch }: MenuProps & {
  close: () => void; onPinned?: () => void;
}) {
  const voiceSidebar = !mobile && channel.kind === 'voice';
  const last = [...chat.messages].reverse().find((message) => Number(message.id) > 0);
  const copy = () => {
    close();
    void navigator.clipboard?.writeText(channel.kind === 'voice' ? channel.name : `#${channel.name}`).then(
      () => app.notify(t('Название канала скопировано'), 'success'),
      () => app.notify(t('Не удалось скопировать'), 'error'),
    );
  };
  return <>
    {!channel.welcome && (mobile || voiceSidebar) && <button role="menuitem" className="m-menu-item" onClick={() => { close(); onPinned?.(); chat.setView(voiceSidebar && chat.view === 'pinned' ? 'all' : 'pinned'); }}>
      <Icon name="pin" /><span>{voiceSidebar && chat.view === 'pinned' ? t('Вернуться к чату') : t('Закреплённые')}</span>
      {chat.pinned.length > 0 && <span className="m-menu-count">{chat.pinned.length}</span>}
    </button>}
    {!channel.welcome && onSearch && <button role="menuitem" className="m-menu-item" onClick={() => { close(); onSearch(); }}>
      <Icon name="search" /><span>{t('Поиск')}</span>
    </button>}
    {!channel.room.startsWith('dm-') && <button role="menuitem" className="m-menu-item" onClick={copy}>
      <Icon name="copy" /><span>{t('Копировать название')}</span>
    </button>}
    <button role="menuitem" className="m-menu-item" disabled={!last} onClick={() => { close(); if (last) chat.markRead(last.id); }}>
      <Icon name="check-double" /><span>{t('Отметить прочитанным')}</span>
    </button>
  </>;
}

export function ChatMoreButton(props: MenuProps) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const position = () => {
      if (!trigger.current || !menu.current) return;
      const rect = trigger.current.getBoundingClientRect();
      menu.current.style.top = `${rect.bottom + 6}px`;
      menu.current.style.right = `${Math.max(8, document.documentElement.clientWidth - rect.right)}px`;
    };
    position();
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); trigger.current?.focus(); }
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open]);
  return <>
    <button ref={trigger} className={'icon-btn' + (open ? ' active' : '')} title={t('Ещё')} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Icon name="more" />
    </button>
    {open && createPortal(<div ref={menu} className="ci-more chat-header-menu glass" role="menu">
      <ChatMoreItems {...props} close={() => setOpen(false)} />
    </div>, document.body)}
  </>;
}
