import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDefined,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export type SearchEngineKind = 'rqe' | 'native';
export type SearchQueryFormat = 'documents' | 'keys';

export class SearchSupportsDto {
  @ApiProperty() fullText: boolean;

  @ApiProperty() tag: boolean;

  @ApiProperty() numeric: boolean;

  @ApiProperty() geo: boolean;

  @ApiProperty() vector: boolean;

  @ApiProperty() aggregate: boolean;

  @ApiProperty() explain: boolean;

  @ApiProperty() profile: boolean;

  @ApiProperty() sort: boolean;
}

export class SearchLimitsDto {
  @ApiProperty() maxResults: number;

  @ApiProperty() maxScanKeys: number;

  @ApiProperty() maxIndexDocs: number;

  @ApiProperty() maxValueBytes: number;
}

export class SearchCapabilitiesDto {
  @ApiProperty({ enum: ['rqe', 'native'] })
  engine: SearchEngineKind;

  @ApiPropertyOptional()
  version?: string;

  @ApiProperty({ type: SearchSupportsDto })
  supports: SearchSupportsDto;

  @ApiProperty({ type: SearchLimitsDto })
  limits: SearchLimitsDto;
}

export class SearchSortDto {
  @ApiProperty({
    description:
      'Field to sort by. `key` sorts by key name; numeric fields sort numerically; ' +
      'other fields fall back to key-name order.',
  })
  @IsDefined()
  @IsString()
  field: string;

  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'asc' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  dir?: 'asc' | 'desc' = 'asc';
}

export class SearchQueryDto {
  @ApiProperty({ description: 'Index name to query' })
  @IsDefined()
  @IsString()
  index: string;

  @ApiProperty({ description: 'Redis Query Engine query string' })
  @IsDefined()
  @IsString()
  query: string;

  @ApiPropertyOptional({
    enum: ['documents', 'keys'],
    default: 'documents',
    description:
      'documents returns field values; keys is the keys-only compatibility mode used by the Browse workspace',
  })
  @IsOptional()
  @IsIn(['documents', 'keys'])
  format?: SearchQueryFormat = 'documents';

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number = 0;

  @ApiPropertyOptional({ default: 50, maximum: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number = 50;

  @ApiPropertyOptional({ type: SearchSortDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SearchSortDto)
  sort?: SearchSortDto;
}

export class SearchFieldDto {
  @ApiProperty() name: string;

  @ApiPropertyOptional({ default: 'text' })
  type?: string;

  @ApiProperty() value: string;

  @ApiPropertyOptional()
  truncated?: boolean;
}

export class SearchDocumentDto {
  @ApiProperty() key: string;

  @ApiPropertyOptional()
  type?: string;

  @ApiPropertyOptional()
  ttl?: number | null;

  @ApiPropertyOptional({
    description: 'Relevance score (built-in engine, natural-language queries)',
  })
  score?: number;

  @ApiProperty({
    type: SearchFieldDto,
    isArray: true,
    description: 'Field/value pairs returned for the document',
  })
  fields: SearchFieldDto[];
}

export class SearchResultDto {
  @ApiProperty() total: number;

  @ApiProperty() offset: number;

  @ApiProperty() limit: number;

  @ApiProperty({ type: SearchDocumentDto, isArray: true })
  documents: SearchDocumentDto[];

  @ApiProperty() truncated: boolean;

  @ApiProperty() executionMs: number;

  @ApiProperty({ type: String, isArray: true })
  warnings: string[];
}

export class SearchIndexSummaryDto {
  @ApiProperty() name: string;

  @ApiProperty({ type: String, isArray: true }) prefixes: string[];

  @ApiProperty({ type: String, isArray: true }) types: string[];

  @ApiProperty() docs: number;

  @ApiProperty() records: number;

  @ApiProperty() terms: number;

  @ApiProperty() fields: number;

  @ApiProperty({ enum: ['rqe', 'native'] }) engine: SearchEngineKind;

  @ApiProperty({ enum: ['ready', 'building', 'stale', 'error'] })
  status: string;
}

export class SearchFieldDefinitionDto {
  @ApiProperty() @IsDefined() @IsString() name: string;

  @ApiProperty({ enum: ['text', 'tag', 'numeric', 'geo', 'vector'] })
  @IsDefined()
  @IsIn(['text', 'tag', 'numeric', 'geo', 'vector'])
  type: 'text' | 'tag' | 'numeric' | 'geo' | 'vector';
}

export class CreateSearchIndexDto {
  @ApiProperty({ description: 'Search index name' })
  @IsDefined()
  @IsString()
  name: string;

  @ApiPropertyOptional({
    type: String,
    isArray: true,
    description: 'Key prefixes covered by the index (all keys when empty)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @IsString({ each: true })
  prefixes?: string[] = [];

  @ApiPropertyOptional({
    enum: ['any', 'string', 'hash', 'json', 'set', 'zset', 'list', 'stream'],
    default: 'any',
  })
  @IsOptional()
  @IsString()
  keyType?: string = 'any';

  @ApiPropertyOptional({ type: SearchFieldDefinitionDto, isArray: true })
  @IsOptional()
  @IsArray()
  schema?: SearchFieldDefinitionDto[] = [];
}

export class SearchIndexDetailsDto {
  @ApiProperty() name: string;

  @ApiProperty({ type: String, isArray: true }) prefixes: string[];

  @ApiProperty() keyType: string;

  @ApiProperty({ type: String, isArray: true }) types: string[];

  @ApiProperty() docs: number;

  @ApiProperty() records: number;

  @ApiProperty() terms: number;

  @ApiProperty() fields: number;

  @ApiProperty({ enum: ['rqe', 'native'] }) engine: SearchEngineKind;

  @ApiProperty({ enum: ['ready', 'building', 'stale', 'error'] })
  status: string;

  @ApiPropertyOptional() lastError?: string;

  @ApiPropertyOptional() progress?: number;

  @ApiPropertyOptional({
    description: 'Projection schema version the index was built with',
  })
  version?: number;

  @ApiPropertyOptional() createdAt?: string;

  @ApiPropertyOptional({ type: SearchFieldDefinitionDto, isArray: true })
  schema?: SearchFieldDefinitionDto[];
}

export class QuickScanDto {
  @ApiPropertyOptional({ description: 'Key name pattern (glob)' })
  @IsOptional()
  @IsString()
  pattern?: string;

  @ApiPropertyOptional({
    description: 'Substring or regex matched against values',
  })
  @IsOptional()
  @IsString()
  valueQuery?: string;

  @ApiPropertyOptional({ enum: ['contains', 'regex'], default: 'contains' })
  @IsOptional()
  @IsIn(['contains', 'regex'])
  valueMode?: 'contains' | 'regex' = 'contains';

  @ApiPropertyOptional({
    type: String,
    isArray: true,
    description: 'Redis types to inspect',
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  types?: string[];

  @ApiPropertyOptional({ default: '0' })
  @IsOptional()
  @IsString()
  cursor?: string = '0';

  @ApiPropertyOptional({ default: 50, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  count?: number = 50;

  @ApiPropertyOptional({ default: 10000, maximum: 50000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50_000)
  scanBudget?: number = 10_000;
}

export class QuickScanResultDto {
  @ApiProperty() cursor: string;

  @ApiProperty() scanned: number;

  @ApiProperty() total: number;

  @ApiProperty() truncated: boolean;

  @ApiProperty({ type: SearchDocumentDto, isArray: true })
  documents: SearchDocumentDto[];
}

export class AggregateSearchDto {
  @ApiProperty({ description: 'Index name' })
  @IsDefined()
  @IsString()
  index: string;

  @ApiProperty({ description: 'Aggregate base query' })
  @IsDefined()
  @IsString()
  query: string;

  @ApiPropertyOptional({
    type: String,
    isArray: true,
    description:
      'Raw FT.AGGREGATE pipeline arguments, e.g. ["GROUPBY","1","@type","REDUCE","COUNT","0","AS","n"]',
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  args?: string[] = [];
}

export class AggregateResultDto {
  @ApiProperty() total: number;

  @ApiProperty({
    type: 'array',
    items: { type: 'array', items: { type: 'string' } },
  })
  rows: string[][];
}

export class ExplainSearchDto {
  @ApiProperty() @IsDefined() @IsString() index: string;

  @ApiProperty() @IsDefined() @IsString() query: string;
}

export class ExplainResultDto {
  @ApiProperty() plan: string;
}

export class ExportSearchDto {
  @ApiProperty() @IsDefined() @IsString() index: string;

  @ApiProperty() @IsDefined() @IsString() query: string;

  @ApiPropertyOptional({ enum: ['csv', 'json'], default: 'csv' })
  @IsOptional()
  @IsIn(['csv', 'json'])
  format?: 'csv' | 'json' = 'csv';

  @ApiPropertyOptional({ default: 5000, maximum: 50000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50000)
  limit?: number = 5000;
}

export class SuggestSearchDto {
  @ApiProperty({ description: 'Index name' })
  @IsDefined()
  @IsString()
  index: string;

  @ApiProperty({ description: 'Prefix to complete' })
  @IsDefined()
  @IsString()
  prefix: string;

  @ApiPropertyOptional({ default: 10, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number = 10;
}

export class SuggestResultDto {
  @ApiProperty({ type: String, isArray: true })
  suggestions: string[];
}
