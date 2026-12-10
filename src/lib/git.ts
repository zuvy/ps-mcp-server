import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

/**
 * Runs a command (never through a shell) and returns stdout without trailing
 * whitespace (leading whitespace is kept: git status lines start with it).
 * Throws on non-zero exit with stderr in the message.
 */
export type Runner = (cmd: string, args: string[], cwd: string) => string;

export const execRunner: Runner = (cmd, args, cwd) => {
  try {
    return execFileSync(cmd, args, {
      cwd,
      encoding: 'utf-8',
      timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trimEnd();
  } catch (err) {
    const e = err as { stderr?: string; message: string };
    const detail = (e.stderr ?? '').toString().trim() || e.message;
    throw new Error(`${cmd} ${args.join(' ')} failed: ${detail}`);
  }
};

/** Absolute path of the git repo containing `dir`. Throws if not in a repo. */
export function repoRoot(dir: string, run: Runner = execRunner): string {
  return path.resolve(run('git', ['rev-parse', '--show-toplevel'], dir));
}

/**
 * The repo's name from the `origin` remote URL (last path part, without .git).
 * Falls back to the folder name when there is no git repo, no origin, or
 * projectRoot is not itself the repo root (e.g. a plain folder nested in another repo).
 */
export function repoName(projectRoot: string, run: Runner = execRunner): string {
  try {
    if (fs.realpathSync(repoRoot(projectRoot, run)) !== fs.realpathSync(projectRoot)) {
      return path.basename(projectRoot);
    }
    const url = run('git', ['remote', 'get-url', 'origin'], projectRoot);
    const name = url.replace(/\/+$/, '').split(/[/:]/).pop()?.replace(/\.git$/, '');
    if (name) return name;
  } catch {
    // no git or no origin
  }
  return path.basename(projectRoot);
}
