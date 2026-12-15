import { Icon } from '../../shared/icons';
import { Avatar } from '../../shared/ui/Avatar';
import { DisplayName } from '../members/Nick';
import { userMenuProps } from '../members/userMenu';
import { openProfile } from '../profile/profile';
import { PeerFlags } from './VoiceStage';
import { animClass, type Anim } from './peerAnim';
import type { VoicePeer } from './useVoice';

/** onOpen: where the layout shows a small card next to the row (desktop); without it the profile opens. */
export function VoiceUserRow({ p, anim, onOpen }: { p: VoicePeer; anim?: Anim; onOpen?: (name: string, row: HTMLElement) => void }) {
  return (
    // Tap opens the profile (phones have no right click, so the participant was not clickable).
    <div className={'voice-user' + animClass(anim)} role="button" tabIndex={0} {...userMenuProps(p.identity)} onClick={(e) => {
        e.stopPropagation();
        if (onOpen) onOpen(p.identity, e.currentTarget);
        else openProfile(p.identity);
      }}
    >
      <Avatar name={p.identity} size={28} speaking={p.speaking} />
      <span className={'name' + (p.speaking ? ' speaking' : '')}>
        {p.mobile && <Icon name="smartphone" size={14} className="dev-phone" />}
        <span><DisplayName name={p.identity} /></span>
      </span>
      <span className="flags">
        <PeerFlags p={p} order="row" />
      </span>
    </div>
  );
}
