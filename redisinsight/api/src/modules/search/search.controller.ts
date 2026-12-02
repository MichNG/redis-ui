import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiRedisParams } from 'src/decorators/api-redis-params.decorator';
import { BrowserClientMetadata } from 'src/modules/browser/decorators/browser-client-metadata.decorator';
import { BrowserBaseController } from 'src/modules/browser/browser.base.controller';
import { BrowserSerializeInterceptor } from 'src/common/interceptors';
import { ClientMetadata } from 'src/common/models';
import { RequirePermissions } from 'src/common/decorators/require-permission.decorator';
import { RequestPrincipal } from 'src/common/decorators/request-principal.decorator';
import { Principal } from 'src/modules/rbac/models/rbac.models';
import { SearchService } from './search.service';
import {
  AggregateResultDto,
  AggregateSearchDto,
  CreateSearchIndexDto,
  ExplainResultDto,
  ExplainSearchDto,
  ExportSearchDto,
  QuickScanDto,
  QuickScanResultDto,
  SearchCapabilitiesDto,
  SearchIndexDetailsDto,
  SearchIndexSummaryDto,
  SearchQueryDto,
  SearchResultDto,
  SuggestResultDto,
  SuggestSearchDto,
} from './dto';

@ApiTags('Search')
@UseInterceptors(BrowserSerializeInterceptor)
@Controller('search')
@UsePipes(new ValidationPipe({ transform: true }))
export class SearchController extends BrowserBaseController {
  constructor(private readonly service: SearchService) {
    super();
  }

  @Get('capabilities')
  @ApiOperation({
    description: 'Get search engine capabilities for the database',
  })
  @ApiOkResponse({ type: SearchCapabilitiesDto })
  @ApiRedisParams()
  @RequirePermissions({ resource: 'search', actions: ['view'] })
  async capabilities(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
  ): Promise<SearchCapabilitiesDto> {
    return this.service.capabilities(clientMetadata);
  }

  @Get('indexes')
  @ApiOperation({ description: 'List search indexes with their statistics' })
  @ApiOkResponse({ type: SearchIndexSummaryDto, isArray: true })
  @ApiRedisParams()
  @RequirePermissions({ resource: 'search', actions: ['view'] })
  async indexes(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
  ): Promise<SearchIndexSummaryDto[]> {
    return this.service.listIndexes(clientMetadata);
  }

  @Post('query')
  @HttpCode(200)
  @ApiOperation({
    description:
      'Run a search query and return matching documents with their field values',
  })
  @ApiOkResponse({ type: SearchResultDto })
  @ApiRedisParams()
  @RequirePermissions({
    resource: 'search',
    actions: ['query'],
    valueFrom: 'body.index',
  })
  async query(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Body() dto: SearchQueryDto,
    @RequestPrincipal() principal?: Principal,
  ): Promise<SearchResultDto | Record<string, unknown>> {
    return this.service.query(clientMetadata, dto, principal);
  }

  @Get('indexes/:name')
  @ApiOperation({ description: 'Get a search index definition and statistics' })
  @ApiOkResponse({ type: SearchIndexDetailsDto })
  @ApiRedisParams()
  @RequirePermissions({
    resource: 'search',
    actions: ['view'],
    valueFrom: 'params.name',
  })
  async getIndex(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Param('name') name: string,
  ): Promise<SearchIndexDetailsDto> {
    return this.service.getIndex(clientMetadata, name);
  }

  @Post('indexes')
  @ApiOperation({ description: 'Create a search index (built-in engine)' })
  @ApiOkResponse({ type: SearchIndexDetailsDto })
  @ApiRedisParams()
  @RequirePermissions({
    resource: 'search',
    actions: ['create'],
    valueFrom: 'body.name',
  })
  async createIndex(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Body() dto: CreateSearchIndexDto,
  ): Promise<SearchIndexDetailsDto> {
    return this.service.createIndex(clientMetadata, dto);
  }

  @Delete('indexes/:name')
  @HttpCode(204)
  @ApiOperation({ description: 'Delete a search index' })
  @ApiRedisParams()
  @RequirePermissions({
    resource: 'search',
    actions: ['delete'],
    valueFrom: 'params.name',
  })
  async deleteIndex(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Param('name') name: string,
  ): Promise<void> {
    return this.service.deleteIndex(clientMetadata, name);
  }

  @Post('indexes/:name/rebuild')
  @HttpCode(200)
  @ApiOperation({ description: 'Rebuild a search index (built-in engine)' })
  @ApiOkResponse({ type: SearchIndexDetailsDto })
  @ApiRedisParams()
  @RequirePermissions({
    resource: 'search',
    actions: ['rebuild'],
    valueFrom: 'params.name',
  })
  async rebuild(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Param('name') name: string,
  ): Promise<SearchIndexDetailsDto> {
    return this.service.rebuild(clientMetadata, name);
  }

  @Post('suggest')
  @HttpCode(200)
  @ApiOperation({
    description: 'Prefix suggestions (autocomplete) for a search index',
  })
  @ApiOkResponse({ type: SuggestResultDto })
  @ApiRedisParams()
  @RequirePermissions({
    resource: 'search',
    actions: ['view'],
    valueFrom: 'body.index',
  })
  async suggest(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Body() dto: SuggestSearchDto,
  ): Promise<SuggestResultDto> {
    return this.service.suggest(clientMetadata, dto);
  }

  @Post('scan')
  @HttpCode(200)
  @ApiOperation({
    description: 'Search keys and values without a pre-built index',
  })
  @ApiOkResponse({ type: QuickScanResultDto })
  @ApiRedisParams()
  @RequirePermissions({ resource: 'search', actions: ['query'] })
  async scan(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Body() dto: QuickScanDto,
    @RequestPrincipal() principal?: Principal,
  ): Promise<QuickScanResultDto> {
    return this.service.scan(clientMetadata, dto, principal);
  }

  @Post('aggregate')
  @HttpCode(200)
  @ApiOperation({
    description: 'Run an FT.AGGREGATE query (Redis Query Engine)',
  })
  @ApiOkResponse({ type: AggregateResultDto })
  @ApiRedisParams()
  @RequirePermissions({
    resource: 'search',
    actions: ['query'],
    valueFrom: 'body.index',
  })
  async aggregate(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Body() dto: AggregateSearchDto,
  ): Promise<AggregateResultDto> {
    return this.service.aggregate(clientMetadata, dto);
  }

  @Post('explain')
  @HttpCode(200)
  @ApiOperation({ description: 'Explain a query plan (Redis Query Engine)' })
  @ApiOkResponse({ type: ExplainResultDto })
  @ApiRedisParams()
  @RequirePermissions({
    resource: 'search',
    actions: ['explain'],
    valueFrom: 'body.index',
  })
  async explain(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Body() dto: ExplainSearchDto,
  ): Promise<ExplainResultDto> {
    return this.service.explain(clientMetadata, dto);
  }

  @Post('profile')
  @HttpCode(200)
  @ApiOperation({ description: 'Profile a query (Redis Query Engine)' })
  @ApiRedisParams()
  @RequirePermissions({
    resource: 'search',
    actions: ['profile'],
    valueFrom: 'body.index',
  })
  async profile(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Body() dto: ExplainSearchDto,
  ): Promise<Record<string, unknown>> {
    return this.service.profile(clientMetadata, dto);
  }

  @Post('export')
  @HttpCode(200)
  @ApiOperation({ description: 'Export search results as CSV or JSON' })
  @ApiRedisParams()
  @RequirePermissions({
    resource: 'search',
    actions: ['export'],
    valueFrom: 'body.index',
  })
  async export(
    @BrowserClientMetadata() clientMetadata: ClientMetadata,
    @Body() dto: ExportSearchDto,
    @RequestPrincipal() principal: Principal | undefined,
  ): Promise<{ filename: string; contentType: string; content: string }> {
    return this.service.export(clientMetadata, dto, principal);
  }
}
