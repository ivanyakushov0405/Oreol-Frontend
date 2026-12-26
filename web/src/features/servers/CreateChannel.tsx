import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, ApiError } from '../../shared/api';
import { Icon } from '../../shared/icons';
import { lang, onLang, plural, t } from '../../shared/i18n';
import { SERVER_UPDATED, handleOf, type Channel, type Server } from '../../shared/model';
import { WelcomeMessage, welcomeParts } from '../chat/WelcomeMessage';
import { Dialog } from '../../shared/ui/Dialog';
import { HoldButton } from '../../shared/ui/HoldButton';
import { Select } from '../../shared/ui/Select';

export const MAX_CHANNEL_NAME = 32;
type Kind = Channel['kind'] | 'welcome';

/**
 * Same shape the server stores. Text: lowercase, dashes for spaces, only letters, digits, dash and underscore.
 * Voice: case and single spaces kept.
 */
export const channelName = (v: string, kind: Kind) =>
  kind === 'voice'
    ? v.replace(/[^\p{L}\p{N}_ .'-]/gu, '').replace(/\s{2,}/g, ' ').replace(/^[\s_.'-]+/, '')
    : v
        .toLowerCase()
        .replace(/\s+/g, '-')
        .replace(/[^\p{L}\p{N}_-]/gu, '')
        .replace(/-{2,}/g, '-')
        .replace(/^[-_]+/, '');
/** What is sent: trailing separators the user was still typing are dropped. */
const finalName = (v: string) => v.replace(/[\s_.'-]+$/, '');

const channelsPath = (server: Server, c?: Channel) =>
  `/api/servers/${encodeURIComponent(server.id)}/channels${c ? '/' + encodeURIComponent(c.id) : ''}`;
const applyServer = (srv: Server) => window.dispatchEvent(new CustomEvent<Server>(SERVER_UPDATED, { detail: srv }));
const failText = (err: unknown, fallback: string) => (err instanceof ApiError ? err.fields.name || err.message : fallback);

const WELCOME_VARIABLES = ['{username}', '{server}', '{count}'] as const;
const MAX_WELCOME_LENGTH = 2000;
const VARIABLE_PATTERN = /({(?:username|server|count)})/g;
const VARIABLE_MIME = 'application/x-oreol-welcome-variable';

function templateText(editor: HTMLElement) {
  return editor.innerText.replace(/\u200b/g, '');
}

function templateNodes(value: string) {
  return value.split(VARIABLE_PATTERN).filter(Boolean).map((text) => {
    if (!WELCOME_VARIABLES.some((variable) => variable === text)) return document.createTextNode(text);
    const token = document.createElement('span');
    token.className = 'welcome-variable welcome-token';
    token.dataset.variable = text;
    token.dataset.label = text.slice(1, -1);
    token.contentEditable = 'false';
    token.draggable = true;
    token.textContent = text;
    return token;
  });
}

function WelcomeTemplateField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const field = useRef<HTMLDivElement>(null);
  const caret = useRef<Range | null>(null);
  const moving = useRef<HTMLElement | null>(null);
  const available = WELCOME_VARIABLES.filter((variable) => !value.includes(variable));
  useLayoutEffect(() => {
    const editor = field.current;
    if (editor && templateText(editor) !== value) editor.replaceChildren(...templateNodes(value));
  }, [value]);
  useEffect(() => {
    const remember = () => {
      const selection = document.getSelection();
      if (selection?.rangeCount && field.current?.contains(selection.getRangeAt(0).commonAncestorContainer)) {
        caret.current = selection.getRangeAt(0).cloneRange();
      }
    };
    document.addEventListener('selectionchange', remember);
    return () => document.removeEventListener('selectionchange', remember);
  }, []);
  const place = (range: Range) => {
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    caret.current = range.cloneRange();
  };
  const activeRange = () => {
    const selection = document.getSelection();
    return selection?.rangeCount && field.current?.contains(selection.getRangeAt(0).commonAncestorContainer)
      ? selection.getRangeAt(0).cloneRange() : caret.current;
  };
  const insert = (text: string, range = activeRange(), source?: HTMLElement | null) => {
    const editor = field.current;
    if (!editor) return;
    const target = range && editor.contains(range.commonAncestorContainer) ? range : document.createRange();
    if (target !== range) { target.selectNodeContents(editor); target.collapse(false); }
    if (source?.contains(target.startContainer)) return;
    if (templateText(editor).length - (source?.textContent?.length ?? 0) - target.toString().length + text.length > MAX_WELCOME_LENGTH) return;
    source?.remove();
    editor.focus();
    target.deleteContents();
    const nodes = templateNodes(text);
    const fragment = document.createDocumentFragment();
    fragment.append(...nodes);
    target.insertNode(fragment);
    if (nodes.length) target.setStartAfter(nodes[nodes.length - 1]);
    target.collapse(true);
    place(target);
    onChange(templateText(editor));
  };
  const dropRange = (x: number, y: number) => {
    const editor = field.current;
    const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
    const position = doc.caretPositionFromPoint?.(x, y);
    const range = position ? document.createRange() : doc.caretRangeFromPoint?.(x, y);
    if (position && range) { range.setStart(position.offsetNode, position.offset); range.collapse(true); }
    if (!editor || !range || !editor.contains(range.startContainer)) return null;
    const node = range.startContainer;
    const token = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('.welcome-token');
    if (token) {
      const rect = token.getBoundingClientRect();
      if (x < rect.left + rect.width / 2) range.setStartBefore(token);
      else range.setStartAfter(token);
      range.collapse(true);
    }
    return range;
  };
  return <div className="acc-input welcome-template-field">
    <span className="field-label" id="welcome-template-label">{t('Текст приветствия')}</span>
    <div id="welcome-template" ref={field} className="input welcome-template welcome-editor" role="textbox" aria-multiline="true" aria-labelledby="welcome-template-label" contentEditable suppressContentEditableWarning
      onInput={(e) => {
        const editor = e.currentTarget;
        const text = templateText(editor);
        if (text.length > MAX_WELCOME_LENGTH) { editor.replaceChildren(...templateNodes(value)); return; }
        if (!(e.nativeEvent as InputEvent).isComposing && [...text.matchAll(VARIABLE_PATTERN)].length !== editor.querySelectorAll('.welcome-token').length) {
          const current = activeRange();
          const prefix = document.createRange();
          prefix.selectNodeContents(editor);
          if (current && editor.contains(current.endContainer)) prefix.setEnd(current.endContainer, current.endOffset);
          let offset = prefix.toString().length;
          editor.replaceChildren(...templateNodes(text));
          const next = document.createRange();
          next.selectNodeContents(editor);
          next.collapse(false);
          for (const node of editor.childNodes) {
            const length = node.textContent?.length ?? 0;
            if (offset > length) { offset -= length; continue; }
            if (node instanceof Text) next.setStart(node, offset);
            else if (offset === 0) next.setStartBefore(node);
            else next.setStartAfter(node);
            next.collapse(true);
            break;
          }
          place(next);
        }
        onChange(text);
      }}
      onPaste={(e) => { e.preventDefault(); insert(e.clipboardData.getData('text/plain')); }}
      onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); insert('\n'); } }}
      onDragStart={(e) => {
        const token = (e.target as Element).closest<HTMLElement>('.welcome-token');
        if (!token?.dataset.variable) return;
        moving.current = token;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData(VARIABLE_MIME, token.dataset.variable);
        e.dataTransfer.setData('text/plain', token.dataset.variable);
      }}
      onDragEnd={() => { moving.current = null; }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(VARIABLE_MIME) && !e.dataTransfer.types.includes('text/plain')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = moving.current ? 'move' : 'copy';
        const range = dropRange(e.clientX, e.clientY);
        if (range) place(range);
      }}
      onDrop={(e) => {
        const variable = e.dataTransfer.getData(VARIABLE_MIME);
        e.preventDefault();
        const text = WELCOME_VARIABLES.some((item) => item === variable) ? variable : e.dataTransfer.getData('text/plain');
        if (text) insert(text, dropRange(e.clientX, e.clientY), moving.current);
        moving.current = null;
      }} />
    {available.length > 0 && <div className="welcome-variables" aria-label={t('Переменные')}>
      {available.map((variable) => <button key={variable} type="button" className="welcome-variable" draggable
        onClick={() => insert(variable)} onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'copy';
          e.dataTransfer.setData(VARIABLE_MIME, variable);
          e.dataTransfer.setData('text/plain', variable);
        }}>
        {variable.slice(1, -1)}
      </button>)}
    </div>}
  </div>;
}

function NameField({ kind, value, error, hint, onChange }: { kind: Kind; value: string; error: string; hint: string; onChange: (v: string) => void }) {
  return (
    <label className="acc-input">
      <span className="field-label">{t('Название канала')}</span>
      <span className="ch-name-input">
        <Icon name={kind === 'welcome' ? 'chat-join' : kind === 'voice' ? 'voice' : 'chats'} size={18} />
        <input
          className="input"
          autoFocus
          value={value}
          maxLength={MAX_CHANNEL_NAME}
          placeholder={kind === 'welcome' ? t('Новые участники') : kind === 'voice' ? t('Новый голосовой') : t('новый-канал')}
          enterKeyHint="done"
          onChange={(e) => onChange(channelName(e.target.value, kind))}
        />
      </span>
      {error ? <span className="field-hint error">{error}</span> : <span className="field-hint">{hint}</span>}
    </label>
  );
}

const NO_CATEGORY = '';
/** The category a new channel of this kind goes to unless one is picked: the base one of its kind. */
const defaultCategory = (server: Server, kind: Kind) => server.categories.find((g) => g.base === kind)?.id ?? null;

export function CreateChannelDialog({
  server,
  kind: initialKind = 'text',
  category: initialCategory,
  onClose,
  onCreated,
}: {
  server: Server;
  kind?: Kind;
  /** Picked by where the dialog opened (a category's "+"); otherwise the base category of the kind. */
  category?: number | null;
  onClose: () => void;
  onCreated?: (c: Channel) => void;
}) {
  useSyncExternalStore(onLang, () => lang);
  const [kind, setKind] = useState<Kind>(initialKind);
  const [category, setCategory] = useState<number | null>(initialCategory !== undefined ? initialCategory : defaultCategory(server, initialKind));
  // Switching the kind moves an untouched choice to that kind's base category.
  const [categoryPicked, setCategoryPicked] = useState(initialCategory !== undefined);
  const [name, setName] = useState('');
  const clean = finalName(name);
  const useDefaultName = kind === 'welcome' && !name;
  const canCreate = useDefaultName || !!clean;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCreate || busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await api<{ server: Server; channel: Channel }>(channelsPath(server), { method: 'POST', body: { name: useDefaultName ? undefined : clean, kind, category } });
      applyServer(r.server);
      onClose();
      onCreated?.(useDefaultName ? { ...r.channel, name: t('Новые участники') } : r.channel);
    } catch (err) {
      setError(failText(err, t('Не удалось создать канал')));
      setBusy(false);
    }
  };
  const switchKind = (k: Kind) => {
    setKind(k);
    if (!categoryPicked) setCategory(defaultCategory(server, k));
    setName((v) => channelName(v, k));
    setError('');
  };
  return (
    <Dialog title={t('Создать канал')} onClose={onClose}>
      <form className="dialog-form create-channel-form" onSubmit={submit}>
        <div className="acc-input">
          <span className="field-label" id="ch-kind-label">
            {t('Тип канала')}
          </span>
          <div className="seg ch-kind" role="radiogroup" aria-labelledby="ch-kind-label">
            <SlidingSelection value={kind} />
            {(['text', 'voice', 'welcome'] as const).filter((k) => k !== 'welcome' || !server.channels.some((c) => c.welcome)).map((k) => (
              <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => switchKind(k)}>
                <Icon name={k === 'welcome' ? 'chat-join' : k === 'voice' ? 'voice' : 'chats'} size={18} />
                {k === 'welcome' ? t('Вступления') : k === 'voice' ? t('Голосовой') : t('Текстовый')}
              </button>
            ))}
          </div>
          <span className="field-hint ch-kind-hint">
            <span aria-hidden={kind !== 'text'}>{t('Сообщения, фото, видео, файлы и ссылки')}</span>
            <span aria-hidden={kind !== 'voice'}>{t('Звонки с камерой и демонстрацией экрана, у канала есть свой чат')}</span>
            <span aria-hidden={kind !== 'welcome'}>{t('Сообщения о вступлениях и выходах, приветствия от сервера')}</span>
          </span>
        </div>
        {server.categories.length > 0 && (
          <div className="acc-input">
            <span className="field-label">{t('Категория')}</span>
            <Select
              value={category == null ? NO_CATEGORY : String(category)}
              options={[{ id: NO_CATEGORY, label: t('Без категории') }, ...server.categories.map((g) => ({ id: String(g.id), label: g.name }))]}
              onChange={(id) => {
                setCategory(id === NO_CATEGORY ? null : Number(id));
                setCategoryPicked(true);
              }}
            />
          </div>
        )}
        <NameField
          kind={kind}
          value={name}
          error={error}
          hint={kind === 'voice' ? t('Можно с заглавными буквами и пробелами') : t('Строчные буквы, пробелы станут дефисами')}
          onChange={(v) => {
            setName(v);
            setError('');
          }}
        />
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            {t('Отмена')}
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !canCreate}>
            {busy ? t('Создаём…') : t('Создать')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function RenameChannelDialog({ server, channel, onClose }: { server: Server; channel: Channel; onClose: () => void }) {
  const [template, setTemplate] = useState(server.welcomeTemplate ?? '');
  const [memberCount, setMemberCount] = useState(server.memberCount ?? 0);
  useEffect(() => {
    if (!channel.welcome) return;
    let active = true;
    api<{ members: unknown[] }>(`/api/servers/${encodeURIComponent(server.id)}/members`).then((r) => {
      if (active) setMemberCount(r.members.length);
    }, () => undefined);
    return () => { active = false; };
  }, [channel.welcome, server.id]);
  const example = welcomeParts(template, 'username', server.name, memberCount + 1);
  const [name, setName] = useState(channel.name);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const clean = finalName(name);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clean || busy) return;
    if (clean === channel.name && (!channel.welcome || template === server.welcomeTemplate)) return onClose();
    setBusy(true);
    setError('');
    try {
      const r = await api<{ server: Server }>(channelsPath(server, channel), { method: 'PATCH', body: { ...(clean !== channel.name ? { name: clean } : {}), ...(channel.welcome ? { welcomeTemplate: template } : {}) } });
      applyServer(r.server);
      onClose();
    } catch (err) {
      setError(failText(err, t('Не удалось сохранить настройки канала')));
      setBusy(false);
    }
  };
  return (
    <Dialog title={t('Настройки канала')} onClose={onClose}>
      <form className="dialog-form channel-settings-form" onSubmit={submit}>
        <NameField
          kind={channel.welcome ? 'welcome' : channel.kind}
          value={name}
          error={error}
          hint={t('Адрес канала не изменится')}
          onChange={(v) => {
            setName(v);
            setError('');
          }}
        />
        {channel.welcome && <>
          <WelcomeTemplateField value={template} onChange={(value) => { setTemplate(value); setError(''); }} />
          {template.trim() && <div className="welcome-preview">
            <span className="field-label">{t('Предпросмотр сообщения')}</span>
            <div className="chat welcome-preview-chat">
              <div className="chat-scroll">
                <WelcomeMessage preview message={{ id: 0, user: '', content: '', ts: null, serverAuthor: server, welcomeData: { parts: example } }} myTag={handleOf('username')} time={new Date().toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })} />
              </div>
            </div>
          </div>}
        </>}
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            {t('Отмена')}
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !clean}>
            {busy ? t('Сохраняем…') : t('Сохранить')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function DeleteChannelDialog({ server, channel, onClose }: { server: Server; channel: Channel; onClose: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    api<{ messages: number }>(channelsPath(server, channel)).then(
      (r) => alive && setCount(r.messages),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [server, channel]);
  const remove = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await api<{ server: Server }>(channelsPath(server, channel), { method: 'DELETE' });
      applyServer(r.server);
      onClose();
    } catch (err) {
      setError(failText(err, t('Не удалось удалить канал')));
      setBusy(false);
    }
  };
  return (
    <Dialog title={t('Удалить канал «{0}»?', { 0: channel.name })} onClose={onClose}>
      <div className="dialog-form">
        <p className="ch-del-count">
          {count == null ? ' ' : count ? t('В канале {0}', { 0: plural(count, 'сообщение', 'сообщения', 'сообщений') }) : t('В канале нет сообщений')}
        </p>
        <p className="hint" style={{ margin: 0 }}>
          {channel.welcome ? t('История вступлений сохранится.') : channel.kind === 'voice'
            ? t('Канал и его чат удалятся у всех участников, звонок в нём завершится. Отменить это нельзя.')
            : t('Канал и все его сообщения удалятся у всех участников. Отменить это нельзя.')}
        </p>
        {error && <p className="field-hint error">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            {t('Отмена')}
          </button>
          <HoldButton onDone={remove} disabled={busy}>
            <Icon name="trash" size={20} />
            {t('Удалить канал')}
          </HoldButton>
        </div>
      </div>
    </Dialog>
  );
}
import { SlidingSelection } from '../../shared/ui/SlidingSelection';
