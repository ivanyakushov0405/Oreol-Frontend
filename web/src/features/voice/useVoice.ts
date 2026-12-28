import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { VideoPresets, ConnectionQuality, createLocalAudioTrack, DisconnectReason, Participant, RemoteTrack, Room, RoomEvent, Track, type LocalAudioTrack, type LocalTrackPublication, type LocalVideoTrack, type RemoteAudioTrack, type RemoteTrackPublication } from 'livekit-client';

import { getAudioPrefs, subscribeAudioPrefs } from '../../shared/audio/audioPrefs';
import { playSound } from '../../shared/audio/sounds';
import { createMicProcessor } from './micProcessor';
import { createMicAudioContext, rancAvailable } from './rancMic';
import { voiceNow } from './voiceNow';
import { getPeerVolume, subscribePeerVolume } from './peerVolume';
import { VOICE_CHANGED, VOICE_LOCAL } from '../chat/useChat';
import { FLIP_EVENT, getFacing, setFacing } from './camFacing';
import { serverText, t } from '../../shared/i18n';
import { VOICE_MODERATED, type VoiceModeration } from '../../shared/model';

export interface VoicePeer {
  identity: string;
  isLocal: boolean;
  speaking: boolean;
  micMuted: boolean;
  camera?: Track;
  screen?: Track;
  camOn?: boolean;
  screenOn?: boolean;
  deafened: boolean;
  serverMuted?: boolean;
  serverDeafened?: boolean;
  mobile?: boolean;
}

export const IS_MOBILE_DEVICE: boolean = (() => {
  if (typeof navigator === 'undefined') return false;
  const uaData = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData;
  if (uaData?.mobile) return true;
  const ua = navigator.userAgent;
  if (/Android|iPhone|iPad|iPod|Mobile|Windows Phone|Opera Mini|IEMobile/i.test(ua)) return true;
  // iPadOS reports itself as a Mac; tell it apart by the touch screen.
  return /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
})();

const callAudioSession = () => (navigator as Navigator & { audioSession?: { type: string } }).audioSession;

function prepareCallAudio() {
  if (!IS_MOBILE_DEVICE) return;
  try {
    const session = callAudioSession();
    if (session && session.type !== 'play-and-record') session.type = 'play-and-record';
  } catch {
    // Audio Session is not available in every mobile browser.
  }
}

export type Quality = 'good' | 'medium' | 'bad';

function toQuality(q: ConnectionQuality): Quality {
  if (q === ConnectionQuality.Excellent || q === ConnectionQuality.Good) return 'good';
  if (q === ConnectionQuality.Poor) return 'medium';
  if (q === ConnectionQuality.Lost) return 'bad';
  return 'good';
}

function readDeafened(p: Participant) {
  try {
    return Boolean(p.metadata && JSON.parse(p.metadata).deafened);
  } catch {
    return false;
  }
}

function serverMuted(p: Participant): boolean {
  const permissions = p.permissions;
  return !!permissions && (!permissions.canPublish || (permissions.canPublishSources.length > 0 &&
    !permissions.canPublishSources.includes(Track.sourceToProto(Track.Source.Microphone))));
}

export const PING_MEDIUM = 200;
export const PING_BAD = 400;
function linkQuality(q: Quality, rtt: number | null): Quality {
  const rank = { good: 0, medium: 1, bad: 2 } as const;
  const byPing: Quality = rtt == null ? 'good' : rtt >= PING_BAD ? 'bad' : rtt >= PING_MEDIUM ? 'medium' : 'good';
  return rank[byPing] > rank[q] ? byPing : q;
}

function samePeers(a: VoicePeer[], b: VoicePeer[]) {
  return (
    a.length === b.length &&
    a.every((p, i) => {
      const q = b[i];
      return (
        p.identity === q.identity && p.isLocal === q.isLocal && p.speaking === q.speaking && p.micMuted === q.micMuted &&
        p.camera === q.camera && p.screen === q.screen && p.deafened === q.deafened && p.mobile === q.mobile &&
        p.serverMuted === q.serverMuted && p.serverDeafened === q.serverDeafened
      );
    })
  );
}

/** `micStarting`: our microphone is still being opened and published, shown as on so it does not flash muted. */
function snapshot(room: Room, localDeafened: boolean, micStarting: boolean): VoicePeer[] {
  const all: Participant[] = [room.localParticipant, ...room.remoteParticipants.values()];
  return all.map((p) => {
    const cam = p.getTrackPublication(Track.Source.Camera);
    const scr = p.getTrackPublication(Track.Source.ScreenShare);
    const mic = p.getTrackPublication(Track.Source.Microphone);
    const isLocal = p === room.localParticipant;
    return {
      identity: p.identity,
      isLocal,
      speaking: p.isSpeaking,
      micMuted: isLocal && micStarting ? false : !mic || mic.isMuted,
      camera: cam && !cam.isMuted ? cam.track : undefined,
      screen: scr && !scr.isMuted ? scr.track : undefined,
      deafened: isLocal ? localDeafened : readDeafened(p),
      serverMuted: serverMuted(p),
      serverDeafened: p.permissions?.canSubscribe === false,
      mobile: isLocal ? IS_MOBILE_DEVICE : p.attributes?.device === 'mobile',
    };
  });
}

const MIC_OPTIONS = { autoGainControl: true, noiseSuppression: true, echoCancellation: true, channelCount: 1 } as const;
const micOptions = (preferDevice = false) => {
  const id = getAudioPrefs().inputId;
  return id ? { ...MIC_OPTIONS, deviceId: preferDevice ? { ideal: id } : id } : { ...MIC_OPTIONS };
};

const LS_VOICE = 'oreol.voice';
const LS_MIC_OFF = 'oreol.micOff';
const LS_DEAFENED = 'oreol.deafened';
const VOICE_STARTED_ATTRIBUTE = 'voiceStartedAt';
const LEAVE_SOUND_MS = 650;
let voiceClockOffset: number | undefined;

function clockOffsetOf(serverTime: unknown, sentAt: number) {
  if (voiceClockOffset === undefined && typeof serverTime === 'number' && Number.isFinite(serverTime)) {
    voiceClockOffset = Math.round((sentAt + Date.now()) / 2 - serverTime);
  }
  return voiceClockOffset ?? 0;
}
/** channel: the voice channel's room (older saves have only the server: its first voice channel). */
type SavedVoice = { server: string; channel?: string; startedAt: number; seen?: number };
/** Rejoin voice only after a reload or a short drop: closing the tab and coming back later does not rejoin. */
const VOICE_RESUME_MS = 60_000;

export function savedVoice(): SavedVoice | null {
  try {
    const v = JSON.parse(localStorage.getItem(LS_VOICE) || 'null');
    if (!v || typeof v.server !== 'string') return null;
    if (!v.seen || Date.now() - v.seen > VOICE_RESUME_MS) {
      localStorage.removeItem(LS_VOICE);
      return null;
    }
    return v;
  } catch {
    return null;
  }
}

function saveVoice(v: SavedVoice | null) {
  try {
    if (v) localStorage.setItem(LS_VOICE, JSON.stringify({ ...v, seen: Date.now() }));
    else localStorage.removeItem(LS_VOICE);
  } catch {
    /* storage unavailable: rejoin is skipped */
  }
}

export const MIC_TEST_EVENT = 'oreol:mic-test';

const BYE = '{"t":"bye"}';
const LEAVE = '{"t":"leave"}';
const voiceRoomKey = (server: string | null, channel: string | null) => JSON.stringify([server, channel]);

async function voiceStep<T>(operation: Promise<T>, signal: AbortSignal, timeout: number): Promise<T> {
  let timer: number | undefined;
  const cancelled = new AbortController();
  try {
    const interrupted = new Promise<never>((_, reject) => {
      const abort = () => reject(signal.reason);
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true, signal: cancelled.signal });
      timer = window.setTimeout(() => reject(new Error(t('Истекло время подключения к голосу'))), timeout);
    });
    return await Promise.race([operation, interrupted]);
  } finally {
    window.clearTimeout(timer);
    cancelled.abort();
  }
}

export function useVoice(user: string, onMoved: (server: string, room: string) => void) {
  const roomRef = useRef<Room | null>(null);
  const joinAttempt = useRef(0);
  const removedFrom = useRef<{ server: string; room: string; at: number } | null>(null);
  const connectingRequest = useRef<AbortController | null>(null);
  const pendingDisconnects = useRef(new Map<string, () => Promise<void>>());
  const explicitLeaves = useRef(new WeakMap<Room, Set<string>>());
  // On phones the browser can hide the page while the media session is still active.
  useEffect(() => {
    if (IS_MOBILE_DEVICE) return;
    const onHide = (e: PageTransitionEvent) => {
      if (e.persisted || !roomRef.current || !serverRef.current || serverRef.current.startsWith('call-')) return;
      const body = JSON.stringify({ server: serverRef.current, channel: channelRef.current });
      navigator.sendBeacon('/api/voice/leaving', new Blob([body], { type: 'text/plain' }));
      // Tell peers we are leaving: the server only removes us after ~15 s, but their leave sound should play now.
      try {
        void roomRef.current.localParticipant.publishData(new TextEncoder().encode(BYE), { reliable: true });
      } catch {
        /* too late: the sound plays when the server removes the participant */
      }
    };
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, []);
  const audioBox = useRef<HTMLDivElement | null>(null);
  const [deafened, setDeafened] = useState(() => {
    try { return localStorage.getItem(LS_DEAFENED) === '1'; } catch { return false; }
  });
  const deafRef = useRef(deafened);
  const serverRef = useRef<string | null>(null);
  const channelRef = useRef<string | null>(null);
  const [state, setState] = useState<'idle' | 'connecting' | 'connected'>(() => (savedVoice() ? 'connecting' : 'idle'));
  const [connectingPhase, setConnectingPhase] = useState<'authentication' | 'webrtc' | null>(null);
  useEffect(() => {
    voiceNow.on = state !== 'idle';
  }, [state]);
  const [reconnecting, setReconnecting] = useState(false);
  const [peers, setPeers] = useState<VoicePeer[]>([]);
  const [quality, setQuality] = useState<Quality>('good');
  const [error, setError] = useState<string | null>(null);
  const [micWanted, setMicWanted] = useState(() => localStorage.getItem(LS_MIC_OFF) !== '1');
  const micWantedRef = useRef(micWanted);
  const micStartingRef = useRef(false);
  const changingMic = useRef<Room | null>(null);
  const setMicPref = (on: boolean) => {
    micWantedRef.current = on;
    setMicWanted(on);
    try {
      if (on) localStorage.removeItem(LS_MIC_OFF);
      else localStorage.setItem(LS_MIC_OFF, '1');
    } catch {
      /* private mode */
    }
  };
  const [startedAt, setStartedAt] = useState<number | null>(() => savedVoice()?.startedAt ?? null);
  const [rtt, setRtt] = useState<number | null>(null);
  const [server, setServer] = useState<string | null>(() => savedVoice()?.server ?? null);
  const [channel, setChannel] = useState<string | null>(() => savedVoice()?.channel ?? null);
  const setWhere = (srv: string | null, ch: string | null) => {
    serverRef.current = srv;
    channelRef.current = ch;
    setServer(srv);
    setChannel(ch);
  };

  if (!audioBox.current && typeof document !== 'undefined') {
    const box = document.createElement('div');
    box.style.display = 'none';
    document.body.appendChild(box);
    audioBox.current = box;
  }

  const refresh = useCallback(() => {
    const room = roomRef.current;
    if (!room) return;
    const leaving = explicitLeaves.current.get(room);
    const next = snapshot(room, deafRef.current, micStartingRef.current).filter((peer) => {
      const remote = room.remoteParticipants.get(peer.identity);
      return !remote || !leaving?.has(remote.sid);
    });
    // LiveKit events come in bursts (track subscription, metadata, speakers) while the snapshot is often unchanged;
    // a new array re-rendered the whole app for nothing.
    setPeers((prev) => (samePeers(prev, next) ? prev : next));
  }, []);

  const active = state !== 'idle';
  const [leavingSound, setLeavingSound] = useState(false);
  const leaveSoundTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(leaveSoundTimer.current), []);
  const needsCallAudio = active || leavingSound;
  useLayoutEffect(() => {
    if (!needsCallAudio || !IS_MOBILE_DEVICE) return;
    const session = callAudioSession();
    if (!session) return;
    const previous = session.type;
    prepareCallAudio();
    return () => {
      try {
        if (session.type === 'play-and-record') session.type = previous;
      } catch {
        // The document can already be inactive during teardown.
      }
    };
  }, [needsCallAudio]);

  // Default mobile playback stays on the native WebRTC element. Custom gain needs Web Audio.
  const mobileMix = useRef<AudioContext | null>(null);
  const audioTracks = useRef(new Map<RemoteAudioTrack, string>());
  const applyGain = useCallback((track: RemoteAudioTrack, who: string) => {
    const silent = deafRef.current || roomRef.current?.localParticipant.permissions?.canSubscribe === false;
    const gain = silent ? 0 : getAudioPrefs().outputVolume * getPeerVolume(who);
    if (IS_MOBILE_DEVICE) {
      if (gain === 1 || gain === 0) {
        track.setVolume(gain);
        track.setAudioContext(undefined);
        track.attachedElements.forEach((element) => { element.muted = gain === 0; });
        return;
      }
      mobileMix.current ??= new AudioContext();
      track.setAudioContext(mobileMix.current);
      if (mobileMix.current.state !== 'running') void mobileMix.current.resume().catch(() => undefined);
    }
    track.setVolume(gain);
  }, []);
  const applyGains = useCallback(() => {
    audioTracks.current.forEach((who, track) => applyGain(track, who));
  }, [applyGain]);

  const startPlayback = useCallback((room: Room) => {
    if (roomRef.current !== room) return;
    if (!IS_MOBILE_DEVICE) {
      void room.startAudio().catch(() => undefined);
      return;
    }
    prepareCallAudio();
    // LiveKit's startAudio unmutes every element when webAudioMix is disabled.
    // Play the elements directly so deafening and custom Web Audio gains stay in effect.
    room.remoteParticipants.forEach((participant) => participant.audioTrackPublications.forEach(({ track }) => {
      if (!track) return;
      applyGain(track as RemoteAudioTrack, participant.identity);
      track.attachedElements.forEach((element) => { void element.play().catch(() => undefined); });
    }));
  }, [applyGain]);

  useEffect(() => {
    if (!active || !IS_MOBILE_DEVICE) return;
    const resume = () => {
      if (document.hidden) return;
      const room = roomRef.current;
      if (!room) return;
      startPlayback(room);
      void room.startVideo();
      // Safari may have paused the sender even though the capture track has recovered.
      room.localParticipant.trackPublications.forEach(({ track }) => {
        const media = track?.mediaStreamTrack;
        if (track?.isUpstreamPaused && !track.isMuted && media?.readyState === 'live' && media.enabled && !media.muted) {
          void track.resumeUpstream().catch(() => undefined);
        }
      });
      refresh();
    };
    const unlock = () => {
      const room = roomRef.current;
      if (room && (!room.canPlaybackAudio || (mobileMix.current && mobileMix.current.state !== 'running') ||
        Array.from(audioTracks.current.keys()).some((track) => track.attachedElements.some((element) => element.paused)))) {
        startPlayback(room);
      }
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
      void mobileMix.current?.close();
      mobileMix.current = null;
    };
  }, [active, startPlayback, refresh]);
  const applyDeafen = useCallback((_on: boolean) => applyGains(), [applyGains]);

  const applyVolume = useCallback((_v: number) => applyGains(), [applyGains]);
  useEffect(() => subscribePeerVolume(() => applyVolume(getAudioPrefs().outputVolume)), [applyVolume]);

  const releaseRoom = useCallback((room: Room, key: string, delay = 0) => {
    let task: Promise<void> | undefined;
    let timer: number | undefined;
    const finish = () => {
      window.clearTimeout(timer);
      if (!task) {
        room.localParticipant.trackPublications.forEach(({ track }) => track?.stop());
        room.remoteParticipants.forEach((participant) => participant.audioTrackPublications.forEach(({ track }) => {
          if (!track) return;
          audioTracks.current.delete(track as RemoteAudioTrack);
          track.detach().forEach((el) => el.remove());
        }));
        let deadline: number;
        const grace = new Promise<void>((resolve) => { deadline = window.setTimeout(resolve, 4000); });
        task = Promise.race([room.disconnect().catch(() => undefined), grace]).finally(() => {
          window.clearTimeout(deadline);
          if (pendingDisconnects.current.get(key) === finish) pendingDisconnects.current.delete(key);
          window.dispatchEvent(new Event(VOICE_LOCAL));
        });
      }
      return task;
    };
    pendingDisconnects.current.set(key, finish);
    if (delay) timer = window.setTimeout(() => void finish(), delay);
    return finish;
  }, []);

  const join = useCallback(async (serverId: string, channelRoom: string, resumeFrom?: number) => {
    removedFrom.current = null;
    const prev = roomRef.current;
    if (serverRef.current === serverId && channelRef.current === channelRoom) return;
    const attempt = ++joinAttempt.current;
    connectingRequest.current?.abort();
    roomRef.current = null;
    if (prev) releaseRoom(prev, voiceRoomKey(serverRef.current, channelRef.current));
    const target = voiceRoomKey(serverId, channelRoom);
    // A different room can connect while the old room finishes its network teardown.
    for (const [key, disconnect] of pendingDisconnects.current) {
      if (key !== target) void disconnect();
    }
    micStartingRef.current = false;
    setReconnecting(false);
    setPeers([]);
    setStartedAt(null);
    if (serverId.startsWith('call-')) saveVoice(null);
    setWhere(serverId, channelRoom);
    setError(null);
    setConnectingPhase(null);
    setState('connecting');
    await pendingDisconnects.current.get(target)?.();
    let retryWithFullIce = false;
    for (let retry = 0; retry <= 1; retry++) {
      if (joinAttempt.current !== attempt) return;
      const request = new AbortController();
      connectingRequest.current = request;
      let retryable = true;
      try {
        setConnectingPhase('authentication');
        const tokenSentAt = Date.now();
        const response = fetch('/api/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ server: serverId, channel: channelRoom, device: IS_MOBILE_DEVICE ? 'mobile' : 'desktop', resume: resumeFrom != null }),
          signal: request.signal,
        }).then(async (res) => {
          const data = await res.json();
          if (!res.ok) {
            retryable = res.status >= 500 && res.status !== 503;
            throw new Error(data.error ? serverText(data.error) : t('Не удалось получить токен'));
          }
          return data;
        });
        const data = await voiceStep(response, request.signal, 8000);
        const clockOffset = clockOffsetOf(data.serverTime, tokenSentAt);

        if (joinAttempt.current !== attempt) return;
        const room = new Room({
          // Remote camera quality follows the tile's real pixels: on iPhone one CSS pixel is 3 device pixels,
          // and sizing by CSS pixels delivered a layer three times smaller and a blurry picture.
          adaptiveStream: { pixelDensity: 'screen', pauseVideoInBackground: !IS_MOBILE_DEVICE },
          dynacast: true,
          audioCaptureDefaults: micOptions(),
          // Own camera at 720p 30 fps (without an explicit size phones often captured 640x480).
          videoCaptureDefaults: { resolution: VideoPresets.h720.resolution, ...(getAudioPrefs().videoId ? { deviceId: getAudioPrefs().videoId } : {}) },
          audioOutput: getAudioPrefs().outputId ? { deviceId: getAudioPrefs().outputId } : undefined,
          publishDefaults: {
            dtx: false,
            red: true,
            videoEncoding: { maxBitrate: 2_000_000, maxFramerate: 30 },
            videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360],
            // A muted microphone is really released on phones: iOS otherwise kept recording (the indicator stayed on)
            // and played its mic-off sound every time the app went to the background. Not on desktop: there a Bluetooth
            // headset would switch profiles (and sound) on every mute.
            stopMicTrackOnMute: IS_MOBILE_DEVICE,
          },
          webAudioMix: !IS_MOBILE_DEVICE,
          // A reload must not drop us from the channel, so no "leave" is sent when the page unloads.
          // After reload we join with the same identity: LiveKit replaces the old connection and others see no leave/join.
          // If the tab is closed for good, the server removes the participant on timeout.
          disconnectOnPageLeave: false,
        });
        roomRef.current = room;
        let established = false;
        let sessionStart: number | null = null;
        let publishingStart = false;
        const syncVoiceStart = () => {
          if (!established || roomRef.current !== room || serverId.startsWith('call-')) return null;
          // Carry the earliest start on every present participant so it survives the first person leaving.
          const resumeStart = resumeFrom != null && Number.isFinite(resumeFrom) && !room.remoteParticipants.size
            ? Math.round(resumeFrom - clockOffset) : Infinity;
          let start = sessionStart ?? resumeStart;
          for (const participant of [room.localParticipant, ...room.remoteParticipants.values()]) {
            const joined = participant.joinedAt?.getTime();
            const shared = Number(participant.attributes[VOICE_STARTED_ATTRIBUTE]);
            if (joined && Number.isFinite(joined)) start = Math.min(start, joined);
            if (Number.isSafeInteger(shared) && shared > 0) start = Math.min(start, shared);
          }
          if (!Number.isFinite(start)) start = Date.now() - clockOffset;
          if (start !== sessionStart) {
            sessionStart = start;
            setStartedAt(start + clockOffset);
          }
          const value = String(start);
          if (!publishingStart && room.localParticipant.attributes[VOICE_STARTED_ATTRIBUTE] !== value) {
            publishingStart = true;
            void room.localParticipant.setAttributes({ [VOICE_STARTED_ATTRIBUTE]: value }).then(() => {
              publishingStart = false;
              if (sessionStart !== start) syncVoiceStart();
            }, () => { publishingStart = false; });
          }
          return start + clockOffset;
        };
        room.on(RoomEvent.ParticipantConnected, syncVoiceStart);
        room.on(RoomEvent.ParticipantDisconnected, syncVoiceStart);
        room.on(RoomEvent.ParticipantAttributesChanged, syncVoiceStart);
        const events = [
          RoomEvent.ParticipantConnected,
          RoomEvent.ParticipantDisconnected,
          RoomEvent.ActiveSpeakersChanged,
          RoomEvent.TrackPublished,
          RoomEvent.TrackUnpublished,
          RoomEvent.TrackSubscribed,
          RoomEvent.TrackUnsubscribed,
          RoomEvent.TrackMuted,
          RoomEvent.TrackUnmuted,
          RoomEvent.LocalTrackPublished,
          RoomEvent.LocalTrackUnpublished,
          RoomEvent.ParticipantMetadataChanged,
        ] as const;
        events.forEach((ev) => room.on(ev, refresh));
        room.on(RoomEvent.ParticipantPermissionsChanged, (_previous, participant) => {
          if (participant === room.localParticipant) {
            if (serverMuted(participant)) {
              micStartingRef.current = false;
              void room.localParticipant.setMicrophoneEnabled(false).catch(() => undefined);
            }
            applyGains();
          }
          refresh();
        });
        // Peer join/leave sounds. A peer reloading means the same identity reconnects
        // (leave and join almost at once); such pairs stay silent.
        const leaveTimers = new Map<string, number>();
        // Peers already announced as gone (via the "bye" signal) do not sound again when the server removes them later.
        const announced = new Set<string>();
        const leaving = new Set<string>();
        explicitLeaves.current.set(room, leaving);
        const leaveSoon = (who: string, ms: number) => {
          window.clearTimeout(leaveTimers.get(who));
          leaveTimers.set(
            who,
            window.setTimeout(() => {
              leaveTimers.delete(who);
              announced.add(who);
              playSound('peer-leave');
            }, ms),
          );
        };
        room.on(RoomEvent.ParticipantConnected, (p: Participant) => {
          if (leaving.delete(p.sid)) refresh();
          const t = leaveTimers.get(p.identity);
          if (t != null) {
            window.clearTimeout(t);
            leaveTimers.delete(p.identity);
            return;
          }
          announced.delete(p.identity); // Left (sound played) and came back: a new join.
          playSound('peer-join');
        });
        room.on(RoomEvent.ParticipantDisconnected, (p: Participant) => {
          leaving.delete(p.sid);
          if (room.remoteParticipants.has(p.identity)) return;
          if (announced.delete(p.identity)) return;
          // A short pause only to keep reloads silent (leave and join almost at once).
          leaveSoon(p.identity, 700);
        });
        // A peer closed or reloaded the page: wait a little, and play the leave sound if they do not return.
        room.on(RoomEvent.DataReceived, (data: Uint8Array, who?: Participant) => {
          if (!who) return;
          const signal = new TextDecoder().decode(data);
          if (signal === BYE) {
            leaveSoon(who.identity, 2500);
          } else if (signal === LEAVE && !leaving.has(who.sid)) {
            leaving.add(who.sid);
            window.clearTimeout(leaveTimers.get(who.identity));
            leaveTimers.delete(who.identity);
            if (!announced.has(who.identity)) playSound('peer-leave');
            announced.add(who.identity);
            refresh();
          }
        });
        room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub: RemoteTrackPublication, who: Participant) => {
          if (roomRef.current === room && track.kind === Track.Kind.Audio) {
            const el = track.attach();
            (el as HTMLAudioElement).dataset.peer = who.identity;
            audioBox.current?.appendChild(el);
            audioTracks.current.set(track as RemoteAudioTrack, who.identity);
            applyGain(track as RemoteAudioTrack, who.identity);
          }
        });
        room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
          audioTracks.current.delete(track as RemoteAudioTrack);
          track.detach().forEach((el) => el.remove());
        });
        room.on(RoomEvent.ConnectionQualityChanged, (q: ConnectionQuality, p: Participant) => {
          if (roomRef.current === room && p === room.localParticipant) setQuality(toQuality(q));
        });
        room.on(RoomEvent.Reconnecting, () => {
          if (roomRef.current !== room) return;
          setQuality('bad');
          setReconnecting(true);
        });
        room.on(RoomEvent.Reconnected, () => {
          if (roomRef.current !== room) return;
          applyGains();
          if (IS_MOBILE_DEVICE) startPlayback(room);
          setQuality('good');
          setReconnecting(false);
          syncVoiceStart();
          refresh();
        });
        room.on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
          if (roomRef.current !== room || !established) return;
          if (reason === DisconnectReason.PARTICIPANT_REMOVED) {
            removedFrom.current = { server: serverId, room: channelRoom, at: Date.now() };
          }
          // Closing or reloading the tab is CLIENT_INITIATED: keep the record to rejoin voice.
          // Kicked by the server or the connection did not recover: forget it.
          if (reason !== DisconnectReason.CLIENT_INITIATED) saveVoice(null);
          roomRef.current = null;
          micStartingRef.current = false;
          setWhere(null, null);
          setState('idle');
          setReconnecting(false);
          setPeers([]);
          setStartedAt(null);
        });
        room.on(RoomEvent.LocalTrackUnpublished, (pub: LocalTrackPublication) => {
          pub.track?.detach();
        });

        micStartingRef.current = !IS_MOBILE_DEVICE && micWantedRef.current;
        try {
          // Request full ICE on retry only if signalling succeeded but media could not connect.
          const options = retryWithFullIce ? { disableIceLite: true } : undefined;
          room.once(RoomEvent.SignalConnected, () => { retryWithFullIce = true; });
          setConnectingPhase('webrtc');
          const connection = room.connect(data.url, data.token, options);
          void connection.then(() => {
            if (request.signal.aborted && roomRef.current !== room) void room.disconnect().catch(() => undefined);
          }, () => undefined);
          // Let both LiveKit deadlines run (15 s for signalling, then 15 s for WebRTC).
          await voiceStep(connection, request.signal, 32_000);
        } catch (err) {
          if (joinAttempt.current !== attempt) return;
          console.error('LiveKit connect failed', data.url, err);
          const why = err instanceof Error ? err.message : String(err);
          throw new Error(t('Не удалось подключиться к голосу ({0}): {1}', { 0: data.url, 1: why }));
        }
        if (roomRef.current !== room) return;
        established = true;
        if (deafRef.current) {
          void room.localParticipant.setMetadata(JSON.stringify({ deafened: true })).catch(() => undefined);
        }
        // On mobile the microphone is only opened by the microphone button.
        if (!IS_MOBILE_DEVICE) void (async () => {
          try {
            if (micWantedRef.current && !serverMuted(room.localParticipant)) await room.localParticipant.setMicrophoneEnabled(true, micOptions());
            if (roomRef.current !== room) return;
            if (!micWantedRef.current && room.localParticipant.isMicrophoneEnabled) await room.localParticipant.setMicrophoneEnabled(false);
          } catch {
            if (roomRef.current === room) setError(t('Нет доступа к микрофону, вы в канале без звука'));
          } finally {
            if (roomRef.current === room) {
              micStartingRef.current = false;
              refresh();
            }
          }
        })();
        startPlayback(room);
        // After reload the browser may block audio until a gesture; resume on the first click or tap.
        if (!IS_MOBILE_DEVICE && !room.canPlaybackAudio) {
          const input = new AbortController();
          const unlock = () => {
            input.abort();
            if (roomRef.current === room) void room.startAudio().catch(() => undefined);
          };
          room.once(RoomEvent.Disconnected, () => input.abort());
          window.addEventListener('pointerdown', unlock, { signal: input.signal });
          window.addEventListener('keydown', unlock, { signal: input.signal });
        }
        const started = serverId.startsWith('call-') ? resumeFrom ?? Date.now() : syncVoiceStart() ?? Date.now();
        setConnectingPhase(null);
        setState('connected');
        setStartedAt(started);
        if (!serverId.startsWith('call-')) saveVoice({ server: serverId, channel: channelRoom, startedAt: started });
        if (resumeFrom == null) playSound('join');
        refresh();
        return;
      } catch (e) {
        if (joinAttempt.current !== attempt) return;
        setConnectingPhase(null);
        request.abort();
        const failedRoom = roomRef.current;
        roomRef.current = null;
        const teardown = failedRoom ? releaseRoom(failedRoom, target)() : undefined;
        micStartingRef.current = false;
        if (retryable && retry === 0) {
          if (teardown) await teardown;
          continue;
        }
        setWhere(null, null);
        setState('idle');
        saveVoice(null);
        setError(e instanceof Error ? e.message : t('Ошибка подключения к голосу'));
      } finally {
        if (connectingRequest.current === request) connectingRequest.current = null;
      }
    }
  }, [user, refresh, releaseRoom, applyGain, applyGains, startPlayback]);

  // While in voice, mark the tab alive: after a reload this mark brings us back to voice,
  // but not if the tab was closed and reopened more than a minute later.
  useEffect(() => {
    if (state !== 'connected' || !server || server.startsWith('call-') || !channel || startedAt == null) return;
    const mark = () => channelRef.current === channel && roomRef.current && saveVoice({ server, channel, startedAt });
    mark();
    const id = window.setInterval(mark, 15_000);
    window.addEventListener('pagehide', mark);
    document.addEventListener('visibilitychange', mark);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('pagehide', mark);
      document.removeEventListener('visibilitychange', mark);
    };
  }, [state, server, channel, startedAt]);

  const leave = useCallback(() => {
    removedFrom.current = null;
    ++joinAttempt.current;
    connectingRequest.current?.abort();
    setConnectingPhase(null);
    micStartingRef.current = false;
    saveVoice(null);
    if (!roomRef.current) {
      setState('idle');
      setWhere(null, null);
    }
    const room = roomRef.current;
    if (!room) return;
    const key = voiceRoomKey(serverRef.current, channelRef.current);
    // Play the leave sound first and disconnect when it ends: on iPhone stopping the microphone
    // switches the phone's audio route and cut the sound. The UI leaves immediately.
    const connected = room.state === 'connected';
    if (connected) {
      const playing = playSound('leave');
      if (playing && IS_MOBILE_DEVICE) {
        // The UI can become idle before the sound finishes using the call's audio session.
        setLeavingSound(true);
        window.clearTimeout(leaveSoundTimer.current);
        leaveSoundTimer.current = window.setTimeout(() => setLeavingSound(false), LEAVE_SOUND_MS);
      }
      void room.localParticipant.publishData(new TextEncoder().encode(LEAVE), { reliable: true }).catch(() => undefined);
    }
    roomRef.current = null;
    setWhere(null, null);
    setState('idle');
    setReconnecting(false);
    setPeers([]);
    setStartedAt(null);
    if (!connected) return void releaseRoom(room, key)();
    // Peers can no longer hear us or be heard, though the connection lives until the sound ends.
    audioTracks.current.forEach((_who, t) => {
      t.setVolume(0);
      t.attachedElements.forEach((el) => { el.muted = true; });
    });
    room.localParticipant.getTrackPublication(Track.Source.Microphone)?.mute().catch(() => undefined);
    releaseRoom(room, key, LEAVE_SOUND_MS);
  }, [releaseRoom]);

  useEffect(() => {
    const moderated = (event: Event) => {
      const { serverId, source, destination } = (event as CustomEvent<VoiceModeration>).detail;
      const removed = removedFrom.current;
      const activeHere = serverRef.current === serverId && channelRef.current === source;
      const justRemoved = removed?.server === serverId && removed.room === source && Date.now() - removed.at < 15_000;
      if (destination && (activeHere || justRemoved)) {
        onMoved(serverId, destination);
        void join(serverId, destination);
      }
      else if (!destination && activeHere) leave();
    };
    window.addEventListener(VOICE_MODERATED, moderated);
    return () => window.removeEventListener(VOICE_MODERATED, moderated);
  }, [join, leave, onMoved]);

  const toggleMic = useCallback(async () => {
    const room = roomRef.current;
    if (room && serverMuted(room.localParticipant)) {
      setError(t('Микрофон отключён владельцем сервера'));
      return;
    }
    if (!room || room.state !== 'connected' || micStartingRef.current) {
      if (IS_MOBILE_DEVICE) return;
      const next = !micWantedRef.current;
      micStartingRef.current = false;
      setMicPref(next);
      refresh();
      playSound(next ? 'mic-on' : 'mic-off');
      return;
    }
    if (changingMic.current === room) return;
    changingMic.current = room;
    let track: LocalAudioTrack | undefined;
    try {
      const participant = room.localParticipant;
      const publication = participant.getTrackPublication(Track.Source.Microphone);
      const next = !participant.isMicrophoneEnabled;
      if (next) prepareCallAudio();
      if (IS_MOBILE_DEVICE && next && !publication) {
        // An exact device ID makes LiveKit retry capture even when permission was denied.
        track = await createLocalAudioTrack(micOptions(true));
        if (roomRef.current !== room) return;
        await participant.publishTrack(track);
      } else {
        const updated = await participant.setMicrophoneEnabled(next, micOptions());
        if (next) track = updated?.audioTrack;
      }
      if (roomRef.current !== room) return;
      setMicPref(next);
      playSound(next ? 'mic-on' : 'mic-off');
    } catch (error) {
      if (roomRef.current === room) {
        track?.stop();
        const denied = error instanceof Error && (error.name === 'NotAllowedError' || error.name === 'SecurityError');
        setError(denied ? t('Нет доступа к микрофону. Разрешите его в настройках браузера') : t('Нет доступа к микрофону'));
      }
    } finally {
      // The room may have closed while the browser was waiting for permission.
      if (roomRef.current !== room) track?.stop();
      if (changingMic.current === room) changingMic.current = null;
      refresh();
    }
  }, [refresh]);

  // Microphone test in settings: the call microphone is really muted for the duration
  // (peers do not hear the test and the UI shows it as muted), then restored.
  useEffect(() => {
    let held = false;
    const onTest = (e: Event) => {
      const on = (e as CustomEvent<boolean>).detail;
      const pub = roomRef.current?.localParticipant.getTrackPublication(Track.Source.Microphone);
      if (on) {
        if (!pub || pub.isMuted || roomRef.current?.state !== 'connected') return;
        held = true;
        void pub.mute().finally(refresh);
      } else if (held) {
        held = false;
        if (pub && micWantedRef.current) void pub.unmute().finally(refresh);
      }
    };
    window.addEventListener(MIC_TEST_EVENT, onTest);
    return () => window.removeEventListener(MIC_TEST_EVENT, onTest);
  }, [refresh]);

  const toggleDeafen = useCallback(async () => {
    if (roomRef.current?.localParticipant.permissions?.canSubscribe === false) {
      setError(t('Звук отключён владельцем сервера'));
      return;
    }
    const next = !deafRef.current;
    deafRef.current = next;
    setDeafened(next);
    try {
      if (next) localStorage.setItem(LS_DEAFENED, '1');
      else localStorage.removeItem(LS_DEAFENED);
    } catch {
      /* storage blocked */
    }
    applyDeafen(next);
    playSound(next ? 'deafen' : 'undeafen');
    roomRef.current?.localParticipant.setMetadata(JSON.stringify({ deafened: next })).catch(() => undefined);
    refresh();
  }, [applyDeafen, refresh]);

  const toggleCamera = useCallback(async () => {
    const room = roomRef.current;
    if (!room) return;
    try {
      const id = getAudioPrefs().videoId;
      const turnOn = !room.localParticipant.isCameraEnabled;
      // On phones without a camera chosen in settings, use the last one (front by default).
      if (turnOn && !id && IS_MOBILE_DEVICE) {
        await room.localParticipant.setCameraEnabled(true, { resolution: VideoPresets.h720.resolution, facingMode: getFacing() });
      } else {
        if (turnOn) setFacing('user');
        await room.localParticipant.setCameraEnabled(turnOn, { resolution: VideoPresets.h720.resolution, ...(id ? { deviceId: id } : {}) });
      }
    } catch {
      setError(t('Нет доступа к камере'));
    }
    refresh();
  }, [refresh]);

  // Switch front/back camera by restarting the same track with another camera,
  // so peers see the change without the video turning off.
  useEffect(() => {
    let busy = false;
    const onFlip = async () => {
      const track = roomRef.current?.localParticipant.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined;
      if (!track || busy) return;
      busy = true;
      const next = getFacing() === 'user' ? 'environment' : 'user';
      try {
        await track.restartTrack({ facingMode: next, resolution: VideoPresets.h720.resolution });
        setFacing(next);
      } catch {
        setError(t('Не удалось переключить камеру'));
      } finally {
        busy = false;
        refresh();
      }
    };
    window.addEventListener(FLIP_EVENT, onFlip);
    return () => window.removeEventListener(FLIP_EVENT, onFlip);
  }, [refresh]);

  const screenSharePending = useRef(false);
  const toggleScreen = useCallback(async () => {
    const room = roomRef.current;
    if (!room || screenSharePending.current) return;
    const participant = room.localParticipant;
    const next = !participant.isScreenShareEnabled;
    if (next && !navigator.mediaDevices?.getDisplayMedia) {
      setError(t('Этот браузер не поддерживает демонстрацию экрана'));
      return;
    }
    screenSharePending.current = true;
    try {
      if (next) {
        const supported = navigator.mediaDevices.getSupportedConstraints() as MediaTrackSupportedConstraints & {
          restrictOwnAudio?: boolean;
        };
        const restrictOwnAudio = supported.restrictOwnAudio === true;
        const [video, audio] = await participant.createScreenTracks({
          audio: restrictOwnAudio ? { restrictOwnAudio: true } : true,
          systemAudio: restrictOwnAudio ? 'include' : 'exclude',
          selfBrowserSurface: 'exclude',
        });
        const audioSettings = audio?.mediaStreamTrack.getSettings() as (MediaTrackSettings & {
          restrictOwnAudio?: boolean;
        }) | undefined;
        const shareAudio = audio && (audioSettings?.restrictOwnAudio === true
          || video.mediaStreamTrack.getSettings().displaySurface === 'browser');
        if (!shareAudio) audio?.stop();
        let published = false;
        try {
          if (roomRef.current !== room) return;
          await participant.publishTrack(video);
          if (shareAudio && video.mediaStreamTrack.readyState === 'live' && roomRef.current === room) {
            await participant.publishTrack(audio);
          }
          published = true;
        } finally {
          if (!published || roomRef.current !== room || video.mediaStreamTrack.readyState === 'ended'
            || !participant.getTrackPublication(Track.Source.ScreenShare)) {
            video.stop();
            audio?.stop();
            await Promise.all([participant.unpublishTrack(video), audio && participant.unpublishTrack(audio)]);
          }
        }
      } else {
        await participant.setScreenShareEnabled(false);
      }
      if (roomRef.current === room && participant.isScreenShareEnabled === next) playSound(next ? 'share-on' : 'share-off');
    } catch {
      setError(t('Не удалось переключить демонстрацию экрана'));
    } finally {
      screenSharePending.current = false;
      refresh();
    }
  }, [refresh]);

  // Joined or left voice: tell everyone through the chat socket so their lists update without delay.
  const announcedRoom = useRef<string | null>(null);
  useEffect(() => {
    const activeRoom = state === 'connected' && server && channel ? JSON.stringify([server, channel]) : null;
    if (activeRoom !== announcedRoom.current) window.dispatchEvent(new Event(VOICE_LOCAL));
    announcedRoom.current = activeRoom;
  }, [state, server, channel]);

  // Ping to LiveKit: RTT of the active ICE candidate pair (fallback: signalling RTT).
  useEffect(() => {
    if (state !== 'connected') {
      setRtt(null);
      return;
    }
    type Transport = { getStats(): Promise<RTCStatsReport> | undefined };
    type Engine = { pcManager?: { publisher?: Transport; subscriber?: Transport }; client?: { rtt?: number } };
    let alive = true;
    const read = async () => {
      const engine = (roomRef.current as unknown as { engine?: Engine } | null)?.engine;
      let ms: number | null = null;
      for (const t of [engine?.pcManager?.subscriber, engine?.pcManager?.publisher]) {
        if (!t || ms != null) continue;
        try {
          const report = await t.getStats();
          if (!report) continue;
          // The pair actually carrying traffic comes from transport stats; otherwise any selected/nominated pair.
          // Chrome sometimes reports currentRoundTripTime as 0 (no checks yet or a stale pair); then use
          // totalRoundTripTime / responsesReceived and never show zero.
          let selectedId: string | undefined;
          report.forEach((r) => {
            if (r.type === 'transport' && (r as RTCTransportStats).selectedCandidatePairId) selectedId = (r as RTCTransportStats).selectedCandidatePairId;
          });
          const pairRtt = (pair: RTCIceCandidatePairStats) => {
            if (pair.currentRoundTripTime && pair.currentRoundTripTime > 0) return pair.currentRoundTripTime * 1000;
            if (pair.totalRoundTripTime && pair.responsesReceived) return (pair.totalRoundTripTime / pair.responsesReceived) * 1000;
            return null;
          };
          let best: number | null = null;
          report.forEach((r) => {
            if (r.type !== 'candidate-pair') return;
            const pair = r as RTCIceCandidatePairStats & { selected?: boolean };
            const chosen = selectedId ? r.id === selectedId : (pair.nominated || pair.selected) && pair.state === 'succeeded';
            if (!chosen) return;
            const v = pairRtt(pair);
            if (v != null && v > 0) best = v;
          });
          if (best != null) ms = Math.max(1, Math.round(best));
        } catch {
          /* transport not ready yet */
        }
      }
      if (ms == null && engine?.client?.rtt && engine.client.rtt > 0) ms = Math.max(1, Math.round(engine.client.rtt));
      if (alive) setRtt(ms);
    };
    void read();
    const id = window.setInterval(() => void read(), 2000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [state]);

  useEffect(() => {
    let last = getAudioPrefs();
    return subscribeAudioPrefs(() => {
      const p = getAudioPrefs();
      const room = roomRef.current;
      if (room && p.inputId !== last.inputId) void room.switchActiveDevice('audioinput', p.inputId || 'default').catch(() => undefined);
      if (room && p.outputId !== last.outputId) void room.switchActiveDevice('audiooutput', p.outputId || 'default').catch(() => undefined);
      if (room && p.videoId !== last.videoId) void room.switchActiveDevice('videoinput', p.videoId || 'default').catch(() => undefined);
      if (p.outputVolume !== last.outputVolume) applyVolume(p.outputVolume);
      last = p;
    });
  }, []);

  useEffect(() => {
    if (state !== 'connected') return;
    let ac: AudioContext | null = null;
    let busy = false;
    const ensure = async () => {
      const track = roomRef.current?.localParticipant.getTrackPublication(Track.Source.Microphone)?.track as LocalAudioTrack | undefined;
      if (!track || busy) return;
      const prefs = getAudioPrefs();
      const needsProcessor = (rancAvailable && prefs.rancNoiseSuppression)
        || !IS_MOBILE_DEVICE || !prefs.autoSensitivity || prefs.inputVolume !== 1;
      if (needsProcessor === Boolean(track.getProcessor())) return;
      busy = true;
      try {
        if (!needsProcessor) {
          await track.stopProcessor();
          return;
        }
        ac ??= createMicAudioContext();
        await track.setAudioContext(ac);
        await track.setProcessor(createMicProcessor());
      } catch (e) {
        console.warn('mic processor', e);
      } finally {
        busy = false;
      }
    };
    void ensure();
    const resume = () => {
      if (!document.hidden && ac && ac.state !== 'running') void ac.resume().catch(() => undefined);
    };
    document.addEventListener('visibilitychange', resume);
    document.addEventListener('click', resume, true);
    document.addEventListener('keydown', resume, true);
    const id = window.setInterval(() => void ensure(), 500);
    return () => {
      document.removeEventListener('visibilitychange', resume);
      document.removeEventListener('click', resume, true);
      document.removeEventListener('keydown', resume, true);
      window.clearInterval(id);
      void ac?.close();
    };
  }, [state]);

  useEffect(() => () => {
    ++joinAttempt.current;
    connectingRequest.current?.abort();
    const room = roomRef.current;
    roomRef.current = null;
    if (room) void room.disconnect().catch(() => undefined);
    for (const disconnect of pendingDisconnects.current.values()) void disconnect();
  }, []);

  const local = peers.find((p) => p.isLocal);
  return {
    state,
    connectingPhase,
    server,
    /** Room of the voice channel we are in (its chat room), null when not in voice. */
    channel,
    peers,
    // One link quality for everything (status, icon, dot, ping color): the worse of LiveKit's estimate and ping.
    // Status used to follow LiveKit while ping had its own thresholds, giving a green "Connected" next to a red ping.
    quality: linkQuality(quality, rtt),
    reconnecting,
    error,
    clearError: () => setError(null),
    startedAt,
    micOn: local ? !local.micMuted && !local.serverMuted : !IS_MOBILE_DEVICE && micWanted,
    cameraOn: Boolean(local?.camera),
    screenOn: Boolean(local?.screen),
    deafened: deafened || !!local?.serverDeafened,
    rtt,
    join,
    leave,
    leaveIfCurrent: (id: string) => { if (serverRef.current === id) leave(); },
    toggleMic,
    toggleDeafen,
    toggleCamera,
    toggleScreen,
    micTrack: () => roomRef.current?.localParticipant.getTrackPublication(Track.Source.Microphone)?.track?.mediaStreamTrack,
  };
}

export type VoiceApi = ReturnType<typeof useVoice>;

export type RosterEntry = { identity: string; isMuted: boolean; deafened?: boolean; serverMuted?: boolean; serverDeafened?: boolean; camera?: boolean; screen?: boolean; mobile?: boolean; startedAt?: number | null };
/** Who is in each voice channel of a server, by the channel's room. */
export type Roster = Record<string, RosterEntry[]>;
const NO_ROSTER: Roster = {};
/** Last known rosters per server, so switching servers shows people at once. Also fed by the server icon poll. */
const rosterCache = new Map<string, Roster>();
const sameRoster = (a: Roster | undefined, b: Roster) => !!a && JSON.stringify(a) === JSON.stringify(b);

async function fetchRoster(server: string): Promise<Roster> {
  const request = new AbortController();
  const sentAt = Date.now();
  try {
    const response = fetch(`/api/voice/participants?server=${encodeURIComponent(server)}`, { signal: request.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(`Voice roster request failed: ${r.status}`);
        const data = await r.json() as { rooms?: Roster; serverTime?: number };
        const offset = clockOffsetOf(data.serverTime, sentAt);
        return Object.fromEntries(Object.entries(data.rooms ?? {}).map(([room, peers]) => [room,
          peers.map((peer) => peer.startedAt ? { ...peer, startedAt: peer.startedAt + offset } : peer),
        ]));
      });
    const rooms = await voiceStep(response, request.signal, 8000) ?? NO_ROSTER;
    if (!sameRoster(rosterCache.get(server), rooms)) rosterCache.set(server, rooms);
    return rooms;
  } finally {
    request.abort();
  }
}

/** Rosters of the server's voice channels, polled; the channel we are live in is taken from LiveKit by the caller. */
export function useVoiceRoster(server: string): Roster {
  const [list, setList] = useState<{ server: string; rooms: Roster } | null>(null);
  useEffect(() => {
    if (!server) return;
    let alive = true;
    const load = async (force = false) => {
      try {
        const rooms = await fetchRoster(server);
        // Same roster, same object: otherwise the whole app re-rendered on every poll.
        if (alive) setList((prev) => (!force && prev && prev.server === server && sameRoster(prev.rooms, rooms) ? prev : { server, rooms }));
      } catch {
        /* backend unavailable */
      }
    };
    load();
    // Someone else joined or left: refetch now and once more a bit later (LiveKit removes leavers with a delay).
    let again = 0;
    const onVoice = () => {
      void load(true);
      window.clearTimeout(again);
      again = window.setTimeout(() => void load(true), 900);
    };
    window.addEventListener(VOICE_CHANGED, onVoice);
    window.addEventListener(VOICE_LOCAL, onVoice);
    const id = window.setInterval(() => document.visibilityState === 'visible' && load(), 1500);
    const onVis = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      alive = false;
      window.clearInterval(id);
      window.clearTimeout(again);
      window.removeEventListener(VOICE_CHANGED, onVoice);
      window.removeEventListener(VOICE_LOCAL, onVoice);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [server]);
  if (list && list.server === server) return list.rooms;
  return rosterCache.get(server) ?? NO_ROSTER;
}

/** People in voice per server (all its voice channels), for the server icons. */
export function useVoiceServerRosters(servers: string[]) {
  const [rosters, setRosters] = useState<Record<string, Roster>>({});
  const key = servers.join(',');
  useEffect(() => {
    if (!key) return;
    let alive = true;
    const pending = new Set<string>();
    const load = () => {
      for (const server of key.split(',')) {
        if (pending.has(server)) continue;
        pending.add(server);
        void fetchRoster(server).then((rooms) => {
          if (alive) setRosters((prev) => sameRoster(prev[server], rooms) ? prev : { ...prev, [server]: rooms });
        }).catch(() => undefined).finally(() => pending.delete(server));
      }
    };
    void load();
    const id = window.setInterval(() => document.visibilityState === 'visible' && load(), 3000);
    let again = 0;
    const onVoice = () => {
      void load();
      window.clearTimeout(again);
      again = window.setTimeout(() => void load(), 900);
    };
    window.addEventListener(VOICE_CHANGED, onVoice);
    window.addEventListener(VOICE_LOCAL, onVoice);
    return () => {
      alive = false;
      window.clearInterval(id);
      window.clearTimeout(again);
      window.removeEventListener(VOICE_CHANGED, onVoice);
      window.removeEventListener(VOICE_LOCAL, onVoice);
    };
  }, [key]);
  return rosters;
}

export function voiceBadgeCount(server: string, roster: Roster | undefined, me: string,
  voice: Pick<VoiceApi, 'state' | 'server' | 'channel' | 'peers'>) {
  const liveRoom = voice.state === 'connected' && voice.server === server ? voice.channel : null;
  const people = new Set<string>();
  for (const [room, peers] of Object.entries(roster ?? {})) {
    if (room === liveRoom) continue;
    for (const { identity } of peers) if (identity !== me) people.add(identity);
  }
  if (liveRoom) {
    people.add(me);
    for (const { identity } of voice.peers) people.add(identity);
  }
  return people.size;
}
