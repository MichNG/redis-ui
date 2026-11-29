import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ApiEndpoint } from 'src/decorators/api-endpoint.decorator';
import { Public } from 'src/common/decorators/public.decorator';

@ApiTags('Info')
@Controller('health')
export class HealthController {
  @Public()
  @Get('')
  @ApiEndpoint({
    description: 'Get server info',
    statusCode: 200,
  })
  async health(): Promise<object> {
    return { status: 'up' };
  }
}
