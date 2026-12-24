import { clearAllSensitive, getUser, markAuthenticated, setUser } from '@/lib/secure-storage';

/**
 * The only place that stores who is signed in. Another person may have used this page load before, also when they signed
 * out and this one signed in in another tab: then their conversation, notices and unconfirmed payments go first.
 */
export function forgetOtherPerson(id: string, { always = false } = {}): boolean {
  const known = getUser<{ id?: string }>();
  if (!always && (!known?.id || known.id === id)) return false;
  clearAllSensitive();
  return true;
}

/** This person is now signed in. */
export function signInAs(person: { id: string; role: string } & Record<string, unknown>): void {
  forgetOtherPerson(person.id);
  setUser(person);
  markAuthenticated();
}

/**
 * Adds what a page read about the signed-in person. When the session meanwhile belongs to somebody else, nothing is mixed:
 * the data goes, the page guard leads to the sign-in page, and that page takes over the new person. False in that case.
 */
export function storeOwnProfile(id: string, profile: object): boolean {
  if (forgetOtherPerson(id)) return false;
  const known = getUser<unknown>();
  setUser({ ...(known && typeof known === 'object' && !Array.isArray(known) ? known : {}), ...profile, id });
  return true;
}

/** What a profile says about the checks a person has passed; the pages explain with it why a service refuses them. */
export function checksOf(profile: unknown): Record<string, unknown> {
  const known = profile && typeof profile === 'object' ? profile as Record<string, unknown> : {};
  return Object.fromEntries(['isIdentityVerified', 'identityStatus', 'verificationStatus'].filter(name => known[name] !== undefined).map(name => [name, known[name]]));
}
