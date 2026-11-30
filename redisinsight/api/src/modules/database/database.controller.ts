import { ApiTags } from '@nestjs/swagger';
import {
  Body,
  ClassSerializerInterceptor,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiEndpoint } from 'src/decorators/api-endpoint.decorator';
import { Database } from 'src/modules/database/models/database';
import { DatabaseService } from 'src/modules/database/database.service';
import { DatabaseConnectionService } from 'src/modules/database/database-connection.service';
import { TimeoutInterceptor } from 'src/common/interceptors/timeout.interceptor';
import ERROR_MESSAGES from 'src/constants/error-messages';
import { CreateDatabaseDto } from 'src/modules/database/dto/create.database.dto';
import { UpdateDatabaseDto } from 'src/modules/database/dto/update.database.dto';
import { BuildType } from 'src/modules/server/models/server';
import { DeleteDatabasesDto } from 'src/modules/database/dto/delete.databases.dto';
import { DeleteDatabasesResponse } from 'src/modules/database/dto/delete.databases.response';
import {
  ClientMetadataParam,
  RequestSessionMetadata,
  DatabaseManagement,
} from 'src/common/decorators';
import { ClientMetadata, SessionMetadata } from 'src/common/models';
import { ExportDatabasesDto } from 'src/modules/database/dto/export.databases.dto';
import { ExportDatabase } from 'src/modules/database/models/export-database';
import { DatabaseResponse } from 'src/modules/database/dto/database.response';
import { classToClass } from 'src/utils';
import { RequirePermissions } from 'src/common/decorators/require-permission.decorator';
import { RequestPrincipal } from 'src/common/decorators/request-principal.decorator';
import { RbacService } from 'src/modules/rbac/rbac.service';
import { tagScopeValues } from 'src/modules/rbac/rbac.evaluate';
import { Principal } from 'src/modules/rbac/models/rbac.models';

@ApiTags('Database')
@Controller('databases')
export class DatabaseController {
  constructor(
    private service: DatabaseService,
    private connectionService: DatabaseConnectionService,
    private rbacService: RbacService,
  ) {}

  @UseInterceptors(ClassSerializerInterceptor)
  @RequirePermissions({
    resource: 'database',
    actions: ['view'],
    ignoreScope: true,
  })
  @Get('')
  @ApiEndpoint({
    statusCode: 200,
    description: 'Get databases list',
    responses: [
      {
        status: 200,
        isArray: true,
        type: Database,
      },
    ],
  })
  async list(
    @RequestSessionMetadata() sessionMetadata: SessionMetadata,
    @RequestPrincipal() principal?: Principal,
  ): Promise<Database[]> {
    const databases = await this.service.list(sessionMetadata);

    // Visibility filtering, not just denial: a caller who may not see an
    // instance must not learn of its existence from the list endpoint.
    return databases.filter((database) =>
      this.rbacService.can(principal, 'database', 'view', {
        databaseId: database.id,
        databaseName: database.name,
        tags: tagScopeValues(database.tags),
      }),
    );
  }

  @UseInterceptors(ClassSerializerInterceptor)
  @RequirePermissions({ resource: 'database', actions: ['view'] })
  @Get('/:id')
  @ApiEndpoint({
    statusCode: 200,
    description: 'Get database instance by id',
    responses: [
      {
        status: 200,
        description: 'Database instance',
        type: DatabaseResponse,
      },
    ],
  })
  async get(
    @RequestSessionMetadata() sessionMetadata: SessionMetadata,
    @Param('id') id: string,
  ): Promise<DatabaseResponse> {
    return classToClass(
      DatabaseResponse,
      await this.service.get(sessionMetadata, id),
    );
  }

  @UseInterceptors(ClassSerializerInterceptor)
  @RequirePermissions({ resource: 'database', actions: ['create'] })
  @Post('')
  @ApiEndpoint({
    description: 'Add database instance',
    statusCode: 201,
    excludeFor: [BuildType.RedisStack],
    responses: [
      {
        status: 201,
        description: 'Created database instance',
        type: DatabaseResponse,
      },
    ],
  })
  @UsePipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  )
  @DatabaseManagement()
  async create(
    @RequestSessionMetadata() sessionMetadata: SessionMetadata,
    @Body() dto: CreateDatabaseDto,
  ): Promise<DatabaseResponse> {
    return classToClass(
      DatabaseResponse,
      await this.service.create(sessionMetadata, dto, true),
    );
  }

  @UseInterceptors(ClassSerializerInterceptor)
  @UseInterceptors(new TimeoutInterceptor(ERROR_MESSAGES.CONNECTION_TIMEOUT))
  @RequirePermissions({ resource: 'database', actions: ['edit'] })
  @Patch(':id')
  @ApiEndpoint({
    description: 'Update database instance by id',
    statusCode: 200,
    responses: [
      {
        status: 200,
        description: "Updated database instance' response",
        type: DatabaseResponse,
      },
    ],
  })
  @UsePipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  )
  @DatabaseManagement()
  async update(
    @RequestSessionMetadata() sessionMetadata: SessionMetadata,
    @Param('id') id: string,
    @Body() database: UpdateDatabaseDto,
  ): Promise<DatabaseResponse> {
    return classToClass(
      DatabaseResponse,
      await this.service.update(sessionMetadata, id, database, true),
    );
  }

  @UseInterceptors(ClassSerializerInterceptor)
  @UseInterceptors(new TimeoutInterceptor(ERROR_MESSAGES.CONNECTION_TIMEOUT))
  @RequirePermissions({ resource: 'database', actions: ['create'] })
  @Post('clone/:id')
  @ApiEndpoint({
    description: 'Update database instance by id',
    statusCode: 200,
    responses: [
      {
        status: 200,
        description: "Updated database instance' response",
        type: DatabaseResponse,
      },
    ],
  })
  @UsePipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  )
  @DatabaseManagement()
  async clone(
    @RequestSessionMetadata() sessionMetadata: SessionMetadata,
    @Param('id') id: string,
    @Body() database: UpdateDatabaseDto,
  ): Promise<DatabaseResponse> {
    return classToClass(
      DatabaseResponse,
      await this.service.clone(sessionMetadata, id, database),
    );
  }

  @UseInterceptors(ClassSerializerInterceptor)
  @RequirePermissions({ resource: 'database', actions: ['test'] })
  @Post('/test')
  @ApiEndpoint({
    description: 'Test connection',
    statusCode: 200,
    responses: [
      {
        status: 200,
      },
    ],
  })
  @UsePipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
    }),
  )
  @DatabaseManagement()
  async testConnection(
    @RequestSessionMetadata() sessionMetadata: SessionMetadata,
    @Body() dto: CreateDatabaseDto,
  ): Promise<void> {
    return await this.service.testConnection(sessionMetadata, dto);
  }

  @UseInterceptors(ClassSerializerInterceptor)
  @RequirePermissions({ resource: 'database', actions: ['test'] })
  @Post('/test/:id')
  @ApiEndpoint({
    description: 'Test connection',
    statusCode: 200,
    responses: [
      {
        status: 200,
      },
    ],
  })
  @UsePipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  )
  async testExistConnection(
    @RequestSessionMetadata() sessionMetadata: SessionMetadata,
    @Param('id') id: string,
    @Body() dto: UpdateDatabaseDto,
  ): Promise<void> {
    return this.service.testConnection(sessionMetadata, dto, id);
  }

  @RequirePermissions({ resource: 'database', actions: ['delete'] })
  @Delete('/:id')
  @ApiEndpoint({
    statusCode: 200,
    description: 'Delete database instance by id',
    excludeFor: [BuildType.RedisStack],
  })
  @DatabaseManagement()
  async deleteDatabaseInstance(
    @RequestSessionMetadata() sessionMetadata: SessionMetadata,
    @Param('id') id: string,
  ): Promise<void> {
    await this.service.delete(sessionMetadata, id);
  }

  @RequirePermissions({ resource: 'database', actions: ['delete'] })
  @Delete('')
  @ApiEndpoint({
    statusCode: 200,
    description: 'Delete many databases by ids',
    excludeFor: [BuildType.RedisStack],
    responses: [
      {
        status: 200,
        description: 'Delete many databases by ids response',
        type: DeleteDatabasesResponse,
      },
    ],
  })
  @UsePipes(new ValidationPipe({ transform: true }))
  @DatabaseManagement()
  async bulkDeleteDatabaseInstance(
    @RequestSessionMetadata() sessionMetadata: SessionMetadata,
    @Body() dto: DeleteDatabasesDto,
  ): Promise<DeleteDatabasesResponse> {
    return await this.service.bulkDelete(sessionMetadata, dto.ids);
  }

  @RequirePermissions({ resource: 'database', actions: ['connect'] })
  @Get(':id/connect')
  @ApiEndpoint({
    description: 'Connect to database instance by id',
    statusCode: 200,
    responses: [
      {
        status: 200,
        description: 'Successfully connected to database instance',
      },
    ],
  })
  @UsePipes(new ValidationPipe({ transform: true }))
  async connect(
    @ClientMetadataParam({
      databaseIdParam: 'id',
      ignoreDbIndex: true,
    })
    clientMetadata: ClientMetadata,
  ): Promise<void> {
    await this.connectionService.connect(clientMetadata);
  }

  @RequirePermissions({ resource: 'database', actions: ['export'] })
  @Post('export')
  @ApiEndpoint({
    statusCode: 201,
    excludeFor: [BuildType.RedisStack],
    description:
      'Export many databases by ids. With or without passwords and certificates bodies.',
    responses: [
      {
        status: 201,
        description: 'Export many databases by ids response',
        type: ExportDatabase,
        isArray: true,
      },
    ],
  })
  @UsePipes(new ValidationPipe({ transform: true }))
  @DatabaseManagement()
  async exportConnections(
    @RequestSessionMetadata() sessionMetadata: SessionMetadata,
    @Body() dto: ExportDatabasesDto,
  ): Promise<ExportDatabase[]> {
    return await this.service.export(sessionMetadata, dto.ids, dto.withSecrets);
  }
}
