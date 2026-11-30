import {
  Body,
  Controller,
  Delete,
  Post,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ApiRedisInstanceOperation } from 'src/decorators/api-redis-instance-operation.decorator';
import {
  AckPendingEntriesDto,
  AckPendingEntriesResponse,
  ClaimPendingEntriesResponse,
  ClaimPendingEntryDto,
  ConsumerDto,
  DeleteConsumersDto,
  GetConsumersDto,
  GetPendingEntriesDto,
  PendingEntryDto,
} from 'src/modules/browser/stream/dto';
import { ConsumerService } from 'src/modules/browser/stream/services/consumer.service';
import { BrowserClientMetadata } from 'src/modules/browser/decorators/browser-client-metadata.decorator';
import { ApiQueryRedisStringEncoding } from 'src/common/decorators';
import { ClientMetadata } from 'src/common/models';
import { BrowserSerializeInterceptor } from 'src/common/interceptors';
import { BrowserBaseController } from 'src/modules/browser/browser.base.controller';
import { RequirePermissions } from 'src/common/decorators/require-permission.decorator';

@ApiTags('Browser: Streams')
@UseInterceptors(BrowserSerializeInterceptor)
@Controller('streams/consumer-groups/consumers')
@UsePipes(new ValidationPipe({ transform: true }))
export class ConsumerController extends BrowserBaseController {
  constructor(private service: ConsumerService) {
    super();
  }

  @Post('/get')
  @ApiRedisInstanceOperation({
    description: 'Get consumers list in the group',
    statusCode: 200,
    responses: [
      {
        status: 200,
        type: ConsumerDto,
        isArray: true,
      },
    ],
  })
  @ApiQueryRedisStringEncoding()
  @RequirePermissions({
    resource: 'browser',
    actions: ['view'],
    valueFrom: 'body.keyName',
  })
  async getConsumers(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Body() dto: GetConsumersDto,
  ): Promise<ConsumerDto[]> {
    return this.service.getConsumers(clientMetadata, dto);
  }

  @Delete('')
  @ApiRedisInstanceOperation({
    description: 'Delete Consumer(s) from the Consumer Group',
    statusCode: 200,
  })
  @RequirePermissions({
    resource: 'browser',
    actions: ['delete'],
    valueFrom: 'body.keyName',
  })
  async deleteConsumers(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Body() dto: DeleteConsumersDto,
  ): Promise<void> {
    return this.service.deleteConsumers(clientMetadata, dto);
  }

  @Post('/pending-messages/get')
  @ApiRedisInstanceOperation({
    description: 'Get pending entries list',
    statusCode: 200,
    responses: [
      {
        status: 200,
        type: PendingEntryDto,
        isArray: true,
      },
    ],
  })
  @ApiQueryRedisStringEncoding()
  @RequirePermissions({
    resource: 'browser',
    actions: ['view'],
    valueFrom: 'body.keyName',
  })
  async getPendingEntries(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Body() dto: GetPendingEntriesDto,
  ): Promise<PendingEntryDto[]> {
    return this.service.getPendingEntries(clientMetadata, dto);
  }

  @Post('/pending-messages/ack')
  @ApiRedisInstanceOperation({
    description: 'Ack pending entries',
    statusCode: 200,
    responses: [
      {
        status: 200,
        type: AckPendingEntriesResponse,
      },
    ],
  })
  @RequirePermissions({
    resource: 'browser',
    actions: ['edit'],
    valueFrom: 'body.keyName',
  })
  async ackPendingEntries(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Body() dto: AckPendingEntriesDto,
  ): Promise<AckPendingEntriesResponse> {
    return this.service.ackPendingEntries(clientMetadata, dto);
  }

  @Post('/pending-messages/claim')
  @ApiRedisInstanceOperation({
    description: 'Claim pending entries',
    statusCode: 200,
    responses: [
      {
        status: 200,
        type: ClaimPendingEntriesResponse,
      },
    ],
  })
  @RequirePermissions({
    resource: 'browser',
    actions: ['edit'],
    valueFrom: 'body.keyName',
  })
  async claimPendingEntries(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Body() dto: ClaimPendingEntryDto,
  ): Promise<ClaimPendingEntriesResponse> {
    return this.service.claimPendingEntries(clientMetadata, dto);
  }
}
