import { Amplify, type ResourcesConfig } from 'aws-amplify';
import { cognitoUserPoolsTokenProvider } from 'aws-amplify/auth/cognito';

/**
 * The only place that configures Amplify. Amplify gives its token store the app client of the FIRST configure() call
 * only; a later call changes the sign-in client but not where tokens are stored, so an admin's tokens were saved under
 * the patient client: no session after a reload, no token refresh, and tokens left in the browser after a sign-out.
 */
export function configureSignIn(config: ResourcesConfig): void {
  Amplify.configure(config);
  const { Auth } = Amplify.getConfig();
  if (Auth) cognitoUserPoolsTokenProvider.setAuthConfig(Auth);
}
