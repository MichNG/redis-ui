import { substituteEnvVars } from './env-substitution';

describe('substituteEnvVars', () => {
  const env = {
    RI_HOST: 'redis.internal',
    RI_PORT: '6379',
    RI_EMPTY: '',
    RI_PASSWORD: 'p@ss:word#1',
  } as NodeJS.ProcessEnv;

  it('returns text without placeholders unchanged', () => {
    expect(substituteEnvVars('plain: value', { env })).toBe('plain: value');
  });

  it('expands a simple placeholder', () => {
    expect(substituteEnvVars('host: ${RI_HOST}', { env })).toBe(
      'host: redis.internal',
    );
  });

  it('expands every placeholder and preserves surrounding text', () => {
    expect(
      substituteEnvVars('url: http://${RI_HOST}:${RI_PORT}/path/${RI_HOST}', {
        env,
      }),
    ).toBe('url: http://redis.internal:6379/path/redis.internal');
  });

  it('expands placeholders used in keys and whole scalars', () => {
    expect(substituteEnvVars('${RI_HOST}: 1\nport: ${RI_PORT}', { env })).toBe(
      'redis.internal: 1\nport: 6379',
    );
  });

  it('substitutes empty values as-is for ${NAME}', () => {
    expect(substituteEnvVars('x: ${RI_EMPTY}', { env })).toBe('x: ');
  });

  it('uses the default for ${NAME:-default} when unset or empty', () => {
    expect(
      substituteEnvVars('a: ${MISSING:-fallback}\nb: ${RI_EMPTY:-fallback}', {
        env,
      }),
    ).toBe('a: fallback\nb: fallback');
    expect(substituteEnvVars('a: ${RI_HOST:-fallback}', { env })).toBe(
      'a: redis.internal',
    );
  });

  it('uses the default for ${NAME-default} only when unset', () => {
    expect(substituteEnvVars('a: ${MISSING-fallback}', { env })).toBe(
      'a: fallback',
    );
    expect(substituteEnvVars('a: ${RI_EMPTY-fallback}', { env })).toBe('a: ');
  });

  it('allows an empty default', () => {
    expect(substituteEnvVars('a: ${MISSING:-}', { env })).toBe('a: ');
    expect(substituteEnvVars('a: ${MISSING-}', { env })).toBe('a: ');
  });

  it('does not re-expand environment values', () => {
    expect(
      substituteEnvVars('x: ${RI_HOST}', { env: { RI_HOST: '${RI_PORT}' } }),
    ).toBe('x: ${RI_PORT}');
  });

  it('keeps YAML metacharacters in the substituted value verbatim', () => {
    expect(substituteEnvVars('password: ${RI_PASSWORD}', { env })).toBe(
      'password: p@ss:word#1',
    );
  });

  it('expands an escaped placeholder to a literal ${NAME}', () => {
    expect(substituteEnvVars('a: $${MISSING}', { env })).toBe('a: ${MISSING}');
    expect(substituteEnvVars('a: $${RI_HOST:-x}', { env })).toBe(
      'a: ${RI_HOST:-x}',
    );
  });

  it('leaves unrelated $ and non-placeholder braces untouched', () => {
    const text = 'regex: ^a$|b{c}$\nother: $VAR ${1} ${}';
    expect(substituteEnvVars(text, { env })).toBe(text);
  });

  it('throws on an unset variable by default', () => {
    expect(() => substituteEnvVars('a: ${MISSING}', { env })).toThrow(
      'Environment variable "MISSING" is not set',
    );
  });

  it('includes the source path in the error message', () => {
    expect(() =>
      substituteEnvVars('a: ${MISSING}', { env, source: '/config/auth.yaml' }),
    ).toThrow(
      'Environment variable "MISSING" referenced in "/config/auth.yaml" is not set',
    );
  });

  it('supports onMissing: empty', () => {
    expect(
      substituteEnvVars('a: ${MISSING}', { env, onMissing: 'empty' }),
    ).toBe('a: ');
  });

  it('supports onMissing: keep', () => {
    expect(substituteEnvVars('a: ${MISSING}', { env, onMissing: 'keep' })).toBe(
      'a: ${MISSING}',
    );
  });
});
