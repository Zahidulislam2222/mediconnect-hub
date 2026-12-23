import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { useToast } from '@/hooks/use-toast';
import { isSessionEnding, onSessionEnding, takeUnconfirmedSignOut } from '@/lib/end-session';
import { sessionAccess, unconfirmedSignOutNotice } from '@/lib/session-identity';

/** Takes every page off the screen while the session ends (see endSession). */
export function SigningOutGate({ children }: { children: ReactNode }) {
  const ending = useSyncExternalStore(onSessionEnding, isSessionEnding);
  const { toast } = useToast();
  useEffect(() => {
    const final = takeUnconfirmedSignOut();
    if (final !== undefined) toast(final ? { ...final, keepAfterSignOut: true, duration: Infinity } : unconfirmedSignOutNotice);
  }, [toast]);
  return ending ? <main className="p-8"><p role="status" className="text-muted-foreground">{sessionAccess.signingOut}</p></main> : <>{children}</>;
}
