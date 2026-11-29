import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'ri:is-public';

/**
 * Marks a route as reachable without a session.
 *
 * Needed for the login/callback handshake and for the unauthenticated
 * health/info probes; everything else is denied by default once
 * `RI_AUTH_MODE=oidc`.
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
