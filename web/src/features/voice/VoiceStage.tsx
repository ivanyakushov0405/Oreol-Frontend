import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { AppState } from '../../app/useAppState';
import { Icon, StrikeIcon } from '../../shared/icons';
import { Avatar } from '../../shared/ui/Avatar';
import { DisplayName } from '../members/Nick';
import { userMenuProps } from '../members/userMenu';
import { openProfile } from '../profile/profile';
import { VideoView } from './VideoView';
import { requestFlip, useFacing } from './camFacing';
import { IS_MOBILE_DEVICE } from './useVoice';
import { animClass, usePeerAnim, type Anim } from './peerAnim';
import type { VoicePeer } from './useVoice';
import { plural, t } from '../../shared/i18n';
import { ActivityDots, TypingLine } from '../chat/TypingLine';
import { CALL_RING_BEATS_MS, CALL_RING_PERIOD_MS } from '../../shared/audio/sounds';

export function PeerFlags({ p, order }: { p: VoicePeer; order: 'tile' | 'row' }) {
  const micLabel = p.serverMuted ? t('Микрофон отключён владельцем сервера') : undefined;
  const audioLabel = p.serverDeafened ? t('Звук отключён владельцем сервера') : undefined;
  return (
    <>
      {p.serverMuted ? <span className="voice-locked off" title={micLabel} role="img" aria-label={micLabel}>
        <Icon name="mic-off" size={16} /><Icon name="lock" size={10} />
      </span> : p.micMuted && <Icon name="mic-off" size={16} className="off" />}
      {p.serverDeafened ? <span className="voice-locked off" title={audioLabel} role="img" aria-label={audioLabel}>
        <Icon name="headphones-off" size={16} /><Icon name="lock" size={10} />
      </span> : p.deafened && <Icon name="headphones-off" size={16} className="off" />}
      {(p.camera || p.camOn) && <Icon name="video" size={16} />}
      {order === 'row' && (p.screen || p.screenOn) && <Icon name="screen-share" size={16} />}
    </>
  );
}

/**
 * Fullscreen video (screen share or camera): standard fullscreen, or the system video player on iPhone,
 * which has no fullscreen for regular elements.
 */
function openFullscreen(tile: HTMLElement) {
  const video = tile.querySelector('video') as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
  if (!video) return;
  if (tile.requestFullscreen && document.fullscreenEnabled) {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void tile.requestFullscreen().catch(() => video.webkitEnterFullscreen?.());
    return;
  }
  video.webkitEnterFullscreen?.();
}

function RingingAvatar({ name, size, startedAt }: { name: string; size: number; startedAt?: number }) {
  const [phase] = useState(() => startedAt === undefined ? 0 : (Date.now() - startedAt) % CALL_RING_PERIOD_MS);
  return <span className="ringing-avatar">
    <Avatar name={name} size={size} />
    {CALL_RING_BEATS_MS.map((beat) => <span className="avatar-ring" aria-hidden="true" key={beat}
      style={{ animationDelay: `${beat - phase}ms`, animationDuration: `${CALL_RING_PERIOD_MS}ms` }} />)}
  </span>;
}

function Tile({ p, kind, wide, span, avatar = 80, anim, direct, mobile, typing, ringing, ringStartedAt, onPersonClick }: {
  p: VoicePeer; kind: 'cam' | 'screen'; wide?: boolean; span?: boolean; avatar?: number; anim?: Anim; direct?: boolean; mobile?: boolean;
  typing?: boolean; ringing?: boolean; ringStartedAt?: number; onPersonClick?: (peer: VoicePeer) => void;
}) {
  const track = kind === 'screen' ? p.screen : p.camera;
  const [viewingShare, setViewingShare] = useState(false);
  const useShareViewer = kind === 'screen' && (mobile || IS_MOBILE_DEVICE);
  const directPerson = kind === 'cam' && direct;
  const personAction = directPerson && (mobile || (!p.isLocal && onPersonClick));
  const showProfile = () => openProfile(p.identity, { direct });
  const flagOrder = direct ? 'row' : 'tile';
  const hasFlags = kind === 'screen' || p.micMuted || p.deafened || Boolean(p.camera || p.camOn || direct && (p.screen || p.screenOn));
  const facing = useFacing();
  const canFlip = IS_MOBILE_DEVICE && p.isLocal && kind === 'cam' && Boolean(track);
  const label = (
    <>
      <span className="nick">
        {p.mobile && kind === 'cam' && <Icon name="smartphone" size={14} className="dev-phone" />}
        <DisplayName name={p.identity} global={direct} />
      </span>
      {hasFlags && <i className="dot" />}
      {kind === 'screen' ? <Icon name="screen-share" size={16} /> : <PeerFlags p={p} order={flagOrder} />}
    </>
  );
  const caption = directPerson ? <>
    <span className="tile-caption-name">{label}</span>
    <span className="tile-caption-typing"><TypingLine users={typing ? [p.identity] : []} anonymous /></span>
  </> : label;
  return (<>
    <div
      className={'tile' + (p.speaking && kind === 'cam' ? ' speaking' : '') + (track ? '' : ' novideo') + (wide ? ' wide' : '') + (span ? ' span' : '') + (directPerson ? ' tile-with-typing' : '') + animClass(anim)}
      {...userMenuProps(p.identity, direct)}
      onClick={personAction ? undefined : (e) => {
        if (!track) showProfile();
        else if (!useShareViewer) openFullscreen(e.currentTarget);
      }}
    >
      {track ? (
        <>
          <VideoView track={track} mirror={p.isLocal && kind === 'cam' && facing === 'user'} contain={kind === 'screen'} />
          <div className="shade" />
          {canFlip && (
            <button
              type="button"
              className="tile-flip"
              title={t('Сменить камеру')}
              onClick={(e) => {
                e.stopPropagation();
                requestFlip();
              }}
            >
              <Icon name="camera-flip" size={22} />
            </button>
          )}
          <span
            className="tile-pill"
            onClick={kind === 'screen' || personAction ? undefined : (e) => {
              e.stopPropagation();
              showProfile();
            }}
          >
            {caption}
          </span>
          {useShareViewer && (
            <button type="button" className="tile-action" aria-label={t('Демонстрация экрана')} onClick={() => setViewingShare(true)} />
          )}
        </>
      ) : (
        <>
          <div className="tile-media">
            {ringing ? <RingingAvatar name={p.identity} size={avatar} startedAt={ringStartedAt} />
              : <Avatar name={p.identity} size={avatar} />}
          </div>
          <span className="tile-label">{caption}</span>
        </>
      )}
      {personAction && (
        <button type="button" className="tile-action tile-open-profile"
          aria-label={mobile && p.isLocal ? t('Учётная запись') : t('Показать профиль')}
          onClick={onPersonClick ? () => onPersonClick(p) : showProfile} />
      )}
    </div>
    {viewingShare && track && createPortal(
      <div className="mobile-share-view" role="dialog" aria-modal="true" aria-label={t('Демонстрация экрана')}>
        <VideoView track={track} contain />
        <button type="button" className="icon-btn glass" onClick={() => setViewingShare(false)} aria-label={t('Закрыть')}>
          <Icon name="close" />
        </button>
      </div>, document.body)}
  </>);
}

export function VoiceControls({ app, full }: { app: AppState; full?: boolean }) {
  const v = app.voice;
  return (
    <div className="controls" data-slide-pick>
      {full && (
        <>
          <button className={'ctrl' + (v.micOn ? '' : ' off')} title={v.micOn ? t('Выключить микрофон') : t('Включить микрофон')} onClick={v.toggleMic}>
            <StrikeIcon name="mic" off={!v.micOn} size={30} />
          </button>
          <button className={'ctrl' + (v.deafened ? ' off' : '')} title={v.deafened ? t('Включить звук') : t('Выключить звук')} onClick={v.toggleDeafen}>
            <StrikeIcon name="headphones" off={v.deafened} size={30} />
          </button>
        </>
      )}
      <button className={'ctrl' + (v.cameraOn ? ' on' : '')} title={v.cameraOn ? t('Выключить камеру') : t('Включить камеру')} onClick={v.toggleCamera}>
        <Icon name={v.cameraOn ? 'video' : 'video-off'} size={30} />
      </button>
      <button
        className={'ctrl' + (v.screenOn ? ' share-on' : '')}
        title={v.screenOn ? t('Остановить демонстрацию') : t('Демонстрация экрана')}
        onClick={v.toggleScreen}
      >
        <Icon name={v.screenOn ? 'screen-share-stop' : 'screen-share'} size={30} />
      </button>
      <button className="ctrl leave" title={t('Отключиться')} onClick={v.leave}>
        <Icon name="phone-off" size={30} />
      </button>
    </div>
  );
}

const TILE_RATIO = 210 / 196;
const TILE_GAP = 16;
/**
 * Last computed tile size within one connection: the stage remounts when switching channels, so reuse it instead
 * of growing the tiles every time. The grow animation only plays on the first show after connecting.
 */
let tileCache: { session: number; count: number; w: number; h: number } | null = null;

function useTileSize(count: number, enabled: boolean, session: number | null) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(() =>
    enabled && tileCache && tileCache.session === session && tileCache.count === count ? { w: tileCache.w, h: tileCache.h } : null,
  );
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !enabled || count === 0) {
      setSize(null);
      return;
    }
    const calc = () => {
      const W = el.clientWidth;
      const H = el.clientHeight;
      if (!W || !H) return;
      let best = 0;
      for (let cols = 1; cols <= count; cols++) {
        const rows = Math.ceil(count / cols);
        const byW = (W - TILE_GAP * (cols - 1)) / cols;
        const byH = ((H - TILE_GAP * (rows - 1)) / rows) * TILE_RATIO;
        best = Math.max(best, Math.min(byW, byH));
      }
      const w = Math.floor(Math.max(150, Math.min(best, 720)));
      const h = Math.floor(w / TILE_RATIO);
      if (session !== null) tileCache = { session, count, w, h };
      setSize((s) => (s && s.w === w && s.h === h ? s : { w, h }));
    };
    calc();
    const ro = new ResizeObserver(calc);
    ro.observe(el);
    return () => ro.disconnect();
  }, [count, enabled, session]);
  return { ref, size };
}

export function VoiceStage({ app, mobile, direct, waitingPeer, ringingPeer, ringStartedAt, previewControls, typingPeer, onPersonClick,
  trackedPeer, onPeerTileChange }: {
  app: AppState; mobile?: boolean; direct?: boolean; waitingPeer?: VoicePeer; previewControls?: ReactNode;
  ringingPeer?: string; ringStartedAt?: number; typingPeer?: string; onPersonClick?: (peer: VoicePeer) => void;
  trackedPeer?: string; onPeerTileChange?: (visible: boolean) => void;
}) {
  const v = app.voice;
  const here = direct || app.inVoiceHere;
  const screens = previewControls ? [] : v.peers.filter((p) => p.screen);
  // While connecting to this channel show the final layout right away (tiles and buttons) instead of a "Connecting"
  // card, otherwise the content changed abruptly mid-slide and the tiles appeared again.
  const joining = here && v.state === 'connecting';
  const live = Boolean(previewControls) || here && (v.state === 'connected' || joining);
  const previewPeer = previewControls || joining && !v.peers.length ? waitingPeer : undefined;
  const livePeers = previewPeer ? [previewPeer] : direct && previewControls ? [] : joining && !direct ? app.voiceUsers : v.peers;
  const preview = live ? [] : app.voiceUsers;
  const stagePeers = live ? livePeers : preview;
  const orderedPeers = direct
    ? [...stagePeers].sort((a, b) => Number(a.isLocal) - Number(b.isLocal))
    : stagePeers;
  const directScope = `${waitingPeer?.identity ?? v.server ?? ''}:${previewPeer ? 'preview' : 'live'}`;
  const joinedTiles = usePeerAnim(orderedPeers, (p) => p.identity,
    direct ? directScope : `${app.voiceChannel?.room}:${app.voiceSource}`, 1500);
  const ringingTile = ringingPeer && !joinedTiles.some(({ key }) => key === ringingPeer) ? {
    item: { identity: ringingPeer, isLocal: false, speaking: false, micMuted: false, deafened: false },
    key: ringingPeer, anim: undefined,
  } : undefined;
  const peerTiles = ringingTile ? [ringingTile, ...joinedTiles] : joinedTiles;
  const screenTiles = usePeerAnim(live ? screens : [], (p) => p.identity, direct ? directScope : app.server.id);
  const hasTrackedTile = trackedPeer !== undefined && (
    (live || preview.length > 0) && peerTiles.some(({ key }) => key === trackedPeer) ||
    live && screenTiles.some(({ key }) => key === trackedPeer)
  );
  useLayoutEffect(() => onPeerTileChange?.(hasTrackedTile), [onPeerTileChange, hasTrackedTile]);
  const count = peerTiles.length + (live ? screenTiles.length : 0);
  const { ref, size } = useTileSize(count, !direct && !mobile && (live || preview.length > 0), v.startedAt);
  if (!live && preview.length > 0) {
    const other = v.state !== 'idle' && !here ? app.serverById(v.server)?.channels.find((c) => c.room === v.channel)?.name ?? null : null;
    const connecting = here && v.state === 'connecting';
    const avatarP = size ? Math.round(Math.min(160, Math.max(56, size.w * 0.38))) : 80;
    return (
      <>
        <div
          className="tiles preview"
          data-n={mobile ? Math.min(count, 7) : undefined}
          ref={ref}
          style={size ? ({ '--tile-w': `${size.w}px`, '--tile-h': `${size.h}px`, '--tile-s': Math.min(1.7, Math.max(0.85, size.w / 210)).toFixed(3) } as CSSProperties) : undefined}
        >
          {peerTiles.map((t) => (
            <Tile key={t.key} p={{ ...t.item, camera: undefined, screen: undefined }} anim={t.anim} kind="cam" avatar={mobile ? 80 : avatarP} />
          ))}
        </div>
        <div className="controls-bar">
          <div className="join-bar glass">
            <span className="jb-text">
              {connecting
                ? t('Подключаемся…')
                : v.error ?? (other ? t('Вы в голосовом канале «{0}»', { 0: other }) : t('{0} в канале', { 0: plural(preview.length, 'участник', 'участника', 'участников') }))}
            </span>
            {!connecting && (
              <button className="btn btn-primary" onClick={() => app.joinVoice()}>
                <Icon name="voice" size={20} />
                {v.error ? t('Повторить') : other ? t('Перейти сюда') : t('Подключиться')}
              </button>
            )}
          </div>
        </div>
      </>
    );
  }
  if (!live) {
    const other = v.state !== 'idle' && !here ? app.serverById(v.server)?.channels.find((c) => c.room === v.channel)?.name ?? null : null;
    return (
      <div className="join-card">
        <div className={'big' + (here && v.state === 'connecting' ? ' pulse' : '')}>
          <Icon name="voice" size={32} />
        </div>
        <h3>{app.voiceChannel?.name ?? t('Лобби')}</h3>
        {here && v.state === 'connecting' ? (
          <p>{t('Подключаемся к голосовому каналу…')}</p>
        ) : (
          <>
            <p>{v.error ?? (other ? t('Вы в голосовом канале «{0}»', { 0: other }) : t('Вы не в голосовом канале'))}</p>
            <button className="btn btn-primary" onClick={() => app.joinVoice()} style={{ height: 44, padding: '0 24px' }}>
              <Icon name="voice" size={20} />
              {v.error ? t('Повторить') : other ? t('Перейти сюда') : t('Подключиться')}
            </button>
          </>
        )}
      </div>
    );
  }
  const avatar = size ? Math.round(Math.min(160, Math.max(56, size.w * 0.38))) : 80;
  // With an odd number of people (3, 5) the first person spans the full width, leaving no empty half next to the last one.
  const people = peerTiles.length;
  const personTiles = peerTiles.map((t, i) => (
    <Tile key={t.key} p={t.item} anim={t.anim} kind="cam" direct={direct} mobile={mobile} typing={t.item.identity === typingPeer}
      ringing={t === ringingTile} ringStartedAt={ringStartedAt} onPersonClick={onPersonClick} avatar={mobile ? 80 : avatar}
      span={mobile && i === 0 && (people === 3 || people === 5)} />
  ));
  const shares = screenTiles.map((t) => <Tile key={t.key + ':screen'} p={t.item} anim={t.anim} kind="screen" direct={direct} mobile={mobile} wide={mobile || direct} />);
  const tiles: ReactNode[] = mobile && !direct ? [...shares, ...personTiles] : [...personTiles, ...shares];
  return (
    <>
      <div
        className={'tiles' + (direct ? ' direct-call-tiles' : !mobile && screenTiles.length ? ' with-share' : '')}
        data-n={direct ? previewPeer ? 2 : Math.max(1, people) : mobile ? Math.min(Math.max(1, people), 7) : undefined}
        data-direct-preview={direct && previewPeer ? '' : undefined}
        data-ringing-pair={ringingTile && people === 2 ? '' : undefined}
        data-shares={direct && shares.length ? shares.length : undefined}
        ref={ref}
        style={size ? ({ '--tile-w': `${size.w}px`, '--tile-h': `${size.h}px`, '--tile-s': Math.min(1.7, Math.max(0.85, size.w / 210)).toFixed(3) } as CSSProperties) : undefined}
      >
        {tiles}
        {ringingTile && people === 2 && <span className="call-ringing-dots" role="status" aria-label={t('Звонит')}>
          <ActivityDots />
        </span>}
      </div>
      <div className="controls-bar">
        {previewControls ?? <VoiceControls app={app} full={mobile} />}
      </div>
    </>
  );
}
