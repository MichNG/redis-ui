import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { IS_PUBLIC_KEY } from 'src/common/decorators/public.decorator';
import config, { Config } from 'src/utils/config';

/**
 * Global authentication gate.
 *
 * Deliberately thin: the *identity* is resolved by the middleware (which owns
 * the `res.locals.session` contract every controller depends on); this guard
 * only decides whether an unauthenticated request may proceed.
 *
 * In `single-user` mode it is a no-op, so desktop builds and existing
 * deployments are bit-for-bit unaffected.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    // WebSocket / RPC contexts do not carry an express response; they are
    // gated by the WS adapter instead.
    if (context.getType() !== 'http') {
      return true;
    }

    const authConfig = config.get('auth') as Config['auth'];
    if (authConfig?.mode !== 'oidc') {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();
    const user = request.res?.locals?.user;
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }

    return true;
  }
}
