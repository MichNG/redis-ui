import {
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { get, isArray, set } from 'lodash';
import { load as parseYaml } from 'js-yaml';
import { Database } from 'src/modules/database/models/database';
import { plainToInstance } from 'class-transformer';
import {
  ConnectionType,
  Compressor,
} from 'src/modules/database/entities/database.entity';
import { DatabaseRepository } from 'src/modules/database/repositories/database.repository';
import {
  DatabaseImportResponse,
  DatabaseImportResult,
  DatabaseImportStatus,
} from 'src/modules/database-import/dto/database-import.response';
import { ValidationError, Validator } from 'class-validator';
import { ImportDatabaseDto } from 'src/modules/database-import/dto/import.database.dto';
import { classToClass } from 'src/utils';
import { DatabaseImportAnalytics } from 'src/modules/database-import/database-import.analytics';
import {
  NoDatabaseImportFileProvidedException,
  SizeLimitExceededDatabaseImportFileException,
  UnableToParseDatabaseImportFileException,
  InvalidCompressorException,
} from 'src/modules/database-import/exceptions';
import { ValidationException } from 'src/common/exceptions';
import { CertificateImportService } from 'src/modules/database-import/certificate-import.service';
import { SshImportService } from 'src/modules/database-import/ssh-import.service';
import { SessionMetadata } from 'src/common/models';

type ImportFileType = {
  originalname?: string;
  mimetype?: string;
  size?: number;
  buffer?: Buffer;
};

@Injectable()
export class DatabaseImportService {
  private logger = new Logger('DatabaseImportService');

  private validator = new Validator();

  private fieldsMapSchema: Array<[string, string[]]> = [
    ['name', ['name', 'connectionName']],
    ['username', ['username']],
    ['password', ['password', 'auth']],
    ['host', ['host']],
    ['port', ['port']],
    ['db', ['db']],
    ['nodes', ['nodes']],
    ['provider', ['provider']],
    ['isCluster', ['cluster']],
    ['type', ['type']],
    ['connectionType', ['connectionType']],
    ['tls', ['tls', 'ssl']],
    ['verifyServerCert', ['verifyServerCert', 'sslOptions.rejectUnauthorized']],
    ['tlsServername', ['tlsServername']],
    ['tlsCaName', ['caCert.name']],
    [
      'tlsCaCert',
      ['caCert.certificate', 'caCert', 'sslOptions.ca', 'ssl_ca_cert_path'],
    ],
    ['tlsClientName', ['clientCert.name']],
    [
      'tlsClientCert',
      [
        'clientCert.certificate',
        'certificate',
        'sslOptions.cert',
        'ssl_local_cert_path',
      ],
    ],
    [
      'tlsClientKey',
      ['clientCert.key', 'keyFile', 'sslOptions.key', 'ssl_private_key_path'],
    ],
    [
      'sentinelMasterName',
      [
        'sentinelMaster.name',
        'sentinelOptions.masterName',
        'sentinelOptions.name',
      ],
    ],
    ['sentinelMasterUsername', ['sentinelMaster.username']],
    [
      'sentinelMasterPassword',
      [
        'sentinelMaster.password',
        'sentinelOptions.nodePassword',
        'sentinelOptions.sentinelPassword',
      ],
    ],
    ['sshHost', ['sshOptions.host', 'ssh_host', 'sshHost']],
    ['sshPort', ['sshOptions.port', 'ssh_port', 'sshPort']],
    ['sshUsername', ['sshOptions.username', 'ssh_user', 'sshUser']],
    ['sshPassword', ['sshOptions.password', 'ssh_password', 'sshPassword']],
    [
      'sshPrivateKey',
      [
        'sshOptions.privateKey',
        'sshOptions.privatekey',
        'ssh_private_key_path',
        'sshKeyFile',
      ],
    ],
    ['sshPassphrase', ['sshOptions.passphrase', 'sshKeyPassphrase']],
    ['sshAgentPath', ['ssh_agent_path']],
    ['compressor', ['compressor']],
    ['modules', ['modules']],
    ['forceStandalone', ['forceStandalone']],
    ['tags', ['tags']],
    ['providerDetails', ['providerDetails']],
    ['environment', ['environment']],
    ['connectionFamily', ['connectionFamily']],
  ];

  constructor(
    private readonly certificateImportService: CertificateImportService,
    private readonly sshImportService: SshImportService,
    private readonly databaseRepository: DatabaseRepository,
    private readonly analytics: DatabaseImportAnalytics,
  ) {}

  /**
   * Import databases from the file
   * @param sessionMetadata
   * @param file
   */
  public async import(
    sessionMetadata: SessionMetadata,
    file: ImportFileType,
  ): Promise<DatabaseImportResponse> {
    try {
      // todo: create FileValidation class
      if (!file) {
        throw new NoDatabaseImportFileProvidedException(
          'No import file provided',
        );
      }
      if (file?.size > 1024 * 1024 * 10) {
        throw new SizeLimitExceededDatabaseImportFileException(
          'Import file is too big. Maximum 10mb allowed',
        );
      }

      const items = DatabaseImportService.parseFile(file);

      if (!isArray(items) || !items?.length) {
        let filename = file?.originalname || 'import file';
        if (filename.length > 50) {
          filename = `${filename.slice(0, 50)}...`;
        }
        throw new UnableToParseDatabaseImportFileException(filename);
      }

      let response: DatabaseImportResponse = {
        total: items.length,
        success: [],
        partial: [],
        fail: [],
      };

      // it is very important to insert databases on-by-one to avoid db constraint errors
      await items.reduce(
        (prev, item, index) =>
          prev.finally(() =>
            this.createDatabase(sessionMetadata, item, index).then((result) => {
              switch (result.status) {
                case DatabaseImportStatus.Fail:
                  response.fail.push(result);
                  break;
                case DatabaseImportStatus.Partial:
                  response.partial.push(result);
                  break;
                case DatabaseImportStatus.Success:
                  response.success.push(result);
                  break;
                default:
                // do not include into repost, since some unexpected behaviour
              }
            }),
          ),
        Promise.resolve(),
      );

      response = plainToInstance(DatabaseImportResponse, response);

      this.analytics.sendImportResults(sessionMetadata, response);

      return response;
    } catch (e) {
      this.logger.warn(
        `Unable to import databases: ${e?.constructor?.name || 'UncaughtError'}`,
        e,
        sessionMetadata,
      );

      this.analytics.sendImportFailed(sessionMetadata, e);

      throw e;
    }
  }

  /**
   * Map data to known model, validate it and create database if possible
   * Note: will not create connection, simply create database
   * @parama sessionMetadata
   * @param sessionMetadata
   * @param item
   * @param index
   * @private
   */
  private async createDatabase(
    sessionMetadata: SessionMetadata,
    item: any,
    index: number,
  ): Promise<DatabaseImportResult> {
    try {
      let status = DatabaseImportStatus.Success;
      const errors = [];
      const data: any = {};

      // set this is a new connection
      data.new = true;

      this.fieldsMapSchema.forEach(([field, paths]) => {
        let value: any;
        paths.every((path) => {
          value = get(item, path);
          return value === undefined;
        });

        set(data, field, value);
      });

      // set database name if needed
      if (!data.name) {
        data.name = `${data.host}:${data.port}`;
      }

      data.connectionType = DatabaseImportService.determineConnectionType(data);

      if (data?.sentinelMasterName) {
        data.sentinelMaster = {
          name: data.sentinelMasterName,
          username: data.sentinelMasterUsername || undefined,
          password: data.sentinelMasterPassword || undefined,
        };
        if (!Array.isArray(data.nodes) || data.nodes.length === 0) {
          data.nodes = [
            {
              host: data.host,
              port: parseInt(data.port, 10),
            },
          ];
        }
      }

      if (data?.sshHost || data?.sshAgentPath) {
        data.ssh = true;
        try {
          data.sshOptions = await this.sshImportService.processSshOptions(data);
        } catch (e) {
          status = DatabaseImportStatus.Partial;
          data.ssh = false;
          errors.push(e);
        }
      }

      if (data?.tlsCaCert) {
        try {
          data.tls = true;
          data.caCert =
            await this.certificateImportService.processCaCertificate({
              certificate: data.tlsCaCert,
              name: data?.tlsCaName,
            });
        } catch (e) {
          status = DatabaseImportStatus.Partial;
          errors.push(e);
        }
      }

      if (data?.tlsClientCert || data?.tlsClientKey) {
        try {
          data.tls = true;
          data.clientCert =
            await this.certificateImportService.processClientCertificate({
              certificate: data.tlsClientCert,
              key: data.tlsClientKey,
              name: data?.tlsClientName,
            });
        } catch (e) {
          status = DatabaseImportStatus.Partial;
          errors.push(e);
        }
      }

      // Absent now means "do not verify". Default only when the field is
      // missing; exported null stays unchecked. Leave other values alone so
      // @IsBoolean can reject junk (e.g. rejectUnauthorized: "true").
      if (data?.tls) {
        if (data.verifyServerCert === undefined) {
          data.verifyServerCert = true;
        } else if (data.verifyServerCert === null) {
          data.verifyServerCert = false;
        }
      }

      if (data?.compressor && !(data.compressor in Compressor)) {
        status = DatabaseImportStatus.Partial;
        data.compressor = Compressor.NONE;
        errors.push(new InvalidCompressorException());
      }

      const dto = plainToInstance(
        ImportDatabaseDto,
        // additionally replace empty strings ("") with null
        Object.keys(data).reduce((acc, key) => {
          acc[key] = data[key] === '' ? null : data[key];
          return acc;
        }, {}),
        {
          groups: ['security'],
        },
      );

      await this.validator.validateOrReject(dto, {
        whitelist: true,
      });

      const database = classToClass(Database, dto);

      await this.databaseRepository.create(sessionMetadata, database, false);

      return {
        index,
        status,
        host: database.host,
        port: database.port,
        errors: errors?.length ? errors : undefined,
      };
    } catch (e) {
      let errors = [e];
      if (isArray(e)) {
        errors = e;
      }

      errors = errors.map((error) => {
        if (error instanceof ValidationError) {
          const messages = Object.values(error?.constraints || {});
          return new ValidationException(
            messages[messages.length - 1] || 'Bad request',
          );
        }

        if (!(error instanceof HttpException)) {
          return new InternalServerErrorException(error?.message);
        }

        return error;
      });

      this.logger.warn(
        `Unable to import database: ${errors[0]?.constructor?.name || 'UncaughtError'}`,
        errors[0],
        sessionMetadata,
      );

      return {
        index,
        status: DatabaseImportStatus.Fail,
        host: item?.host,
        port: item?.port,
        errors,
      };
    }
  }

  /**
   * Try to determine connection type based on input data
   * Should return NOT_CONNECTED when it is not possible
   * @param data
   */
  static determineConnectionType(data: any = {}): ConnectionType {
    if (data?.connectionType) {
      return data.connectionType in ConnectionType
        ? ConnectionType[data.connectionType]
        : ConnectionType.NOT_CONNECTED;
    }

    if (data?.type) {
      switch (data.type) {
        case 'cluster':
          return ConnectionType.CLUSTER;
        case 'sentinel':
          return ConnectionType.SENTINEL;
        case 'standalone':
          return ConnectionType.STANDALONE;
        default:
          return ConnectionType.NOT_CONNECTED;
      }
    }

    if (data?.isCluster === true) {
      return ConnectionType.CLUSTER;
    }

    if (data?.sentinelMasterName) {
      return ConnectionType.SENTINEL;
    }

    return ConnectionType.NOT_CONNECTED;
  }

  /**
   * Try to parse file based on mimetype and known\supported formats
   * @param file
   */
  static parseFile(file: ImportFileType): any {
    const data = file?.buffer?.toString() || '';

    let databases = DatabaseImportService.parseJson(data);

    if (!databases) {
      databases = DatabaseImportService.parseYamlFile(data);
    }

    if (!databases) {
      databases = DatabaseImportService.parseBase64(data);
    }

    return databases;
  }

  /**
   * Parse a YAML import file.
   *
   * Accepts either a bare list of connections (same shape as the JSON export),
   * a document with a top-level `databases:` list, or a document with a
   * `clusters:` list (the declarative servers/clusters schema). Cluster entries
   * are normalized to the import field shape (`sentinelMaster`, `caCert`, …).
   */
  static parseYamlFile(data: string): any {
    try {
      return DatabaseImportService.normalizeImportData(parseYaml(data));
    } catch (e) {
      return null;
    }
  }

  static normalizeImportData(parsed: any): any {
    if (Array.isArray(parsed)) {
      return parsed;
    }

    if (parsed && typeof parsed === 'object') {
      if (Array.isArray(parsed.databases)) {
        return parsed.databases;
      }
      if (Array.isArray(parsed.clusters)) {
        return parsed.clusters.map(DatabaseImportService.clusterToImportItem);
      }
    }

    return null;
  }

  static clusterToImportItem(cluster: any): any {
    if (!cluster || typeof cluster !== 'object') {
      return cluster;
    }

    const optionalString = (value: any): string | undefined => {
      if (value === undefined || value === null) {
        return undefined;
      }

      const normalized = String(value).trim();

      return normalized === '' ? undefined : normalized;
    };

    const master = cluster.master ?? {};
    const rawSentinelMaster =
      cluster.sentinelMaster ??
      (master.name
        ? {
            name: master.name,
            username: master.username ?? cluster.username,
            password: master.password ?? cluster.password,
          }
        : undefined);
    const sentinelMaster = rawSentinelMaster
      ? {
          ...rawSentinelMaster,
          username: optionalString(rawSentinelMaster.username),
          password: optionalString(rawSentinelMaster.password),
        }
      : undefined;

    let host = cluster.host;
    let port = cluster.port;
    let nodes = cluster.nodes;

    // A Sentinel entry may list several Sentinel nodes. Keep the full list in
    // `nodes` and expose the first one as host/port for the import form.
    const isSentinel =
      String(cluster.type ?? '').toLowerCase() === 'sentinel' ||
      !!sentinelMaster ||
      Array.isArray(cluster.sentinels);

    if (isSentinel && Array.isArray(cluster.sentinels ?? cluster.nodes)) {
      const defaultPort = Number(cluster.port) || 26379;
      const endpoints = (cluster.sentinels ?? cluster.nodes)
        .map((node: any) => {
          if (typeof node === 'string') {
            const value = node.trim();
            if (!value) {
              return null;
            }
            const separator = value.lastIndexOf(':');
            if (separator > 0 && /^\d+$/.test(value.slice(separator + 1))) {
              return {
                host: value.slice(0, separator),
                port: Number(value.slice(separator + 1)) || defaultPort,
              };
            }
            return { host: value, port: defaultPort };
          }

          if (!node || !node.host) {
            return null;
          }

          return {
            host: String(node.host),
            port: Number(node.port) || defaultPort,
          };
        })
        .filter(
          (node: any): node is { host: string; port: number } => node !== null,
        );

      if (host !== undefined && host !== null && `${host}`.trim()) {
        const primary = {
          host: String(host),
          port: Number(port) || endpoints[0]?.port || 26379,
        };
        if (
          !endpoints.some(
            (node: any) =>
              node.host === primary.host && node.port === primary.port,
          )
        ) {
          endpoints.unshift(primary);
        }
      }

      if (endpoints.length) {
        host = endpoints[0].host;
        port = endpoints[0].port;
        nodes = endpoints;
      }
    }

    let caCert = cluster.caCert;
    if (!caCert && cluster.caCertBase64) {
      caCert = {
        certificate: Buffer.from(cluster.caCertBase64, 'base64').toString(),
      };
    }

    return {
      name: cluster.name,
      host,
      port,
      db: cluster.db,
      username: cluster.username,
      password: cluster.password,
      tls: cluster.tls,
      verifyServerCert: cluster.verifyServerCert,
      tlsServername: cluster.tlsServername,
      type: cluster.type,
      sentinelMaster,
      nodes,
      caCert,
      compressor: cluster.compressor,
      tags: cluster.tags,
      environment: cluster.environment,
    };
  }

  static parseBase64(data: string): any {
    try {
      return JSON.parse(Buffer.from(data, 'base64').toString('utf8'));
    } catch (e) {
      return null;
    }
  }

  static parseJson(data: string): any {
    try {
      return JSON.parse(data);
    } catch (e) {
      return null;
    }
  }
}
