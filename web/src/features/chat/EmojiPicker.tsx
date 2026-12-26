import { useId, useRef, useState } from 'react';
import { lang, t } from '../../shared/i18n';
import { EMOJI_DATA } from './emojiData';

const CATEGORIES = [
  ['Smileys & Emotion', '😀', 'Смайлики и эмоции'],
  ['People & Body', '👋', 'Люди и жесты'],
  ['Animals & Nature', '🐻', 'Животные и природа'],
  ['Food & Drink', '🍎', 'Еда и напитки'],
  ['Travel & Places', '🚗', 'Путешествия и места'],
  ['Activities', '⚽', 'Занятия и спорт'],
  ['Objects', '💡', 'Предметы'],
  ['Symbols', '💟', 'Символы'],
  ['Letters', '🔠', 'Буквы'],
  ['Flags', '🏳️', 'Флаги'],
] as const;

export function EmojiPicker({ onPick, selected, preserveFocus = false }: {
  onPick: (emoji: string) => void;
  selected?: readonly string[];
  preserveFocus?: boolean;
}) {
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>(CATEGORIES[0]);
  const grid = useRef<HTMLDivElement>(null);
  const swipe = useRef<{ id: number; x: number; y: number; horizontal: boolean } | null>(null);
  const ignoreSwipeClick = useRef(false);
  const headingId = useId();
  const chooseCategory = (item: (typeof CATEGORIES)[number]) => {
    setCategory(item);
    if (grid.current) grid.current.scrollTop = 0;
  };

  return (
    <div className="emoji-picker" onPointerDown={(e) => {
      if (preserveFocus && (e.target as Element).closest('button')) e.preventDefault();
    }}>
      <div className="emoji-categories" role="group" aria-label={t('Категории эмодзи')}>
        {CATEGORIES.map((item) => {
          const [id, emoji, name] = item;
          return (
            <button key={id} type="button" aria-pressed={item === category} aria-label={t(name)} title={t(name)}
              onClick={() => chooseCategory(item)}>
              {emoji}
            </button>
          );
        })}
      </div>
      <div className="emoji-category-name" id={headingId}>{t(category[2])}</div>
      <div className="emoji-grid" role="group" aria-labelledby={headingId} ref={grid}
        onPointerDown={(e) => {
          if (!e.isPrimary) return;
          ignoreSwipeClick.current = false;
          if (e.pointerType === 'touch') {
            swipe.current = { id: e.pointerId, x: e.clientX, y: e.clientY, horizontal: false };
          }
        }}
        onPointerMove={(e) => {
          const gesture = swipe.current;
          if (!gesture || gesture.id !== e.pointerId || gesture.horizontal) return;
          const dx = Math.abs(e.clientX - gesture.x);
          const dy = Math.abs(e.clientY - gesture.y);
          if (dy >= 10 && dy >= dx) {
            swipe.current = null;
          } else if (dx >= 10 && dx > dy * 1.3) {
            gesture.horizontal = true;
            ignoreSwipeClick.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
          }
        }}
        onPointerUp={(e) => {
          const gesture = swipe.current;
          if (!gesture || gesture.id !== e.pointerId) return;
          swipe.current = null;
          const dx = e.clientX - gesture.x;
          if (!gesture.horizontal || Math.abs(dx) < 44) return;
          const next = CATEGORIES[CATEGORIES.indexOf(category) + (dx < 0 ? 1 : -1)];
          if (next) chooseCategory(next);
        }}
        onPointerCancel={(e) => {
          if (swipe.current?.id === e.pointerId) swipe.current = null;
        }}
        onClickCapture={(e) => {
          if (!ignoreSwipeClick.current || e.detail === 0) return;
          ignoreSwipeClick.current = false;
          e.preventDefault();
          e.stopPropagation();
        }}>
        {EMOJI_DATA[category[0]].map(([emoji, en, ru]) => {
          const name = lang === 'ru' ? ru : en;
          return (
            <button key={emoji} type="button" aria-label={name} title={name} aria-pressed={selected?.includes(emoji)}
              onClick={() => onPick(emoji)}>
              {emoji}
            </button>
          );
        })}
      </div>
    </div>
  );
}
