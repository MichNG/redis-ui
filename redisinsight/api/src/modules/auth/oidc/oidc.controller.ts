import {
  Controller,
  Get,
  HttpCode,
  Logger,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { Public } from 'src/common/decorators/public.decorator';
import { RequirePermissions } from 'src/common/decorators/require-permission.decorator';
import { OidcService } from 'src/modules/auth/oidc/oidc.service';
import { OidcSessionStore } from 'src/modules/auth/oidc/session.store';
import { parseCookies, serializeCookie } from 'src/modules/auth/oidc/jwt.util';
import { isOidcMode } from 'src/modules/auth/oidc/oidc.config';
import { RbacService } from 'src/modules/rbac/rbac.service';
import { Principal } from 'src/modules/rbac/models/rbac.models';

const LOGIN_PATH = '/api/auth/login';

@Controller('auth')
export class OidcController {
  private readonly logger = new Logger('OidcController');

  constructor(
    private readonly oidcService: OidcService,
    private readonly sessionStore: OidcSessionStore,
    private readonly rbacService: RbacService,
  ) {}

  /**
   * Unauthenticated capability probe.
   *
   * The UI must know whether to render a login screen *before* it has a
   * session, so this route is intentionally public and intentionally silent
   * about anything sensitive.
   */
  @Public()
  @Get('config')
  getConfig() {
    const enabled = isOidcMode();
    return {
      authMode: enabled ? 'oidc' : 'single-user',
      authEnabled: enabled,
      rbacEnabled: this.rbacService.isEnabled,
      loginUrl: enabled ? LOGIN_PATH : null,
    };
  }

  @Public()
  @Get('login')
  login(
    @Req() req: Request,
    @Res() res: Response,
    @Query('returnTo') returnTo?: string,
  ) {
    if (!isOidcMode()) {
      return res.redirect('/');
    }

    const { url, txnCookie } = this.oidcService.buildAuthorizationRequest(
      returnTo || '/',
    );

    res.setHeader(
      'Set-Cookie',
      serializeCookie(this.oidcService.settings.txnCookieName, txnCookie, {
        maxAge: 600,
        httpOnly: true,
        secure: this.oidcService.isSecureTransport,
        sameSite: 'Lax',
      }),
    );

    return res.redirect(url);
  }

  @Public()
  @Get('callback')
  async callback(
    @Req() req: Request,
    @Res() res: Response,
    @Query('code') code?: string,
    @Query('state') state?: string,
    @Query('error') error?: string,
    @Query('error_description') errorDescription?: string,
  ) {
    const cookies = parseCookies(req.headers.cookie);
    const transaction = this.oidcService.readTransaction(
      cookies[this.oidcService.settings.txnCookieName],
    );

    // The transaction cookie is single-use regardless of the outcome.
    res.setHeader(
      'Set-Cookie',
      serializeCookie(this.oidcService.settings.txnCookieName, '', {
        maxAge: 0,
      }),
    );

    if (error) {
      this.logger.warn(
        `IdP returned an error: ${error} (${errorDescription ?? ''})`,
      );
      return res.redirect(`/?authError=${encodeURIComponent(error)}`);
    }

    if (!transaction) {
      return res.redirect('/?authError=invalid_or_expired_transaction');
    }

    if (!code) {
      return res.redirect('/?authError=missing_code');
    }

    // CSRF check on the callback: the state must match the one we issued.
    if (state !== transaction.state) {
      this.logger.warn('OIDC callback state mismatch; possible CSRF');
      return res.redirect('/?authError=state_mismatch');
    }

    try {
      const session = await this.oidcService.completeAuthorization(
        code,
        transaction,
      );

      res.setHeader('Set-Cookie', [
        serializeCookie(
          this.oidcService.settings.cookieName,
          this.sessionStore.issueCookieValue(session.sessionId),
          {
            maxAge: this.oidcService.settings.sessionTtlSec,
            httpOnly: true,
            secure: this.oidcService.isSecureTransport,
            sameSite: 'Lax',
          },
        ),
      ]);

      this.logger.log(
        `auth.login.ok user=${session.username} groups=[${session.groups.join(',')}]`,
      );

      return res.redirect(transaction.returnTo || '/');
    } catch (authError) {
      // Never leak token material; the message is an OIDC/validation error only.
      this.logger.error(
        `auth.login.fail reason=${(authError as Error).message}`,
      );
      return res.redirect(
        `/?authError=${encodeURIComponent((authError as Error).message)}`,
      );
    }
  }

  /**
   * The identity + effective-permission endpoint.
   *
   * Deliberately PUBLIC and returning `user: null` when there is no session:
   * the UI must be able to ask "who am I?" before it has an identity, and that
   * question must not be answered with a 401 that the client would have to
   * special-case.
   */
  @Public()
  @Get('me')
  me(@Req() req: Request) {
    const session = req.res?.locals?.sessionData;
    const principal = req.res?.locals?.user as Principal | undefined;

    if (!principal || !session) {
      return {
        authEnabled: isOidcMode(),
        rbacEnabled: this.rbacService.isEnabled,
        user: null,
        permissions: [],
      };
    }

    return {
      authEnabled: isOidcMode(),
      rbacEnabled: this.rbacService.isEnabled,
      user: {
        username: principal.username,
        userId: session.userId,
        groups: principal.groups,
        roles: this.rbacService.rolesFor(principal),
      },
      permissions: this.rbacService.effectivePermissions(principal),
    };
  }

  /**
   * Sign-out as a top-level navigation.
   *
   * Deliberately a GET that performs the whole logout server-side and redirects
   * to the IdP end-session endpoint. The browser only has to follow a link, so a
   * failed XHR can never leave the user on a page that still looks signed in
   * with a live session cookie -- which is exactly what went wrong when the
   * frontend had to call `POST /api/auth/logout` and then compute the IdP URL
   * itself.
   */
  @Public()
  @Get('logout')
  logoutAndRedirect(@Req() req: Request, @Res() res: Response) {
    const cookies = parseCookies(req.headers.cookie);
    const sessionId = this.sessionStore.readCookieValue(
      cookies[this.oidcService.settings.cookieName],
    );

    let session;
    if (sessionId) {
      session = this.sessionStore.get(sessionId);
      this.sessionStore.destroy(sessionId);
    }

    res.setHeader(
      'Set-Cookie',
      serializeCookie(this.oidcService.settings.cookieName, '', { maxAge: 0 }),
    );

    const logoutUrl = this.oidcService.buildLogoutUrl(session);
    this.logger.log(`auth.logout user=${session?.username ?? '<anonymous>'}`);

    return res.redirect(logoutUrl ?? '/');
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const cookies = parseCookies(req.headers.cookie);
    const sessionId = this.sessionStore.readCookieValue(
      cookies[this.oidcService.settings.cookieName],
    );

    let session;
    if (sessionId) {
      session = this.sessionStore.get(sessionId);
      this.sessionStore.destroy(sessionId);
    }

    res.setHeader(
      'Set-Cookie',
      serializeCookie(this.oidcService.settings.cookieName, '', { maxAge: 0 }),
    );

    this.logger.log(`auth.logout user=${session?.username ?? '<anonymous>'}`);

    return {
      ok: true,
      logoutUrl: this.oidcService.buildLogoutUrl(session),
    };
  }

  /** Recent authorization denials -- the practical way to debug "why can't Bob see X". */
  @RequirePermissions({ resource: 'audit', actions: ['view'] })
  @Get('audit')
  audit() {
    return { events: this.rbacService.getDenyEvents() };
  }
}
