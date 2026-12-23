import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { useToast } from '@/hooks/use-toast';
import { isSessionEnding, onSessionEnding, takeUnconfirmedSignOut } from '@/lib/end-session';
import { sessionAccess } from '@/lib/session-identity';

/** Takes every page off the screen while the session ends (see endSession). */
export function SigningOutGate({ children }: { children: ReactNode }) {
  const ending = useSyncExternalStore(onSessionEnding, isSessionEnding);
  const { toast } = useToast();
  useEffect(() => {
    // The sign-in page clears once more when it opens, and the advice is too long for a passing notice.
    if (takeUnconfirmedSignOut()) toast({ title: sessionAccess.signOutUnconfirmed, variant: 'destructive', keepAfterSignOut: true, duration: Infinity });
  }, [toast]);
  return ending ? <main className="p-8"><p role="status" className="text-muted-foreground">{sessionAccess.signingOut}</p></main> : <>{children}</>;
}
