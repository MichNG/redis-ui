import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Post,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiRedisParams } from 'src/decorators/api-redis-params.decorator';
import { BrowserClientMetadata } from 'src/modules/browser/decorators/browser-client-metadata.decorator';
import { ApiQueryRedisStringEncoding } from 'src/common/decorators';
import {
  CreateRedisearchIndexDto,
  IndexInfoDto,
  IndexInfoRequestBodyDto,
  KeyIndexesDto,
  KeyIndexesResponse,
  ListRedisearchIndexesResponse,
} from 'src/modules/browser/redisearch/dto';
import { RedisearchService } from 'src/modules/browser/redisearch/redisearch.service';
import { KeyIndexesService } from 'src/modules/browser/redisearch/key-indexes.service';
import { ClientMetadata } from 'src/common/models';
import { BrowserSerializeInterceptor } from 'src/common/interceptors';
import { BrowserBaseController } from 'src/modules/browser/browser.base.controller';
import { IndexDeleteRequestBodyDto } from './dto/index.delete.dto';
import { RequirePermissions } from 'src/common/decorators/require-permission.decorator';

@ApiTags('Browser: RediSearch')
@UseInterceptors(BrowserSerializeInterceptor)
@Controller('redisearch')
@UsePipes(new ValidationPipe({ transform: true }))
export class RedisearchController extends BrowserBaseController {
  constructor(
    private service: RedisearchService,
    private keyIndexesService: KeyIndexesService,
  ) {
    super();
  }

  @Get('')
  @ApiOperation({ description: 'Get list of available indexes' })
  @ApiOkResponse({ type: ListRedisearchIndexesResponse })
  @ApiRedisParams()
  @ApiQueryRedisStringEncoding()
  @RequirePermissions({ resource: 'search', actions: ['view'] })
  async list(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
  ): Promise<ListRedisearchIndexesResponse> {
    return this.service.list(clientMetadata);
  }

  @Post('')
  @ApiOperation({ description: 'Create redisearch index' })
  @ApiRedisParams()
  @HttpCode(201)
  @ApiBody({ type: CreateRedisearchIndexDto })
  @RequirePermissions({ resource: 'search', actions: ['create'] })
  async createIndex(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Body() dto: CreateRedisearchIndexDto,
  ): Promise<void> {
    return this.service.createIndex(clientMetadata, dto);
  }

  @Post('info')
  @HttpCode(200)
  @ApiOperation({ description: 'Get index info' })
  @ApiOkResponse({ type: IndexInfoDto })
  @RequirePermissions({
    resource: 'search',
    actions: ['view'],
    valueFrom: 'body.index',
  })
  async info(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Body() dto: IndexInfoRequestBodyDto,
  ): Promise<IndexInfoDto> {
    return this.service.getInfo(clientMetadata, dto);
  }

  @Delete('')
  @HttpCode(204)
  @ApiOperation({ description: 'Delete index' })
  @RequirePermissions({
    resource: 'search',
    actions: ['delete'],
    valueFrom: 'body.index',
  })
  async delete(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Body() dto: IndexDeleteRequestBodyDto,
  ): Promise<void> {
    return this.service.deleteIndex(clientMetadata, dto);
  }

  @Post('key-indexes')
  @HttpCode(200)
  @ApiOperation({ description: 'Get indexes that cover a given key' })
  @ApiOkResponse({ type: KeyIndexesResponse })
  @RequirePermissions({
    resource: 'browser',
    actions: ['view'],
    valueFrom: 'body.key',
  })
  async getKeyIndexes(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Body() dto: KeyIndexesDto,
  ): Promise<KeyIndexesResponse> {
    return this.keyIndexesService.getKeyIndexes(clientMetadata, dto);
  }
}
