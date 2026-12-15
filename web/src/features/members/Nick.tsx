import { createContext, useContext, type ReactNode } from 'react';
import { useUser } from '../../shared/api';
import { nameColor } from '../../shared/model';

const NO_SERVER_NICKNAMES: ReadonlyMap<string, string> = new Map();
export const ServerNicknamesContext = createContext(NO_SERVER_NICKNAMES);

export function ProfileNames({ children }: { children: ReactNode }) {
  return <ServerNicknamesContext.Provider value={NO_SERVER_NICKNAMES}>{children}</ServerNicknamesContext.Provider>;
}

export function useDisplayName(name: string, useServerNickname = true) {
  const profile = useUser(name);
  const nicknames = useContext(ServerNicknamesContext);
  return (useServerNickname && nicknames.get(name)) || profile?.displayName || name;
}

export function Nick({ name, children }: { name: string; children?: ReactNode }) {
  const display = useDisplayName(name);
  return (
    <b style={{ color: nameColor(name) }}>
      {display}
      {children}
    </b>
  );
}

export function DisplayName({ name, global }: { name: string; global?: boolean }) {
  return <>{useDisplayName(name, !global)}</>;
}
