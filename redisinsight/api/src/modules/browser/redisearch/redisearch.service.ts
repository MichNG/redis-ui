import { uniq } from 'lodash';
import { ConflictException, Injectable, Logger } from '@nestjs/common';
import ERROR_MESSAGES from 'src/constants/error-messages';
import { catchRedisSearchError } from 'src/utils';
import { ClientMetadata } from 'src/common/models';
import {
  CreateRedisearchIndexDto,
  IndexInfoDto,
  IndexInfoRequestBodyDto,
  ListRedisearchIndexesResponse,
} from 'src/modules/browser/redisearch/dto';
import { plainToInstance } from 'class-transformer';
import { DatabaseClientFactory } from 'src/modules/database/providers/database.client.factory';
import { QueryLibraryService } from 'src/modules/query-library/query-library.service';
import { RedisClient } from 'src/modules/redis/client';
import { convertIndexInfoReply } from '../utils/redisIndexInfo';
import { getShards } from '../utils';
import { IndexDeleteRequestBodyDto } from './dto/index.delete.dto';

@Injectable()
export class RedisearchService {
  private logger = new Logger('RedisearchService');

  constructor(
    private databaseClientFactory: DatabaseClientFactory,
    private queryLibraryService: QueryLibraryService,
  ) {}

  /**
   * Get list of all available redisearch indexes
   * @param clientMetadata
   */
  public async list(
    clientMetadata: ClientMetadata,
  ): Promise<ListRedisearchIndexesResponse> {
    this.logger.debug('Getting all redisearch indexes.', clientMetadata);

    try {
      const client: RedisClient =
        await this.databaseClientFactory.getOrCreateClient(clientMetadata);
      const nodes = await getShards(client);

      const res = await Promise.all(
        nodes.map(async (node) => node.sendCommand(['FT._LIST'])),
      );

      return plainToInstance(ListRedisearchIndexesResponse, {
        indexes: uniq([].concat(...res).map((idx) => idx.toString('hex'))).map(
          (idx) => Buffer.from(idx, 'hex'),
        ),
      });
    } catch (e) {
      this.logger.error('Failed to get redisearch indexes', e, clientMetadata);

      throw catchRedisSearchError(e);
    }
  }

  /**
   * Creates redisearch index
   * @param clientMetadata
   * @param dto
   */
  public async createIndex(
    clientMetadata: ClientMetadata,
    dto: CreateRedisearchIndexDto,
  ): Promise<void> {
    this.logger.debug('Creating redisearch index.', clientMetadata);

    try {
      const { index, type, prefixes, fields } = dto;

      const client: RedisClient =
        await this.databaseClientFactory.getOrCreateClient(clientMetadata);

      try {
        const indexInfo = await client.sendCommand(['FT.INFO', index], {
          replyEncoding: 'utf8',
        });

        if (indexInfo) {
          this.logger.error(
            `Failed to create redisearch index. ${ERROR_MESSAGES.REDISEARCH_INDEX_EXIST}`,
            clientMetadata,
          );
          return Promise.reject(
            new ConflictException(ERROR_MESSAGES.REDISEARCH_INDEX_EXIST),
          );
        }
      } catch (error) {
        const noIndexMessages = ['unknown index name', 'no such index'];

        if (
          !noIndexMessages.some((keyword) =>
            error.message?.toLowerCase().includes(keyword),
          )
        ) {
          throw error;
        }
      }

      const nodes = await getShards(client);

      const commandArgs: any[] = [index, 'ON', type];

      if (prefixes && prefixes.length) {
        commandArgs.push('PREFIX', prefixes.length, ...prefixes);
      }

      commandArgs.push(
        'SCHEMA',
        ...[].concat(...fields.map((field) => [field.name, field.type])),
      );

      await Promise.all(
        nodes.map(async (node) => {
          try {
            await node.sendCommand(['FT.CREATE', ...commandArgs], {
              replyEncoding: 'utf8',
            });
          } catch (e) {
            if (
              !e.message.includes('MOVED') &&
              !e.message.includes('already exists')
            ) {
              throw e;
            }
          }
        }),
      );

      return undefined;
    } catch (e) {
      this.logger.error('Failed to create redisearch index', e, clientMetadata);

      throw catchRedisSearchError(e);
    }
  }

  /**
   * Gets the info of a given index
   * @param clientMetadata
   * @param dto
   */
  public async getInfo(
    clientMetadata: ClientMetadata,
    dto: IndexInfoRequestBodyDto,
  ): Promise<IndexInfoDto> {
    this.logger.debug('Getting index info', clientMetadata);

    try {
      const { index } = dto;

      if (!index) {
        throw new Error('Index was not provided');
      }

      const client: RedisClient =
        await this.databaseClientFactory.getOrCreateClient(clientMetadata);

      const infoReply = (await client.sendCommand(['FT.INFO', index], {
        replyEncoding: 'utf8',
      })) as string[][];

      return plainToInstance(IndexInfoDto, convertIndexInfoReply(infoReply));
    } catch (e) {
      this.logger.error('Failed to get index info', e, clientMetadata);

      throw catchRedisSearchError(e);
    }
  }

  public async deleteIndex(
    clientMetadata: ClientMetadata,
    dto: IndexDeleteRequestBodyDto,
  ): Promise<void> {
    this.logger.debug('Deleting redisearch index ', clientMetadata);

    try {
      const { index } = dto;
      const client: RedisClient =
        await this.databaseClientFactory.getOrCreateClient(clientMetadata);

      await client.sendCommand(['FT.DROPINDEX', index], {
        replyEncoding: 'utf8',
      });

      try {
        const indexName =
          index instanceof Buffer ? index.toString('utf8') : String(index);
        await this.queryLibraryService.deleteByIndex(
          clientMetadata.sessionMetadata,
          clientMetadata.databaseId,
          indexName,
        );
      } catch (e) {
        this.logger.error(
          'Failed to cleanup query library items after index deletion',
          e,
          clientMetadata,
        );
      }

      this.logger.debug(
        'Successfully deleted redisearch index ',
        clientMetadata,
      );
    } catch (error) {
      this.logger.error(
        'Failed to delete redisearch index ',
        error,
        clientMetadata,
      );

      throw catchRedisSearchError(error);
    }
  }
}
