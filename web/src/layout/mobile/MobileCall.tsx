import { IncomingCallButtons, IncomingCallPicker, useDirectChats } from '../../features/chat/DirectChats';
import { useLayoutEffect, useRef, useState } from 'react';
import type { AppState } from '../../app/useAppState';
import { SignalIcon, useElapsed, voiceConnectionStatus } from '../../features/voice/VoiceStatus';
import { useMicLevel } from '../../features/voice/micLevel';
import { Icon, StrikeIcon } from '../../shared/icons';
import { t } from '../../shared/i18n';
import { Avatar } from '../../shared/ui/Avatar';
import { DisplayName, useDisplayName } from '../../features/members/Nick';

export const PILL_SPACE = 40;

export function MobileIncomingCall({ onMeasure }: { onMeasure?: (height: number) => void }) {
  const { incoming, respond } = useDirectChats();
  const box = useRef<HTMLDivElement>(null);
  const shown = !!incoming;
  useLayoutEffect(() => {
    const element = box.current;
    if (!shown || !element || !onMeasure) return;
    const measure = () => onMeasure(element.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [shown, onMeasure]);

  if (!incoming) return null;
  return (
    <div className={'m-call-wrap m-incoming-call' + (onMeasure ? '' : ' in-flow')}>
      <div className="m-call-box" ref={box}>
        <div className="m-call glass">
          <div className="m-call-top">
            <Avatar name={incoming.peer} size={44} />
            <div className="m-call-text" role="status">
              <span className="where"><DisplayName name={incoming.peer} global /></span>
              <div className="s"><IncomingCallPicker /></div>
            </div>
            <IncomingCallButtons onDecline={() => void respond(incoming, false)} onAccept={() => void respond(incoming, true)} />
          </div>
        </div>
      </div>
    </div>
  );
}

export function MobileCall({
  app,
  gone,
  min,
  onMin,
  onOpen,
  onOpenHere,
  onMore,
  onMeasure,
  liveMic,
}: {
  app: AppState;
  gone: boolean;
  min: boolean;
  onMin: () => void;
  onOpen: () => void;
  onOpenHere: () => void;
  onMore: (btn: HTMLElement) => void;
  onMeasure: (h: number | null, drag: number | null) => void;
  liveMic: boolean;
}) {
  const { call } = useDirectChats();
  const v = app.voice;
  const peer = call?.id === v.server ? call?.peer : undefined;
  const peerName = useDisplayName(peer ?? '', false);
  const micBtn = useRef<HTMLButtonElement>(null);
  useMicLevel(micBtn, liveMic && v.micOn && v.state === 'connected', v.micTrack, !!v.peers.find((p) => p.isLocal)?.speaking);
  const elapsed = useElapsed(v.server?.startsWith('call-') ? call?.startedAt ?? null : v.startedAt);
  const box = useRef<HTMLDivElement>(null);
  const [h, setH] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const grab = useRef<{ y: number; moved: boolean } | null>(null);
  const idle = v.state === 'idle';
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const update = () => setH(el.offsetHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [idle]);
  useLayoutEffect(() => onMeasure(idle ? null : h, drag), [idle, h, drag]); // eslint-disable-line react-hooks/exhaustive-deps
  if (idle) return null;
  const srv = app.serverById(v.server);
  const ch = srv?.channels.find((c) => c.kind === 'voice' && c.room === v.channel);
  const name = (peer ? peerName : ch?.name) ?? t('Голосовой');
  const connection = voiceConnectionStatus(v);
  const shut = gone || min;
  const end = (y: number | null) => {
    const g = grab.current;
    grab.current = null;
    setDrag(null);
    if (!g || y == null) return;
    // A short tap or a flick up by a fifth of the height collapses it.
    if (!g.moved || y - g.y < -(h ?? 120) * 0.2) onMin();
  };
  return (
    <div
      className={'m-call-wrap' + (shut ? ' shut' : '') + (drag != null ? ' dragging' : '')}
      aria-hidden={shut || undefined}
    >
      <div className="m-call-box" ref={box} style={drag != null && h ? ({ '--drag-op': Math.max(0.15, 1 + (1.4 * drag) / h), transform: `translateY(${drag * 0.35}px)` } as React.CSSProperties) : undefined}>
        <div className="m-call glass">
          <div className="m-call-top">
            <span className={'m-call-signal ' + connection.color} title={connection.quality ?? connection.title}>
              <SignalIcon size={24} />
            </span>
            <button className="m-call-text" onClick={onOpenHere} title={t('Открыть голосовой канал')} tabIndex={shut ? -1 : undefined}>
              <span className="t">
                <b className={'st webrtc-state ' + connection.color} role="status">{connection.title}</b>
                {connection.ready && <span className={'ping ' + connection.color}>{v.rtt != null ? t('{0} мс', { 0: v.rtt }) : t('… мс')}</span>}
              </span>
              <span className="s call-details">
                <span className="where">
                  <span className="ch">{name}</span>
                  {srv?.name && <span className="sv">{srv.name}</span>}
                </span>
                <span className="call-details-meta">
                  {v.peers.length}{t(' в канале')}{elapsed && ` · ${elapsed}`}
                </span>
              </span>
            </button>
            <button className="m-call-back" title={t('Вернуться в голосовой канал')} aria-label={t('Вернуться в голосовой канал')} onClick={onOpen}>
              <Icon name="expand" size={20} />
            </button>
          </div>
          <div className="m-call-ctrls" data-slide-pick>
            <button className={'m-call-btn' + (v.cameraOn ? ' on' : '')} title={v.cameraOn ? t('Выключить камеру') : t('Включить камеру')} onClick={v.toggleCamera}>
              <Icon name={v.cameraOn ? 'video' : 'video-off'} size={22} />
            </button>
            <button
              ref={micBtn}
              className={'m-call-btn mic-lvl' + (v.micOn ? '' : ' off')}
              title={v.micOn ? t('Выключить микрофон') : t('Включить микрофон')}
              onClick={() => void v.toggleMic()}
            >
              <StrikeIcon name="mic" off={!v.micOn} size={22} />
              {liveMic && v.micOn && <Icon name="mic" size={22} className="mic-fill" />}
            </button>
            <button className={'m-call-btn' + (v.deafened ? ' off' : '')} title={v.deafened ? t('Включить звук') : t('Выключить звук')} onClick={v.toggleDeafen}>
              <StrikeIcon name="headphones" off={v.deafened} size={22} />
            </button>
            <button className="m-call-btn" title={t('Ещё')} aria-label={t('Ещё')} onClick={(e) => onMore(e.currentTarget)}>
              <Icon name="more" size={22} />
            </button>
            <button className="ctrl leave m-call-leave" title={t('Отключиться')} aria-label={t('Отключиться')} onClick={v.leave}>
              <Icon name="phone-off" size={22} />
            </button>
          </div>
          <div
            className="m-call-grab"
            role="button"
            tabIndex={0}
            aria-label={t('Свернуть виджет')}
            title={t('Потяните вверх, чтобы свернуть')}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onMin()}
            onPointerDown={(e) => {
              grab.current = { y: e.clientY, moved: false };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const g = grab.current;
              if (!g) return;
              const dy = e.clientY - g.y;
              if (Math.abs(dy) > 4) g.moved = true;
              if (g.moved) setDrag(Math.min(0, dy));
            }}
            onPointerUp={(e) => end(e.clientY)}
            onPointerCancel={() => end(null)}
          >
            <i />
          </div>
        </div>
      </div>
    </div>
  );
}

export function MobileCallPill({ app, shown, onExpand }: { app: AppState; shown: boolean; onExpand: () => void }) {
  const { call } = useDirectChats();
  const v = app.voice;
  const peer = call?.id === v.server ? call?.peer : undefined;
  const peerName = useDisplayName(peer ?? '', false);
  if (v.state === 'idle') return null;
  const srv = app.serverById(v.server);
  const ch = srv?.channels.find((c) => c.kind === 'voice' && c.room === v.channel);
  const name = (peer ? peerName : ch?.name) ?? t('Голосовой');
  const connection = voiceConnectionStatus(v);
  return (
    <button className={'m-call-pill' + (shown ? '' : ' gone')} onClick={onExpand} title={t('Развернуть виджет звонка')}
      aria-label={`${t('Развернуть виджет звонка')} · ${name} · ${connection.title}`} tabIndex={shown ? undefined : -1} aria-hidden={shown ? undefined : true}>
      <span className={'sig ' + connection.color}>
        <SignalIcon size={16} />
      </span>
      <span className="txt">
        {connection.ready ? <>
          <span className="ch">{name}</span>
          {srv?.name && <span className="sv">{srv.name}</span>}
        </> : <span role="status">{connection.title}</span>}
      </span>
    </button>
  );
}

