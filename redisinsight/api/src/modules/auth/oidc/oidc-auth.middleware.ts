import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { plainToInstance } from 'class-transformer';
import {
  ISessionMetadata,
  SessionMetadata,
} from 'src/common/models/session';
import { OidcService } from 'src/modules/auth/oidc/oidc.service';
import { OidcSessionStore } from 'src/modules/auth/oidc/session.store';
import { parseCookies } from 'src/modules/auth/oidc/jwt.util';

/** Placeholders that satisfy `SessionMetadata.validate()` for anonymous calls. */
const ANONYMOUS_USER_ID = 'anonymous';
const ANONYMOUS_ACCOUNT_ID = 'anonymous';
const ANONYMOUS_SESSION_ID = 'anonymous';

/**
 * OIDC identity middleware -- the `single-user` middleware's counterpart.
 *
 * It exists to satisfy one hard constraint: the rest of the codebase reads the
 * caller's identity from `res.locals.session.data` via `@RequestSessionMetadata()`
 * and `@ClientMetadataParam()`, and `SessionMetadata.validate()` rejects an empty
 * `userId`/`accountId`/`sessionId` with a 400. Populating that contract from a
 * real session is therefore the *only* safe way to introduce authentication --
 * touching it breaks every controller in the application.
 */
@Injectable()
export class OidcAuthMiddleware implements NestMiddleware {
  private readonly logger = new Logger('OidcAuthMiddleware');

  constructor(
    private readonly oidcService: OidcService,
    private readonly sessionStore: OidcSessionStore,
  ) {}

  use(req: Request, res: Response, next: NextFunction): void {
    const cookies = parseCookies(req.headers.cookie);
    const sessionId = this.sessionStore.readCookieValue(
      cookies[this.oidcService.settings.cookieName],
    );

    const session = sessionId ? this.sessionStore.get(sessionId) : undefined;

    if (session) {
      this.sessionStore.touch(session);
      res.locals.sessionData = session;
      // Only a real session produces a principal; this is what the AuthGuard
      // and PermissionGuard actually key off.
      res.locals.user = this.oidcService.toPrincipal(session);
    }

    // The request-context contract is populated unconditionally.
    //
    // `@RequestSessionMetadata()` throws if userId/accountId/sessionId are
    // empty, so leaving it unset would turn unauthenticated calls into 400s
    // instead of the correct 401. Authorization never depends on this object.
    res.locals.session = {
      data: <ISessionMetadata>Object.freeze(
        plainToInstance(SessionMetadata, {
          userId: session?.userId ?? ANONYMOUS_USER_ID,
          accountId: session?.accountId ?? ANONYMOUS_ACCOUNT_ID,
          sessionId: session?.sessionId ?? ANONYMOUS_SESSION_ID,
        }),
      ),
    };

    next();
  }
}
