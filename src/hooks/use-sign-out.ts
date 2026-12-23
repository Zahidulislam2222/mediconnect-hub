import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useToast } from '@/hooks/use-toast';
import { endSession } from '@/lib/end-session';
import { sessionAccess } from '@/lib/session-identity';

/**
 * Ends the session for every "log out" control and says so when the sign-in service did not confirm it.
 * `state` tells the sign-in page why the session ended.
 */
export function useSignOut(destination = '/auth', state?: object) {
  const navigate = useNavigate();
  const { toast } = useToast();
  return useCallback(async (): Promise<void> => {
    const confirmed = await endSession(() => navigate(destination, { replace: true, ...(state && { state }) }));
    // The sign-in page clears once more when it opens, and the advice is too long for a passing notice.
    if (!confirmed) toast({ title: sessionAccess.signOutUnconfirmed, variant: 'destructive', keepAfterSignOut: true, duration: Infinity });
  }, [navigate, destination, state, toast]);
}
