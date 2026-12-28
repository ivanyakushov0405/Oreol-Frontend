import type { AudioProcessorOptions, Track, TrackProcessor } from 'livekit-client';
import { getAudioPrefs, subscribeAudioPrefs } from '../../shared/audio/audioPrefs';
import { attachRanc, rancAvailable } from './rancMic';

/**
 * Microphone processing before sending: optional RANC, input gain and noise gate.
 * The gate runs on the audio thread, not a page timer: a 20 ms setInterval missed openings under page load
 * (and ran once a second in background tabs), making speech choppy.
 */
const GATE_SRC = `
class OreolGate extends AudioWorkletProcessor {
  constructor() {
    super();
    this.vol = 1; this.auto = true; this.thr = -50;
    this.pow = 0; this.g = 1; this.holdUntil = 0;
    this.port.onmessage = (e) => { const d = e.data; this.vol = d.vol; this.auto = d.auto; this.thr = d.thr; };
  }
  process(inputs, outputs) {
    const inp = inputs[0] && inputs[0][0];
    const out = outputs[0];
    if (!out || !out[0]) return true;
    if (!inp) { for (const ch of out) ch.fill(0); return true; }
    const n = inp.length, vol = this.vol;
    let s = 0;
    for (let i = 0; i < n; i++) { const x = inp[i] * vol; s += x * x; }
    // smoothed power (~25 ms), same as the level meter in settings
    this.pow += (s / n - this.pow) * Math.min(1, n / (0.025 * sampleRate));
    const db = 10 * Math.log10(this.pow || 1e-10);
    // stay open 400 ms after speech so word endings and short pauses are not cut
    if (this.auto || db > this.thr) this.holdUntil = currentTime + 0.4;
    const open = currentTime < this.holdUntil;
    const k = 1 - Math.exp(-1 / ((open ? 0.004 : 0.08) * sampleRate)); // opens in ~4 ms, closes in ~80 ms
    const target = open ? 1 : 0;
    const o = out[0];
    let g = this.g;
    for (let i = 0; i < n; i++) { g += (target - g) * k; o[i] = inp[i] * vol * g; }
    this.g = g;
    for (let c = 1; c < out.length; c++) out[c].set(o);
    return true;
  }
}
registerProcessor('oreol-gate', OreolGate);
`;

const loaded = new WeakMap<BaseAudioContext, Promise<void>>();
function loadGate(ac: BaseAudioContext) {
  let p = loaded.get(ac);
  if (!p) {
    const url = URL.createObjectURL(new Blob([GATE_SRC], { type: 'application/javascript' }));
    p = ac.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
    loaded.set(ac, p);
  }
  return p;
}

const gateParams = () => {
  const p = getAudioPrefs();
  return { vol: p.inputVolume, auto: p.autoSensitivity, thr: p.sensitivity };
};

export function createMicProcessor(meter?: AnalyserNode): TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
  let src: MediaStreamAudioSourceNode | null = null;
  let node: AudioWorkletNode | GainNode | null = null;
  let dest: MediaStreamAudioDestinationNode | null = null;
  let unsub: (() => void) | null = null;
  let detachRanc: (() => Promise<void>) | undefined;

  const teardown = async () => {
    const detached = detachRanc?.();
    detachRanc = undefined;
    unsub?.();
    unsub = null;
    [src, meter, node].forEach((n) => n?.disconnect());
    src = node = null;
    await detached;
  };

  const build = async (opts: AudioProcessorOptions) => {
    const ac = opts.audioContext;
    if (ac.state === 'suspended') void ac.resume().catch(() => undefined);
    const source = ac.createMediaStreamSource(new MediaStream([opts.track]));
    src = source;
    if (dest && dest.context !== ac) {
      dest.stream.getAudioTracks().forEach((track) => track.stop());
      dest = null;
    }
    dest ??= ac.createMediaStreamDestination();
    let updateLevel: () => void;
    try {
      await loadGate(ac);
      const w = new AudioWorkletNode(ac, 'oreol-gate', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      updateLevel = () => w.port.postMessage(gateParams());
      node = w;
    } catch {
      // Without AudioWorklet only input gain, no gate (better no gate than choppy audio).
      const g = ac.createGain();
      g.gain.value = getAudioPrefs().inputVolume;
      updateLevel = () => g.gain.setTargetAtTime(getAudioPrefs().inputVolume, ac.currentTime, 0.03);
      node = g;
    }
    const input = meter ?? node;
    source.connect(input);
    meter?.connect(node);
    node.connect(dest);

    let wanted = false;
    let detach: (() => Promise<void>) | undefined;
    let stopping = Promise.resolve();
    const updatePrefs = () => {
      updateLevel();
      const enabled = rancAvailable && getAudioPrefs().rancNoiseSuppression;
      if (enabled === wanted) return;
      wanted = enabled;
      if (wanted) {
        void stopping.then(() => {
          if (wanted && !detach) detach = attachRanc(ac, opts.track, source, input, meter ? 'test' : 'call');
        });
      } else if (detach) {
        stopping = detach();
        detach = undefined;
      }
    };
    detachRanc = () => {
      wanted = false;
      return detach?.() ?? stopping;
    };
    updatePrefs();
    unsub = subscribeAudioPrefs(updatePrefs);
  };

  const proc: TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> = {
    name: 'oreol-mic',
    async init(opts) {
      await build(opts);
      proc.processedTrack = dest!.stream.getAudioTracks()[0];
    },
    async restart(opts) {
      // Device change: new track, same output, so peers notice nothing.
      await teardown();
      await build(opts);
      proc.processedTrack = dest!.stream.getAudioTracks()[0];
    },
    async destroy() {
      await teardown();
      dest?.stream.getTracks().forEach((t) => t.stop());
      dest = null;
    },
  };
  return proc;
}
