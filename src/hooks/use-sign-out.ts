import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useToast } from '@/hooks/use-toast';
import { endSession, freshPageAfterDoubt, type FinalNotice } from '@/lib/end-session';
import { unconfirmedSignOutNotice } from '@/lib/session-identity';

/**
 * Ends the session for every "log out" control and says so when the sign-in service did not confirm it.
 * `state` tells the sign-in page why the session ended. `final` is what the person was told before, when the account
 * no longer exists: no session of it is left to doubt, so only that notice is shown.
 */
export function useSignOut(destination = '/auth', state?: object, final?: FinalNotice) {
  const navigate = useNavigate();
  const { toast } = useToast();
  return useCallback(async (): Promise<void> => {
    const answer = await endSession(() => navigate(destination, { replace: true, ...(state && { state }) }));
    if (answer === 'none') freshPageAfterDoubt(final); // SigningOutGate shows the notice then.
    if (answer === 'refused' && !final) toast(unconfirmedSignOutNotice);
  }, [navigate, destination, state, final, toast]);
}
