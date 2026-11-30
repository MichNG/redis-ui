import { Injectable, Logger } from '@nestjs/common';
import {
  randomUrlSafe,
  signValue,
  verifySignedValue,
} from 'src/modules/auth/oidc/jwt.util';
import { OidcResolvedConfig } from 'src/modules/auth/oidc/oidc.config';

export interface OidcSession {
  sessionId: string;
  userId: string;
  accountId: string;
  username: string;
  groups: string[];
  claims: Record<string, unknown>;
  createdAt: number;
  expiresAt: number;
  accessToken?: string;
  refreshToken?: string;
  idToken?: string;
}

export const OIDC_ACCOUNT_ID = 'oidc';

/**
 * Server-side session store.
 *
 * The browser only ever holds an opaque, HMAC-signed identifier -- no tokens,
 * no claims. Keeping the payload server-side is what makes the XSS blast
 * radius a session, not a token, and it means `groups` can be trusted on every
 * request without re-validating a JWT.
 *
 * Deliberately in-memory: a SQLite-backed store would require a schema
 * migration, which is out of scope for this iteration. The consequence
 * (sessions do not survive a restart) is documented rather than hidden.
 */
@Injectable()
export class OidcSessionStore {
  private readonly logger = new Logger('OidcSessionStore');

  private readonly sessions = new Map<string, OidcSession>();

  private readonly config: OidcResolvedConfig;

  constructor(config: OidcResolvedConfig) {
    this.config = config;
  }

  public create(input: {
    userId: string;
    username: string;
    groups: string[];
    claims: Record<string, unknown>;
    accessToken?: string;
    refreshToken?: string;
    idToken?: string;
  }): OidcSession {
    const now = Date.now();
    const session: OidcSession = {
      sessionId: randomUrlSafe(24),
      accountId: OIDC_ACCOUNT_ID,
      createdAt: now,
      expiresAt: now + this.config.sessionTtlSec * 1000,
      ...input,
    };

    this.sessions.set(session.sessionId, session);
    this.gc();
    return session;
  }

  public get(sessionId: string): OidcSession | undefined {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return undefined;
    }
    if (session.expiresAt <= Date.now()) {
      this.sessions.delete(sessionId);
      return undefined;
    }
    return session;
  }

  /** Sliding expiry: an active user is not logged out mid-session. */
  public touch(session: OidcSession): OidcSession {
    session.expiresAt = Date.now() + this.config.sessionTtlSec * 1000;
    return session;
  }

  public destroy(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  public size(): number {
    return this.sessions.size;
  }

  private gc(): void {
    const now = Date.now();
    let removed = 0;
    this.sessions.forEach((session, sessionId) => {
      if (session.expiresAt <= now) {
        this.sessions.delete(sessionId);
        removed += 1;
      }
    });
    if (removed) {
      this.logger.debug(`Evicted ${removed} expired session(s)`);
    }
  }

  // ------------------------------------------------------------------- cookie

  public issueCookieValue(sessionId: string): string {
    return `${sessionId}.${signValue(sessionId, this.config.sessionSecret)}`;
  }

  public readCookieValue(cookieValue: string | undefined): string | undefined {
    if (!cookieValue) {
      return undefined;
    }
    const separator = cookieValue.lastIndexOf('.');
    if (separator <= 0) {
      return undefined;
    }
    const sessionId = cookieValue.slice(0, separator);
    const signature = cookieValue.slice(separator + 1);

    if (!verifySignedValue(sessionId, signature, this.config.sessionSecret)) {
      this.logger.warn('Rejected a session cookie with an invalid signature');
      return undefined;
    }
    return sessionId;
  }
}
