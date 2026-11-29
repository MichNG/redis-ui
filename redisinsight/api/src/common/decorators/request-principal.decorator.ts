import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { Request } from 'express';
import { Principal } from 'src/modules/rbac/models/rbac.models';

/**
 * Injects the authenticated principal (or `undefined`).
 *
 * Mirrors the existing `@RequestSessionMetadata()` convention, but yields the
 * *authorization* identity rather than the request-context one. Handlers that
 * need to filter by visibility (list endpoints) take this and narrow their
 * result set, exactly as kafka-ui's `filterViewableTopics` does.
 */
export const RequestPrincipal = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Principal | undefined => {
    const request = context.switchToHttp().getRequest<Request>();
    return request.res?.locals?.user as Principal | undefined;
  },
);
