import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { signOut } from 'aws-amplify/auth';
import { clearAllSensitive } from '@/lib/secure-storage';
import { forgetSignedInClient } from '@/lib/signed-in-client';

/**
 * Ends the session for every "log out" control. The identity-provider session ends first: clearing the page data
 * first sends the user to the sign-in page while the tokens still exist, and that page would sign them back in.
 */
export function useSignOut(destination = '/auth') {
  const navigate = useNavigate();
  return useCallback(async () => {
    try { await signOut(); } catch { /* Amplify drops the stored tokens even when the service cannot be reached. */ }
    clearAllSensitive();
    forgetSignedInClient();
    navigate(destination, { replace: true });
  }, [navigate, destination]);
}
