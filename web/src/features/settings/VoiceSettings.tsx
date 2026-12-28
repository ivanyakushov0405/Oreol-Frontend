import { useEffect, useId, useRef, useState } from 'react';
import { Track } from 'livekit-client';
import { canPickOutput, SENS_MAX, SENS_MIN, setAudioPrefs, useAudioPrefs } from '../../shared/audio/audioPrefs';
import { playSound } from '../../shared/audio/sounds';
import { Icon } from '../../shared/icons';
import { MIC_TEST_EVENT } from '../voice/useVoice';
import { createMicProcessor } from '../voice/micProcessor';
import { createMicAudioContext, rancAvailable } from '../voice/rancMic';
import { useRancStatus } from '../voice/rancStatus';
import { Toggle } from './Toggle';
import { Select } from '../../shared/ui/Select';
import { t } from '../../shared/i18n';

const MIC_CAPTURE = { autoGainControl: true, noiseSuppression: true, echoCancellation: true, channelCount: 1 };

function useDevices() {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const refresh = () => {
    navigator.mediaDevices
      ?.enumerateDevices()
      .then(setDevices)
      .catch(() => undefined);
  };
  useEffect(() => {
    refresh();
    navigator.mediaDevices?.addEventListener('devicechange', refresh);
    return () => navigator.mediaDevices?.removeEventListener('devicechange', refresh);
  }, []);
  return { devices, refresh };
}

function DeviceSelect({
  kind,
  value,
  onChange,
  devices,
}: {
  kind: MediaDeviceKind;
  value: string;
  onChange: (id: string) => void;
  devices: MediaDeviceInfo[];
}) {
  const list = devices.filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
  const word = kind === 'audioinput' ? t('Микрофон') : kind === 'videoinput' ? t('Камера') : t('Динамики');
  const opts = [{ id: '', label: t('По умолчанию (системное)') }, ...list.map((d, i) => ({ id: d.deviceId, label: d.label || `${word} ${i + 1}` }))];
  return <Select value={value} options={opts} onChange={onChange} />;
}

const METER_MIN = -80;

function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  format,
  onChange,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
  disabled?: boolean;
}) {
  return (
    <div className="slider">
      <div className="slider-head">
        <span className="field-label">{label}</span>
        <b>{format(value)}</b>
      </div>
      <input
        type="range"
        className="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label={label}
      />
    </div>
  );
}

const meterProgress = (db: number) => Math.max(0, Math.min(1, (db - METER_MIN) / -METER_MIN));

function LevelMeter({ fill, threshold, active }: { fill: React.RefObject<HTMLDivElement>; threshold: number | null; active: boolean }) {
  const th = threshold === null ? null : meterProgress(threshold) * 100;
  return (
    <div className={'level-meter' + (active ? '' : ' idle')}>
      <div ref={fill} className={'lm-fill' + (th === null ? ' pass' : '')} />
      {th !== null && <div className="lm-threshold" style={{ left: `${th}%` }} />}
    </div>
  );
}

export function VoiceDevices() {
  const prefs = useAudioPrefs();
  const rancId = useId();
  const sensitivityId = useId();
  const rancOn = rancAvailable && prefs.rancNoiseSuppression;
  const { devices, refresh } = useDevices();
  const [testing, setTesting] = useState(false);
  const rancStatus = useRancStatus(testing);
  const rancMessage = !rancAvailable ? t('Модель RANC недоступна') : !rancOn ? null : {
    idle: t('Запустите проверку микрофона или включите микрофон в звонке'),
    loading: t('Загрузка шумоподавления'),
    waiting: t('Браузер приостановил обработку. Нажмите на страницу, чтобы продолжить'),
    active: t('RANC обрабатывает звук'),
    failed: t('RANC не запустился. Используется обычная обработка микрофона'),
  }[rancStatus.phase];
  const rancFailure = rancOn && rancStatus.phase === 'failed' ? {
    audio: t('Аудиоконтекст'),
    model: t('Загрузка модели'),
    wasm: t('Загрузка и компиляция WebAssembly'),
    worklet: t('Запуск аудиопроцессора'),
    processing: t('Обработка звука'),
  }[rancStatus.stage] : null;
  const testFill = useRef<HTMLDivElement>(null);
  const thresholdFill = useRef<HTMLDivElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const needLabels = devices.length > 0 && devices.every((d) => !d.label);
  const audioRef = useRef<HTMLAudioElement>(null);
  // Phones only let an audio context run when it is started inside the tap: one made after the microphone prompt
  // stays suspended and the meter stood at zero. It is made on the tap and kept for the whole test.
  const acRef = useRef<AudioContext | null>(null);
  const startTest = () => {
    if (testing) return setTesting(false);
    try {
      acRef.current ??= createMicAudioContext();
      void acRef.current.resume().catch(() => undefined);
    } catch {
      /* the effect makes one */
    }
    setTesting(true);
  };
  useEffect(() => () => void acRef.current?.close().catch(() => undefined), []);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const getPrefs = () => prefsRef.current;

  // The call microphone is muted during the test (see MIC_TEST_EVENT in useVoice).
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(MIC_TEST_EVENT, { detail: testing }));
    return () => {
      if (testing) window.dispatchEvent(new CustomEvent(MIC_TEST_EVENT, { detail: false }));
    };
  }, [testing]);

  useEffect(() => {
    if (!testing) {
      testFill.current?.style.removeProperty('--mic-level');
      thresholdFill.current?.style.removeProperty('--mic-level');
      thresholdFill.current?.removeAttribute('data-pass');
      void acRef.current?.close().catch(() => undefined);
      acRef.current = null;
      return;
    }
    let alive = true;
    let stream: MediaStream | null = null;
    let destroyProcessor: (() => Promise<void>) | undefined;
    let raf = 0;
    const el = audioRef.current;
    (async () => {
      try {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: prefs.inputId ? { ...MIC_CAPTURE, deviceId: { exact: prefs.inputId } } : MIC_CAPTURE,
          });
        } catch (e) {
          // The saved microphone is gone or changed id (OverconstrainedError/NotFoundError): fall back to the default one.
          const name = (e as DOMException)?.name;
          if (!prefs.inputId || (name !== 'OverconstrainedError' && name !== 'NotFoundError' && name !== 'NotReadableError')) throw e;
          stream = await navigator.mediaDevices.getUserMedia({ audio: MIC_CAPTURE });
          setAudioPrefs({ inputId: '' });
        }
        if (!alive) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        refresh(); // Device labels are only available after permission is granted.
        setErr(null);
        const ac = (acRef.current ??= createMicAudioContext());
        if (ac.state !== 'running') await ac.resume().catch(() => undefined);
        if (!alive) return;
        const an = ac.createAnalyser();
        an.fftSize = 1024;
        const processor = createMicProcessor(an);
        await processor.init({ kind: Track.Kind.Audio, track: stream.getAudioTracks()[0]!, audioContext: ac });
        if (!alive) {
          await processor.destroy();
          return;
        }
        destroyProcessor = () => processor.destroy();
        const buf = new Float32Array(an.fftSize);
        let smooth = -100;
        const loop = () => {
          an.getFloatTimeDomainData(buf);
          let sum = 0;
          for (const sample of buf) sum += sample * sample;
          const volume = getPrefs().inputVolume;
          const db = Math.max(-100, 10 * Math.log10(sum / buf.length * volume * volume || 1e-10));
          smooth = db > smooth ? db : smooth * 0.85 + db * 0.15; // Fast attack, slow release.
          const level = String(meterProgress(smooth));
          testFill.current?.style.setProperty('--mic-level', level);
          thresholdFill.current?.style.setProperty('--mic-level', level);
          thresholdFill.current?.toggleAttribute('data-pass', smooth >= getPrefs().sensitivity);
          raf = requestAnimationFrame(loop);
        };
        loop();
        if (el) {
          if (processor.processedTrack) el.srcObject = new MediaStream([processor.processedTrack]);
          el.volume = getPrefs().outputVolume;
          const sinkable = el as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
          if (prefs.outputId && sinkable.setSinkId) await sinkable.setSinkId(prefs.outputId).catch(() => undefined);
          await el.play().catch(() => undefined);
        }
      } catch (e) {
        if (alive) {
          const name = (e as DOMException)?.name;
          setErr(
            name === 'NotAllowedError' || name === 'SecurityError'
              ? t('Нет доступа к микрофону. Разрешите его в настройках браузера')
              : name === 'NotFoundError'
                ? t('Микрофон не найден. Подключите устройство ввода')
                : name === 'NotReadableError'
                  ? t('Микрофон занят другим приложением')
                  : t('Не удалось запустить проверку микрофона'),
          );
          setTesting(false);
        }
      }
    })();
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
      void destroyProcessor?.();
      if (el) el.srcObject = null;
    };
  }, [testing, prefs.inputId, prefs.outputId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = prefs.outputVolume;
  }, [prefs.outputVolume]);

  const askLabels = async () => {
    try {
      const st = await navigator.mediaDevices.getUserMedia({ audio: true });
      st.getTracks().forEach((t) => t.stop());
      refresh();
    } catch {
      setErr(t('Нет доступа к микрофону. Разрешите его в настройках браузера'));
    }
  };

  return (
    <>
      <div className="card">
        <h3>{t('Устройства')}</h3>
        <div className="device-grid">
          <label>
            <span className="field-label">{t('Устройство ввода')}</span>
            <DeviceSelect kind="audioinput" devices={devices} value={prefs.inputId} onChange={(id) => setAudioPrefs({ inputId: id })} />
            <Slider
              label={t('Громкость ввода')}
              value={Math.round(prefs.inputVolume * 100)}
              min={0}
              max={200}
              format={(v) => `${v}%`}
              onChange={(v) => setAudioPrefs({ inputVolume: v / 100 })}
            />
          </label>
          <label>
            <span className="field-label">{t('Устройство вывода')}</span>
            {canPickOutput ? (
              <DeviceSelect kind="audiooutput" devices={devices} value={prefs.outputId} onChange={(id) => setAudioPrefs({ outputId: id })} />
            ) : (
              <p className="hint" style={{ margin: '10px 0 0' }}>
                {t('Этот браузер не умеет выбирать динамики, звук идёт в системное устройство')}
              </p>
            )}
            <Slider
              label={t('Громкость вывода')}
              value={Math.round(prefs.outputVolume * 100)}
              min={0}
              max={100}
              format={(v) => `${v}%`}
              onChange={(v) => setAudioPrefs({ outputVolume: v / 100 })}
            />
          </label>
        </div>
        {needLabels && (
          <p className="hint" style={{ margin: '12px 0 0' }}>
            {t('Браузер скрывает названия устройств.')}{' '}
            <button type="button" className="link-btn" onClick={askLabels}>
              {t('Разрешить доступ к микрофону')}
            </button>
          </p>
        )}
      </div>

      <div className="card">
        <div className="row-between">
          <div>
            <h3>{t('Проверка микрофона')}</h3>
            <p className="hint" style={{ margin: 0 }}>
              {testing ? t('Говорите: вы слышите себя так, как вас слышат другие') : t('Скажите что-нибудь и послушайте себя в наушниках')}
            </p>
          </div>
          <button type="button" className={'btn ' + (testing ? 'btn-secondary' : 'btn-primary')} onClick={startTest}>
            <Icon name={testing ? 'mic-off' : 'mic'} size={18} />
            {testing ? t('Остановить') : t('Проверить')}
          </button>
        </div>
        <LevelMeter fill={testFill} threshold={null} active={testing} />
        {err && <p className="hint danger-text" style={{ margin: '10px 0 0' }}>{err}</p>}
        <audio ref={audioRef} hidden />
      </div>

      <div className="card">
        <div className="row-between">
          <div>
            <h3 id={rancId}>{t('Шумоподавление RANC')}</h3>
            <p id={rancId + '-hint'} className="hint" role="status" style={{ margin: 0 }}>
              {rancMessage}
              {rancFailure && rancStatus.phase === 'failed' && <><br />{rancFailure}{rancStatus.detail && ` · ${rancStatus.detail}`}</>}
            </p>
          </div>
          <Toggle on={rancOn} onChange={(v) => setAudioPrefs({ rancNoiseSuppression: v })} disabled={!rancAvailable}
            labelledBy={rancId} describedBy={rancMessage ? rancId + '-hint' : undefined} />
        </div>
      </div>

      <div className="card">
        <div className="row-between">
          <div>
            <h3>{t('Чувствительность ввода')}</h3>
            <p className="hint" style={{ margin: 0 }}>
              {prefs.autoSensitivity
                ? (rancOn ? t('Микрофон передаёт очищенный RANC звук без ручного порога') : t('Ручной порог отключён'))
                : (rancOn ? t('Порог применяется к звуку после шумоподавления') : t('Звук тише порога не передаётся. Зелёная полоса: голос проходит'))}
            </p>
          </div>
          <div className="inline-toggle">
            <span id={sensitivityId}>{t('Автоматическая чувствительность')}</span>
            <Toggle on={prefs.autoSensitivity} onChange={(v) => setAudioPrefs({ autoSensitivity: v })} labelledBy={sensitivityId} />
          </div>
        </div>
        <div className={'sens' + (prefs.autoSensitivity ? ' off' : '')}>
          <LevelMeter fill={thresholdFill} threshold={prefs.sensitivity} active={testing} />
          <input
            type="range"
            className="range"
            min={SENS_MIN}
            max={SENS_MAX}
            step={1}
            value={prefs.sensitivity}
            disabled={prefs.autoSensitivity}
            onChange={(e) => setAudioPrefs({ sensitivity: Number(e.target.value) })}
            aria-label={t('Порог чувствительности')}
          />
          <div className="sens-scale">
            <span>{t('Ловит тихий голос')}</span>
            <b>{prefs.sensitivity}{t(' дБ')}</b>
            <span>{t('Только громкий голос')}</span>
          </div>
          {!testing && !prefs.autoSensitivity && (
            <p className="hint" style={{ margin: '6px 0 0' }}>
              {t('Нажмите «Проверить» выше, чтобы видеть свой голос относительно порога')}
            </p>
          )}
        </div>
      </div>
    </>
  );
}

export function CameraSettings() {
  const prefs = useAudioPrefs();
  const { devices, refresh } = useDevices();
  const [preview, setPreview] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const cams = devices.filter((d) => d.kind === 'videoinput');

  useEffect(() => {
    if (!preview) return;
    let alive = true;
    let stream: MediaStream | null = null;
    const el = videoRef.current;
    navigator.mediaDevices
      .getUserMedia({ video: prefs.videoId ? { deviceId: { exact: prefs.videoId } } : true })
      .then((st) => {
        stream = st;
        if (!alive) return st.getTracks().forEach((t) => t.stop());
        setErr(null);
        refresh();
        if (el) {
          el.srcObject = st;
          void el.play().catch(() => undefined);
        }
      })
      .catch(() => {
        if (alive) {
          setErr(t('Нет доступа к камере. Разрешите её в настройках браузера'));
          setPreview(false);
        }
      });
    return () => {
      alive = false;
      stream?.getTracks().forEach((t) => t.stop());
      if (el) el.srcObject = null;
    };
  }, [preview, prefs.videoId]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="card">
      <div className="row-between">
        <div>
          <h3>{t('Камера')}</h3>
          <p className="hint" style={{ margin: 0 }}>
            {cams.length === 0 ? t('Нажмите «Предпросмотр», чтобы браузер нашёл камеру') : t('Включается кнопкой камеры в голосовом канале')}
          </p>
        </div>
        <button type="button" className={'btn ' + (preview ? 'btn-secondary' : 'btn-primary')} onClick={() => setPreview((v) => !v)}>
          <Icon name={preview ? 'video-off' : 'video'} size={18} />
          {preview ? t('Остановить') : t('Предпросмотр')}
        </button>
      </div>
      <div className="device-grid one">
        <label>
          <span className="field-label">{t('Устройство')}</span>
          <DeviceSelect kind="videoinput" devices={devices} value={prefs.videoId} onChange={(id) => setAudioPrefs({ videoId: id })} />
        </label>
      </div>
      <div className={'cam-preview' + (preview ? ' on' : '')}>
        <video ref={videoRef} muted playsInline className="mirror" />
        {!preview && (
          <span>
            <Icon name="video-off" size={28} />
            {t('Предпросмотр выключен')}
          </span>
        )}
      </div>
      {err && <p className="hint danger-text" style={{ margin: '10px 0 0' }}>{err}</p>}
    </div>
  );
}

// Russian keys, translated when rendered so a live language switch picks them up.
const SOUND_LIST = [
  ['join', 'Вход'],
  ['leave', 'Выход'],
  ['mic-on', 'Микрофон вкл.'],
  ['mic-off', 'Микрофон выкл.'],
  ['undeafen', 'Звук вкл.'],
  ['deafen', 'Звук выкл.'],
  ['share-on', 'Демонстрация'],
  ['share-off', 'Конец демонстрации'],
  ['incoming-call', 'Входящий звонок'],
  ['message', 'Уведомление'],
] as const;

export function SoundSettings() {
  const prefs = useAudioPrefs();
  return (
    <div className="card">
      <div className="row-between">
        <div>
          <h3>{t('Звуки')}</h3>
          <p className="hint" style={{ margin: 0 }}>
            {t('Вход и выход из голосового, микрофон, наушники, демонстрация')}
          </p>
        </div>
        <Toggle on={prefs.sounds} onChange={(v) => setAudioPrefs({ sounds: v })} />
      </div>
      <div className={'sub-settings' + (prefs.sounds ? '' : ' off')}>
        <div className="sound-volume">
          <h4>{t('Громкость звуков')}</h4>
          <input
            type="range"
            className="range"
            min={0}
            max={100}
            value={Math.round(prefs.soundVolume * 100)}
            disabled={!prefs.sounds}
            onChange={(e) => setAudioPrefs({ soundVolume: Number(e.target.value) / 100 })}
            onPointerUp={() => playSound('join')}
            aria-label={t('Громкость звуков')}
          />
        </div>
        <section className="sound-test">
          <h4>{t('Протестировать звуки')}</h4>
          <div className="sound-chips">
            {SOUND_LIST.map(([id, label]) => (
              <button key={id} type="button" className="btn btn-secondary btn-sm" disabled={!prefs.sounds} onClick={() => playSound(id)}>
                <Icon name="voice" size={20} />
                {t(label)}
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
