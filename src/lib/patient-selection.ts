import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

/**
 * The patient a clinician's page was opened for. The id travels in the navigation state, never in the address, where the
 * browser history, a screenshot or a shared screen would show it. An address with the id (an old link) still works once.
 */
export function useRequestedPatient(): string | null {
  const navigate = useNavigate();
  const { pathname, search, state } = useLocation();
  const inAddress = new URLSearchParams(search).get('patientId');
  const patientId = inAddress ?? (state as { patientId?: string } | null)?.patientId ?? null;
  useEffect(() => {
    if (inAddress) navigate(pathname, { replace: true, state: { patientId: inAddress } });
  }, [inAddress, navigate, pathname]);
  return patientId;
}
