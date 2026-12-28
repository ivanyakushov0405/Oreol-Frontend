import { useEffect, useRef, useState, type RefObject } from 'react';
import type { AppState } from '../../app/useAppState';
import { CALL_RING_PERIOD_MS, playSound } from '../../shared/audio/sounds';
import { serverText, t } from '../../shared/i18n';

type Call = {
  id: string; peer: string; room: string; peerJoined?: boolean; dismissed?: boolean;
  startedAt?: number; ringStartedAt?: number; state: 'incoming' | 'outgoing' | 'active' | 'available';
};
export type CallEvent = (Omit<Call, 'startedAt'> & { elapsedMs?: number }) | { state: 'error' | 'ended'; id?: string; room?: string; reason?: string };

export function directCallActivity(call?: Call) {
  return call?.state === 'incoming' ? t('Звонит') : call?.peerJoined ? t('Участвует в звонке') : null;
}

const RESUME_CALL = 'oreol.direct.activeCall';
const joined = (call?: Call) => call?.state === 'active' || call?.state === 'outgoing';

export function savedDirectCall() {
  try { return sessionStorage.getItem(RESUME_CALL); } catch { return null; }
}

function saveDirectCall(id?: string) {
  try {
    if (id) sessionStorage.setItem(RESUME_CALL, id);
    else sessionStorage.removeItem(RESUME_CALL);
  } catch {
    // Calls can still run when session storage is disabled.
  }
}

export function useDirectCall(app: AppState, socket: RefObject<WebSocket | null>, open: (peer: string) => Promise<{ room: string }>) {
  const [rooms, setRooms] = useState<Record<string, Call>>({});
  const current = useRef<Record<string, Call>>({});
  const accepting = useRef<string>();
  const update = (room: string, call?: Call) => {
    const next = { ...current.current };
    if (call) next[room] = call;
    else delete next[room];
    current.current = next;
    setRooms(next);
  };
  const call = Object.values(rooms).find(joined);
  const incomingCalls = app.status === 'dnd' ? [] : Object.values(rooms).filter((item) => item.state === 'incoming' && !item.dismissed);

  const send = (action: string, room: string, id?: string) => {
    if (socket.current?.readyState !== WebSocket.OPEN) {
      app.notify(t('Нет соединения'), 'error');
      return false;
    }
    const activeId = Object.values(current.current).find(joined)?.id ?? null;
    socket.current.send(JSON.stringify({ type: 'call', action, room, id, activeId }));
    return true;
  };
  const start = async (peer: string) => {
    try {
      const chat = await open(peer);
      if (!joined(current.current[chat.room])) send('start', chat.room);
    } catch (err) { app.notify((err as Error).message, 'error'); }
  };
  const respond = (invite: Call, accept: boolean) => {
    if (current.current[invite.room]?.id !== invite.id) return;
    if (send(accept ? 'accept' : 'end', invite.room, invite.id) && accept) accepting.current = invite.id;
  };
  const receive = (event: CallEvent) => {
    if (event.state === 'error') {
      accepting.current = undefined;
      if (event.reason) app.notify(serverText(event.reason), 'error');
      return;
    }
    if (!event.room) return;
    const previous = current.current[event.room];
    if (event.state === 'ended' && previous?.id !== event.id) return;
    if (joined(previous) && (event.state === 'ended' || event.state === 'available')) {
      app.voice.leaveIfCurrent(previous.id);
      if (savedDirectCall() === previous.id) saveDirectCall();
    }
    if (event.state === 'ended') {
      if (accepting.current === event.id) accepting.current = undefined;
      update(event.room);
    } else if ('peer' in event) {
      const sameCall = previous?.id === event.id ? previous : undefined;
      const { elapsedMs, ...roomCall } = event;
      update(event.room, {
        ...roomCall,
        dismissed: sameCall?.dismissed,
        startedAt: sameCall?.startedAt ?? (elapsedMs === undefined ? undefined : Date.now() - elapsedMs),
        ringStartedAt: event.state === 'outgoing' ? sameCall?.ringStartedAt ?? Date.now() : undefined,
      });
      if (joined(event) && (!joined(previous) || previous.id !== event.id)) {
        saveDirectCall(event.id);
        void app.voice.join(event.id, event.room);
        if (accepting.current === event.id) {
          accepting.current = undefined;
          void open(event.peer).catch((err: Error) => app.notify(err.message, 'error'));
        }
      }
    }
  };
  useEffect(() => {
    if (call && app.voice.server !== call.id) send('end', call.room, call.id);
  }, [call, app.voice.server]);
  const ringing = incomingCalls.length > 0 || call?.state === 'outgoing';
  useEffect(() => {
    if (!ringing) return;
    const startedAt = Date.now();
    let timer: number;
    let nextRing = startedAt + CALL_RING_PERIOD_MS;
    let stop = playSound('incoming-call');
    const repeat = () => {
      stop?.();
      stop = playSound('incoming-call');
      nextRing += CALL_RING_PERIOD_MS;
      schedule();
    };
    const schedule = () => {
      const now = Date.now();
      nextRing = Math.max(nextRing, startedAt + (Math.floor((now - startedAt) / CALL_RING_PERIOD_MS) + 1) * CALL_RING_PERIOD_MS);
      timer = window.setTimeout(repeat, nextRing - now);
    };
    schedule();
    return () => {
      window.clearTimeout(timer);
      stop?.();
    };
  }, [ringing]);
  const resumeMissed = (id: string) => {
    if (savedDirectCall() !== id) return;
    saveDirectCall();
    app.voice.leaveIfCurrent(id);
  };
  const disconnected = () => {
    accepting.current = undefined;
    current.current = {};
    setRooms({});
  };
  const handlers = useRef({ receive, disconnected, resumeMissed });
  handlers.current = { receive, disconnected, resumeMissed };
  return {
    call, rooms, incomingCalls, start, respond, handlers,
    end: () => { if (call) send('end', call.room, call.id); },
    dismiss: (invite: Call) => {
      if (current.current[invite.room]?.id !== invite.id) return;
      update(invite.room, { ...invite, dismissed: true });
    },
  };
}
