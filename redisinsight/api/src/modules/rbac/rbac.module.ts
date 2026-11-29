import { Global, Module } from '@nestjs/common';
import { RbacService } from 'src/modules/rbac/rbac.service';

@Global()
@Module({
  providers: [RbacService],
  exports: [RbacService],
})
export class RbacModule {}
