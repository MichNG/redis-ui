import { Module } from '@nestjs/common';
import { OidcController } from 'src/modules/auth/oidc/oidc.controller';
import { OidcService } from 'src/modules/auth/oidc/oidc.service';
import { OidcSessionStore } from 'src/modules/auth/oidc/session.store';
import {
  OidcResolvedConfig,
  isOidcMode,
  resolveOidcConfig,
} from 'src/modules/auth/oidc/oidc.config';

/**
 * Provides the OIDC stack.
 *
 * The session store is created through a factory that resolves and validates
 * the OIDC configuration, so a misconfigured deployment fails at bootstrap
 * rather than on the first login attempt.
 */
@Module({
  controllers: [OidcController],
  providers: [
    {
      provide: 'OIDC_RESOLVED_CONFIG',
      useFactory: (): OidcResolvedConfig | undefined =>
        isOidcMode() ? resolveOidcConfig() : undefined,
    },
    {
      provide: OidcSessionStore,
      useFactory: (config: OidcResolvedConfig | undefined) => {
        if (!config) {
          // A dormant, empty store keeps the DI graph valid in single-user mode
          // (where no session is ever created).
          return new OidcSessionStore({
            sessionSecret: 'unused-in-single-user-mode',
            sessionTtlSec: 0,
          } as OidcResolvedConfig);
        }
        return new OidcSessionStore(config);
      },
      inject: ['OIDC_RESOLVED_CONFIG'],
    },
    {
      provide: OidcService,
      useFactory: (store: OidcSessionStore) => new OidcService(store),
      inject: [OidcSessionStore],
    },
  ],
  exports: [OidcService, OidcSessionStore],
})
export class OidcModule {}
