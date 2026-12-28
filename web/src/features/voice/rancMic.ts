import { RancProcessor } from 'ranc-web';
import wasm from 'ranc-web/ranc.wasm?url&no-inline';
import workletUrl from 'ranc-web/worklet.js?worker&url';
import { trackRancStatus } from './rancStatus';

export const rancAvailable: boolean = import.meta.env.OREOL_RANC_ENABLED;

export function createMicAudioContext() {
  if (rancAvailable) {
    try {
      return new AudioContext({ sampleRate: 48000 });
    } catch {
      // Keep native microphone processing if the browser cannot create a 48 kHz context.
    }
  }
  return new AudioContext();
}

export function attachRanc(
  context: AudioContext,
  track: MediaStreamTrack,
  source: MediaStreamAudioSourceNode,
  output: AudioNode,
  scope: 'call' | 'test',
) {
  const load = new AbortController();
  const report = trackRancStatus(scope);
  let processor: RancProcessor | undefined;
  let restoreCapture: (() => Promise<void>) | undefined;
  let cleanup: Promise<void> | undefined;
  const reportContext = () => report({ phase: context.state === 'running' ? 'active' : 'waiting' });

  const detach = () => {
    load.abort();
    cleanup ??= (async () => {
      context.removeEventListener('statechange', reportContext);
      if (!processor) return;
      processor.node.onprocessorerror = null;
      source.connect(output);
      source.disconnect(processor.node);
      await processor.dispose();
      await restoreCapture?.();
    })();
    return cleanup;
  };

  let stage: 'audio' | 'model' | 'wasm' | 'worklet' = 'audio';
  const start = async () => {
    if (!context.audioWorklet || (context.sampleRate !== 48000 && context.sampleRate !== 32000)) {
      throw new Error(`AudioWorklet is unavailable at ${context.sampleRate} Hz`);
    }
    stage = 'model';
    const response = await fetch('/models/nc-med.ranc', { signal: load.signal });
    if (!response.ok) throw new Error(`model request returned HTTP ${response.status}`);
    const model = await response.arrayBuffer();
    if (new TextDecoder().decode(model.slice(0, 4)) !== 'RANC') throw new Error('invalid RANC model header');
    stage = 'wasm';
    const binary = await fetch(wasm, { signal: load.signal });
    if (!binary.ok) throw new Error(`WASM request returned HTTP ${binary.status}`);
    const module = await WebAssembly.compile(await binary.arrayBuffer());
    load.signal.throwIfAborted();
    stage = 'worklet';
    const active = await RancProcessor.create({ context, model, wasm: module, workletUrl });
    if (load.signal.aborted || context.state === 'closed') {
      await active.dispose();
      return;
    }

    active.node.connect(output);
    source.connect(active.node);
    source.disconnect(output);
    processor = active;
    context.addEventListener('statechange', reportContext);
    reportContext();
    active.node.onprocessorerror = () => {
      void detach();
      report({ phase: 'failed', stage: 'processing', detail: '' });
      console.warn('RANC worklet failed, using browser microphone processing');
    };

    if (track.getSettings().noiseSuppression === true) {
      const { noiseSuppression = true, ...constraints } = track.getConstraints();
      const disabled = track.applyConstraints({ ...constraints, noiseSuppression: false })
        .then(() => track.getSettings().noiseSuppression === false, () => false);
      restoreCapture = async () => {
        if (await disabled && track.readyState === 'live') {
          await track.applyConstraints({ ...track.getConstraints(), noiseSuppression }).catch(() => undefined);
        }
      };
    }
  };
  report({ phase: 'loading' });
  void start().catch((error: unknown) => {
    if (load.signal.aborted) return;
    const detail = error instanceof Error ? error.message : String(error);
    report({ phase: 'failed', stage, detail });
    console.warn('RANC initialization failed, using browser microphone processing', stage, error);
  });
  return () => {
    report({ phase: 'idle' });
    return detach();
  };
}
