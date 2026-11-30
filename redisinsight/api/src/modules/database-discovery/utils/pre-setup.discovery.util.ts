import { v4 as uuidv4 } from 'uuid';
import { pathExists, readFile } from 'fs-extra';
import { load as parseYaml } from 'js-yaml';
import { Database } from 'src/modules/database/models/database';
import {
  Compressor,
  ConnectionType,
} from 'src/modules/database/entities/database.entity';
import { Logger } from '@nestjs/common';
import { Validator } from 'class-validator';
import { plainToClass } from 'class-transformer';
import { CaCertificate } from 'src/modules/certificate/models/ca-certificate';
import { ClientCertificate } from 'src/modules/certificate/models/client-certificate';

const logger = new Logger('LocalPreSetupDatabaseDiscoveryService');

const validator = new Validator();

export const scanProcessEnv = (): string[] => {
  const hostEnvs = [];

  Object.entries(process.env).forEach(([env]) => {
    if (env.startsWith('RI_REDIS_HOST') && process.env[env]) {
      hostEnvs.push(env);
    }
  });

  return hostEnvs;
};

/**
 * Explicitly set not defined data to default to be overwritten in database
 * @param database
 */
export const populateDefaultValues = (
  database: Partial<Database>,
): Database => {
  const {
    id = uuidv4(),
    host,
    port = 6379,
    name = `${host}:${port}`,
    db = null,
    provider = null,
    modules = [],
    ssh = null,
    sshOptions = null,
    tls = false,
    // Absent now means "do not verify". Keep explicit null/false as-is.
    verifyServerCert = tls ? true : null,
    tlsServername = null,
    caCert = null,
    clientCert = null,
    nameFromProvider = null,
    username = null,
    password = null,
    compressor = Compressor.NONE,
  } = database;

  return {
    ...database,
    id,
    host,
    port,
    db,
    provider,
    modules,
    verifyServerCert,
    ssh,
    sshOptions,
    tls,
    tlsServername,
    caCert: caCert && {
      ...caCert,
      id: database.id,
      name: `${database.id}_${name}`,
      isPreSetup: true,
    },
    clientCert: clientCert && {
      ...clientCert,
      id: database.id,
      name: `${database.id}_${name}`,
      isPreSetup: true,
    },
    nameFromProvider,
    username,
    password,
    compressor,
    name,
    connectionType: ConnectionType.NOT_CONNECTED,
    isPreSetup: true,
  };
};

export const getCertificateData = async (
  envPrefix: string,
  id: string,
): Promise<string | null> => {
  try {
    const base64 = process.env[`${envPrefix}_BASE64${id}`] || '';

    if (base64) {
      return Buffer.from(base64, 'base64').toString();
    }

    const path = process.env[`${envPrefix}_PATH${id}`] || '';

    if (path) {
      return (await readFile(path, 'utf8')).toString();
    }
  } catch (error) {
    // ignore error
    logger.warn('Unable to get pre setup certificate data', error, {
      envPrefix,
      id,
    });
  }

  return null;
};

export const prepareDatabaseFromEnvs = async (
  hostEnv: string,
): Promise<Database> => {
  try {
    const id = hostEnv.replace(/^RI_REDIS_HOST/, '');

    const databaseToAdd: Partial<Database> = {
      id: id || '0',
      host: process.env[hostEnv],
      port: parseInt(process.env[`RI_REDIS_PORT${id}`], 10) || 6379,
      db: parseInt(process.env[`RI_REDIS_DB${id}`], 10) || 0,
      name: process.env[`RI_REDIS_ALIAS${id}`],
      username: process.env[`RI_REDIS_USERNAME${id}`],
      password: process.env[`RI_REDIS_PASSWORD${id}`],
      tls: process.env[`RI_REDIS_TLS${id}`] === 'true',
      compressor: process.env[`RI_REDIS_COMPRESSOR${id}`] as Compressor,
    };

    // CA certificate
    const tlsCA = await getCertificateData('RI_REDIS_TLS_CA', id);

    if (tlsCA) {
      databaseToAdd.caCert = {
        certificate: tlsCA,
      } as CaCertificate;
    }

    // User certificate
    const tlsCertificate = await getCertificateData('RI_REDIS_TLS_CERT', id);
    const tlsKey = await getCertificateData('RI_REDIS_TLS_KEY', id);

    if (tlsCertificate && tlsKey) {
      databaseToAdd.clientCert = {
        certificate: tlsCertificate,
        key: tlsKey,
      } as ClientCertificate;
    }

    // populateDefaultValues leaves verifyServerCert null, which now means "do not verify".
    if (databaseToAdd.tls) {
      databaseToAdd.verifyServerCert = true;
    }

    const preparedDatabase = populateDefaultValues(databaseToAdd);

    await validator.validateOrReject(
      plainToClass(Database, preparedDatabase, { groups: ['security'] }),
    );

    return preparedDatabase;
  } catch (error) {
    // ignore error
    logger.warn('Unable to prepare pre setup database from env', error, {
      hostEnv,
    });
    return null;
  }
};

export const discoverEnvDatabasesToAdd = async (): Promise<Database[]> => {
  try {
    const hostEnvs = scanProcessEnv();

    return (await Promise.all(hostEnvs.map(prepareDatabaseFromEnvs))).filter(
      (v) => !!v,
    );
  } catch (e) {
    // ignore error
    return [];
  }
};

export const prepareDatabaseFromFile = async (
  database: Database,
): Promise<{}> => {
  try {
    const databaseToAdd = populateDefaultValues(database);

    await validator.validateOrReject(
      plainToClass(Database, databaseToAdd, { groups: ['security'] }),
    );
    return databaseToAdd;
  } catch (error) {
    // ignore error
    logger.warn('Unable to prepare pre setup database from file', error, {
      databaseId: database?.['id'],
    });
    return null;
  }
};

const readFileIfPresent = async (path?: string): Promise<string | null> => {
  try {
    if (path && (await pathExists(path))) {
      return (await readFile(path, 'utf8')).toString();
    }
  } catch (error) {
    logger.warn('Unable to read pre setup certificate file', { path });
  }
  return null;
};

/**
 * Normalizes one entry from a servers/clusters YAML file into the `Database`
 * shape consumed by the rest of the pre-setup pipeline.
 *
 * A plain object (no `type`/`caCertFile`) is treated as a legacy Database entry
 * and passed through unchanged. A higher-level cluster entry of the form
 *
 *   - name: sentinel-alpha
 *     type: sentinel
 *     host: redis-a-sentinel-1
 *     port: 26379
 *     master: { name: alpha }
 *     tls: true
 *     caCertFile: /certs/ca.crt
 *
 * is expanded to the corresponding `Database` (`sentinelMaster`, `nodes`, …).
 */
export const normalizeClusterEntry = async (
  entry: any,
): Promise<Partial<Database> | null> => {
  if (!entry || typeof entry !== 'object') {
    return null;
  }

  const isClusterSpec =
    'type' in entry ||
    'caCertFile' in entry ||
    'caCertBase64' in entry ||
    'master' in entry ||
    'nodes' in entry ||
    'servers' in entry;

  // Legacy/Database-shaped entry: keep it verbatim.
  if (!isClusterSpec) {
    return entry as Partial<Database>;
  }

  const type = String(
    entry.type ?? (entry.nodes || entry.servers ? 'cluster' : 'standalone'),
  ).toLowerCase();

  const database: Partial<Database> = {
    name: entry.name,
    host: entry.host,
    port: entry.port !== undefined ? Number(entry.port) : undefined,
    db: entry.db,
    username: entry.username,
    password: entry.password,
    tls: entry.tls,
    tlsServername: entry.tlsServername,
    verifyServerCert: entry.verifyServerCert,
    compressor: entry.compressor,
    timeout: entry.timeout,
    environment: entry.environment,
    tags: entry.tags,
  };

  // Always give the entry an id: `populateDefaultValues` derives the CA/client
  // certificate id from `database.id`, and certificates require a non-empty id.
  database.id = entry.id !== undefined ? String(entry.id) : uuidv4();

  if (type === 'sentinel') {
    const master = entry.master ?? {};
    const masterName = master.name ?? entry.masterName;
    if (masterName) {
      database.sentinelMaster = {
        name: String(masterName),
        username: master.username ?? entry.username,
        password: master.password ?? entry.password,
      } as Database['sentinelMaster'];
    }
  }

  if (type === 'cluster') {
    const servers = entry.nodes ?? entry.servers ?? [];
    if (Array.isArray(servers) && servers.length) {
      database.nodes = servers.map((node: any) => ({
        host: String(node.host),
        port: Number(node.port) || 6379,
      })) as Database['nodes'];
      if (database.host === undefined) {
        database.host = String(servers[0].host);
      }
      if (database.port === undefined) {
        database.port = Number(servers[0].port) || 6379;
      }
    }
  }

  // Certificates: inline object, base64, or a file path (preferred for YAML).
  if (entry.caCertFile) {
    const certificate = await readFileIfPresent(entry.caCertFile);
    if (certificate) {
      database.caCert = { certificate } as CaCertificate;
    }
  } else if (entry.caCertBase64) {
    database.caCert = {
      certificate: Buffer.from(entry.caCertBase64, 'base64').toString(),
    } as CaCertificate;
  } else if (entry.caCert) {
    database.caCert = entry.caCert;
  }

  if (entry.clientCertFile && entry.clientKeyFile) {
    const certificate = await readFileIfPresent(entry.clientCertFile);
    const key = await readFileIfPresent(entry.clientKeyFile);
    if (certificate && key) {
      database.clientCert = { certificate, key } as ClientCertificate;
    }
  } else if (entry.clientCert) {
    database.clientCert = entry.clientCert;
  }

  // Remove undefined keys so validation sees an explicit object.
  (Object.keys(database) as Array<keyof Database>).forEach((key) => {
    if (database[key] === undefined) {
      delete database[key];
    }
  });

  return database;
};

/**
 * Reads pre-setup databases/servers from a file.
 *
 * JSON files keep the historical `Database[]` shape. YAML files may contain a
 * top-level `clusters:`/`databases:` list (or a bare list) of either
 * Database-shaped objects or higher-level cluster entries (see
 * `normalizeClusterEntry`).
 */
export const discoverFileDatabasesToAdd = async (
  path: string,
): Promise<Database[]> => {
  try {
    if (await pathExists(path)) {
      const raw = (await readFile(path, 'utf8')).toString();
      const parsed: any = /\.ya?ml$/i.test(path)
        ? parseYaml(raw)
        : JSON.parse(raw);

      let entries: any[] = [];
      if (Array.isArray(parsed)) {
        entries = parsed;
      } else if (parsed && Array.isArray(parsed.clusters)) {
        entries = parsed.clusters;
      } else if (parsed && Array.isArray(parsed.databases)) {
        entries = parsed.databases;
      }

      const normalized = await Promise.all(entries.map(normalizeClusterEntry));

      return (
        await Promise.all(
          normalized
            .filter(Boolean)
            .map((database) => prepareDatabaseFromFile(database as Database)),
        )
      ).filter((v) => !!v) as Database[];
    }
  } catch (error) {
    // ignore error
    logger.warn('Unable to discover pre setup databases from file', error);
  }

  return [];
};
