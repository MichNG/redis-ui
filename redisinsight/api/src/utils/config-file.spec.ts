import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { applyAuthConfigFile } from './config-file';

describe('applyAuthConfigFile', () => {
  const OLD_ENV = process.env;
  let dir: string;

  const write = (name: string, contents: string): string => {
    const path = join(dir, name);
    writeFileSync(path, contents);
    return path;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ri-auth-config-'));
    process.env = { ...OLD_ENV };
    delete process.env.RI_AUTH_CONFIG_FILE;
  });

  afterEach(() => {
    process.env = OLD_ENV;
    rmSync(dir, { recursive: true, force: true });
  });

  it('substitutes ${...} placeholders from the environment before parsing', () => {
    process.env.RI_TEST_DEPLOYMENT = 'redis-ui-test';
    process.env.RI_TEST_SECRET = 's3cr3t';
    process.env.RI_TEST_ISSUER = 'https://idp.example.test/realms/ri';

    const path = write(
      'auth.yaml',
      [
        'auth:',
        '  deploymentID: ${RI_TEST_DEPLOYMENT}',
        '  oidcIssuerURL: ${RI_TEST_ISSUER}',
        '  clientSecret: "${RI_TEST_SECRET}"',
        '  session:',
        '    secret: ${RI_TEST_SESSION:-default-session-secret}',
      ].join('\n'),
    );

    const config: any = { auth: { oidc: {}, configFile: path } };
    applyAuthConfigFile(config);

    expect(config.auth.deploymentID).toBe('redis-ui-test');
    expect(config.auth.oidc.issuer).toBe('https://idp.example.test/realms/ri');
    expect(config.auth.oidc.clientSecret).toBe('s3cr3t');
    expect(config.auth.sessionSecret).toBe('default-session-secret');
  });

  it('fails with a clear message when a placeholder is unresolved', () => {
    delete process.env.RI_TEST_MISSING;
    const path = write(
      'auth.yaml',
      'auth:\n  deploymentID: ${RI_TEST_MISSING}\n',
    );
    const expected =
      `Authentication configuration file "${path}" references an ` +
      `unresolved environment variable: Environment variable ` +
      `"RI_TEST_MISSING" referenced in "${path}" is not set`;

    expect(() =>
      applyAuthConfigFile({ auth: { oidc: {}, configFile: path } }),
    ).toThrow(expected);
  });
});
