import { useSyncExternalStore, type ReactNode } from 'react';
import { isSessionEnding, onSessionEnding } from '@/lib/end-session';
import { sessionAccess } from '@/lib/session-identity';

/** Takes every page off the screen while the session ends (see endSession). */
export function SigningOutGate({ children }: { children: ReactNode }) {
  const ending = useSyncExternalStore(onSessionEnding, isSessionEnding);
  return ending ? <main className="p-8"><p role="status" className="text-muted-foreground">{sessionAccess.signingOut}</p></main> : <>{children}</>;
}
