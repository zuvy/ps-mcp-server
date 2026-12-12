import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ZodRawShape } from 'zod';

/** Write a timestamped line to stderr. Never throws. */
export function log(level: 'INFO' | 'WARN' | 'ERROR', message: string): void {
  try {
    const ts = new Date().toISOString();
    process.stderr.write(`[ps-mcp] ${ts} ${level} ${message}\n`);
  } catch {
    // Logging must never crash the server
  }
}

/**
 * Summarise tool params for logging without their values: SQL, binds and
 * args can hold student or staff data, and MCP clients keep stderr on disk.
 * Only the target server name is logged as-is.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function summarizeParams(params: any): string {
  if (!params || typeof params !== 'object') return '{}';
  const parts = Object.entries(params).map(([k, v]) => {
    if (k === 'server' && typeof v === 'string') return `${k}=${v}`;
    if (typeof v === 'string') return `${k}=<${v.length} chars>`;
    if (Array.isArray(v)) return `${k}=<${v.length} items>`;
    if (v && typeof v === 'object') return `${k}=<${Object.keys(v).length} keys>`;
    return `${k}=<${typeof v}>`;
  });
  return `{${parts.join(', ')}}`;
}

/**
 * Drop-in replacement for server.tool() that logs every invocation.
 *
 * Logs:
 *   → tool:<name> called  (with param names and sizes only, see summarizeParams)
 *   ✓ tool:<name> ok      (with elapsed ms)
 *   ✗ tool:<name> error   (with error message and elapsed ms)
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function loggedTool<T extends ZodRawShape>(
  server: McpServer,
  name: string,
  description: string,
  schema: T,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handler: (params: any) => Promise<any>,
): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  server.tool(name, description, schema, (async (params: any) => {
    const start = Date.now();
    log('INFO', `tool:${name} called params=${summarizeParams(params)}`);
    try {
      const result = await handler(params);
      const ms = Date.now() - start;
      const isError = result?.isError === true;
      if (isError) {
        log('WARN', `tool:${name} returned error result (${ms}ms)`);
      } else {
        log('INFO', `tool:${name} ok (${ms}ms)`);
      }
      return result;
    } catch (err) {
      const ms = Date.now() - start;
      log('ERROR', `tool:${name} threw ${err} (${ms}ms)`);
      throw err;
    }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }) as any);
}
