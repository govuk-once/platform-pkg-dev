/**
 * Lambdas marked as migrators (`sam:migrator` metadata, carried into the local
 * template by the SAM aspect). They have no API route; `dev sam:start` invokes
 * each once, after the local databases are up and before the API starts.
 */

export interface MigratorMetadata {
  /** The event the migrator is invoked with (default: {}). */
  readonly event?: unknown;
  /** Lower runs first; migrators with the same order run by logical id. */
  readonly order?: number;
}

export interface Migrator {
  readonly id: string;
  readonly event: unknown;
  readonly order: number;
}

export const MIGRATOR_METADATA = 'sam:migrator';

interface Resource {
  Type?: string;
  Metadata?: Record<string, unknown>;
}

export function findMigrators(template: { Resources?: Record<string, unknown> }): Migrator[] {
  const migrators: Migrator[] = [];
  for (const [id, raw] of Object.entries(template.Resources ?? {})) {
    const resource = raw as Resource;
    if (resource.Type !== 'AWS::Lambda::Function') continue;
    const meta = resource.Metadata?.[MIGRATOR_METADATA] as MigratorMetadata | undefined;
    if (meta === undefined) continue;
    migrators.push({ id, event: meta.event ?? {}, order: meta.order ?? 0 });
  }
  return migrators.toSorted((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

/**
 * The error a migrator returned, if any. `sam local invoke` exits 0 even when the
 * function throws, printing the Lambda's error response as its last stdout line.
 */
export function invokeError(stdout: string): string | undefined {
  const last = stdout.trim().split('\n').at(-1) ?? '';
  try {
    const response = JSON.parse(last) as unknown;
    if (typeof response === 'object' && response !== null && 'errorMessage' in response) {
      const { errorType, errorMessage } = response as {
        errorType?: unknown;
        errorMessage?: unknown;
      };
      const type = typeof errorType === 'string' ? errorType : 'Error';
      return `${type}: ${typeof errorMessage === 'string' ? errorMessage : JSON.stringify(errorMessage)}`;
    }
  } catch {
    // Not JSON: a handler returning a plain string, which is a success.
  }
  return undefined;
}
