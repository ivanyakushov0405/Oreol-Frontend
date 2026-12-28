import { useSyncExternalStore } from 'react';

type Scope = 'call' | 'test';
type Phase = 'idle' | 'loading' | 'waiting' | 'active' | 'failed';
type FailureStage = 'audio' | 'model' | 'wasm' | 'worklet' | 'processing';
type Status = { phase: Exclude<Phase, 'failed'> } | { phase: 'failed'; stage: FailureStage; detail: string };
const idle: Status = { phase: 'idle' };

const current = new Map<Scope, { owner: symbol; status: Status }>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function trackRancStatus(scope: Scope) {
  const owner = Symbol();
  current.set(scope, { owner, status: idle });
  return (status: Status) => {
    const state = current.get(scope);
    if (state?.owner !== owner || (status.phase !== 'failed' && state.status.phase === status.phase)) return;
    state.status = status;
    listeners.forEach((listener) => listener());
  };
}

export function useRancStatus(testing: boolean) {
  return useSyncExternalStore(subscribe, () => current.get(testing ? 'test' : 'call')?.status ?? idle);
}
