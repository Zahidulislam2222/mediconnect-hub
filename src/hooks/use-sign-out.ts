import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useToast } from '@/hooks/use-toast';
import { endSession, freshPageAfterDoubt } from '@/lib/end-session';
import { sessionAccess } from '@/lib/session-identity';

/**
 * Ends the session for every "log out" control and says so when the sign-in service did not confirm it.
 * `state` tells the sign-in page why the session ended.
 */
export function useSignOut(destination = '/auth', state?: object) {
  const navigate = useNavigate();
  const { toast } = useToast();
  return useCallback(async (): Promise<void> => {
    const answer = await endSession(() => navigate(destination, { replace: true, ...(state && { state }) }));
    if (answer === 'none') freshPageAfterDoubt(); // SigningOutGate shows the notice then.
    // The sign-in page clears once more when it opens, and the advice is too long for a passing notice.
    if (answer === 'refused') toast({ title: sessionAccess.signOutUnconfirmed, variant: 'destructive', keepAfterSignOut: true, duration: Infinity });
  }, [navigate, destination, state, toast]);
}
