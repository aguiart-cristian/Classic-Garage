/**
 * Minimal ambient declaration for `node:child_process` used in `tests/api-auth.test.ts`,
 * avoiding installing `@types/node`.
 */
declare module 'node:child_process' {
  export interface SpawnSyncOptions {
    input?: string;
    encoding?: 'utf8';
  }
  export interface SpawnSyncResult {
    status: number | null;
    stdout: string;
    stderr: string;
  }
  export function spawnSync(
    command: string,
    args: string[],
    options?: SpawnSyncOptions,
  ): SpawnSyncResult;
}
