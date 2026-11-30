/**
 * Environment-variable substitution for declarative configuration files.
 *
 * Configuration files (`auth.yaml`, `rbac.yaml`, `clusters.yaml`) are often
 * rendered from outside the container — Helm, a secret manager, a CI template —
 * and need to reference values that are only known at runtime. This module
 * expands `${...}` placeholders against `process.env` *before* the document is
 * parsed, mirroring the substitution syntax operators already know from Docker
 * Compose, Helm and `envsubst`.
 *
 * Supported syntax:
 *
 *   ${NAME}              value of NAME; an unset variable is an error
 *   ${NAME:-default}     NAME when set and non-empty, otherwise `default`
 *   ${NAME-default}      NAME when set, otherwise `default`
 *   $${NAME}             a literal `${NAME}` (escape, no substitution)
 *
 * A variable that is set to an empty string counts as set for `${NAME}` but as
 * missing for `${NAME:-...}`, matching POSIX parameter expansion. The default
 * may contain any character except `}`.
 *
 * Substitution is textual and runs before YAML parsing, so placeholders work in
 * scalar values, keys and even numbers/booleans (`port: ${PORT}` becomes a YAML
 * integer). Values are inserted verbatim; quote a placeholder when the
 * environment value may contain YAML metacharacters (`:`, `#`, leading spaces,
 * quotes):
 *
 *   password: "${REDIS_PASSWORD}"
 */

export type MissingVariableBehavior = 'error' | 'empty' | 'keep';

export interface EnvSubstitutionOptions {
  /** Environment to read from. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** File/path label included in error messages, for operator diagnostics. */
  source?: string;
  /**
   * What to do when `${NAME}` (without a default) references an unset variable.
   * `error` (default) fails fast, `empty` inserts an empty string, `keep`
   * leaves the placeholder untouched.
   */
  onMissing?: MissingVariableBehavior;
}

const PLACEHOLDER = /\$(\$)?\{([A-Za-z_][A-Za-z0-9_]*)(?:(:-|-)([^}]*))?\}/g;

const describe = (name: string, source?: string): string =>
  source
    ? `Environment variable "${name}" referenced in "${source}" is not set`
    : `Environment variable "${name}" is not set`;

/**
 * Expands `${...}` placeholders in `text` using `options.env`.
 *
 * @throws when a placeholder without a default references an unset variable and
 *   `onMissing` is `error` (the default).
 */
export const substituteEnvVars = (
  text: string,
  options: EnvSubstitutionOptions = {},
): string => {
  if (typeof text !== 'string' || text.indexOf('${') === -1) {
    return text;
  }

  const { env = process.env, source, onMissing = 'error' } = options;

  return text.replace(
    PLACEHOLDER,
    (
      match: string,
      escaped: string | undefined,
      name: string,
      operator: ':-' | '-' | undefined,
      fallback: string | undefined,
    ): string => {
      // `$${NAME}` → literal `${NAME}`; never expand escaped placeholders.
      if (escaped) {
        return match.slice(1);
      }

      const isSet = Object.prototype.hasOwnProperty.call(env, name);
      const value = isSet ? env[name] : undefined;

      if (operator === ':-') {
        return value !== undefined && value !== '' ? value : (fallback ?? '');
      }
      if (operator === '-') {
        return value !== undefined ? value : (fallback ?? '');
      }

      if (value !== undefined) {
        return value;
      }

      switch (onMissing) {
        case 'empty':
          return '';
        case 'keep':
          return match;
        default:
          throw new Error(describe(name, source));
      }
    },
  );
};
