import { createContext, useContext, type ReactNode } from 'react';
import { useUser } from '../../shared/api';
import { nameColor } from '../../shared/model';

const EMPTY_NAMES: ReadonlyMap<string, string> = new Map();
const PROFILE_NAMES = { nicknames: EMPTY_NAMES, colors: EMPTY_NAMES };
export const ServerNamesContext = createContext(PROFILE_NAMES);

export function ProfileNames({ children }: { children: ReactNode }) {
  return <ServerNamesContext.Provider value={PROFILE_NAMES}>{children}</ServerNamesContext.Provider>;
}

export function useDisplayName(name: string, useServerNickname = true) {
  const profile = useUser(name);
  const { nicknames } = useContext(ServerNamesContext);
  return (useServerNickname && nicknames.get(name)) || profile?.displayName || name;
}

export function useServerNameColor(name: string) {
  return useContext(ServerNamesContext).colors.get(name);
}

export function Nick({ name, children }: { name: string; children?: ReactNode }) {
  const display = useDisplayName(name);
  const color = useServerNameColor(name);
  return (
    <b style={{ color: color ?? nameColor(name) }}>
      {display}
      {children}
    </b>
  );
}

export function DisplayName({ name, global }: { name: string; global?: boolean }) {
  const display = useDisplayName(name, !global);
  const color = useServerNameColor(name);
  return global || !color ? <>{display}</> : <span style={{ color }}>{display}</span>;
}
