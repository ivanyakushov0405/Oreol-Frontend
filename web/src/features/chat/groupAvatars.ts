export type GroupAvatar = { element: HTMLElement; groupTop: number; top: number; height: number };

export function measureGroupAvatars(list: HTMLElement): GroupAvatar[] {
  const avatars: GroupAvatar[] = [];
  let groupTop = 0;
  for (const row of list.querySelectorAll<HTMLElement>(':scope > .msg[data-mid]')) {
    if (!row.classList.contains('g-cont')) groupTop = row.offsetTop;
    const element = row.querySelector<HTMLElement>(':scope > [data-group-avatar] > .avatar');
    if (element) avatars.push({ element, groupTop, top: row.offsetTop + element.offsetTop, height: element.offsetHeight });
  }
  return avatars;
}

export function placeGroupAvatars(avatars: GroupAvatar[], bottom: number) {
  for (const { element, groupTop, top, height } of avatars) {
    const overhang = Math.max(0, top + height - bottom);
    const lift = Math.min(overhang, Math.max(0, top - groupTop));
    const translate = lift ? `0 ${-lift}px` : '';
    if (element.style.translate !== translate) element.style.translate = translate;
  }
}
