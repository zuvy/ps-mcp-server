import fs from 'fs';
import path from 'path';
import { WorkspaceContext } from './workspace.js';
import { Runner, execRunner, repoRoot as gitRepoRoot, otherRepoError } from './git.js';
import { readPluginXml } from './plugin-xml.js';
import {
  validateForPackage,
  buildPluginZip,
  defaultPackagePath,
  knownArtifactDirs,
} from './packager.js';

export interface ReleaseCheck {
  check: string;
  status: 'ok' | 'error' | 'warning';
  detail?: string;
}

export interface ReleasePlan {
  ready: boolean;
  repoRoot?: string;
  nameWithOwner?: string;
  url?: string;
  defaultBranch?: string;
  head?: string;
  version?: string;
  tag?: string;
  zipPath?: string;
  latestTag?: string | null;
  /** none: create and push the tag. local: push the existing local tag. remote: already pushed, only create the release. */
  tagState?: 'none' | 'local' | 'remote';
  checks: ReleaseCheck[];
}

export interface ReleaseResult {
  releaseUrl: string;
  tag: string;
  zipPath: string;
  sizeBytes: number;
  fileCount: number;
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

function semverTuple(v: string): number[] | null {
  const m = v.match(SEMVER);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function compareSemver(a: number[], b: number[]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

function tryRun(run: Runner, cmd: string, args: string[], cwd: string): { out?: string; err?: string } {
  try {
    return { out: run(cmd, args, cwd) };
  } catch (e) {
    return { err: e instanceof Error ? e.message : String(e) };
  }
}

/** Is this repo-relative path part of the plugin package (plugin.xml or a known artifact dir)? */
function isPackagePath(relFile: string, relArtifacts: string): boolean {
  const prefix = relArtifacts ? relArtifacts + '/' : '';
  if (!relFile.startsWith(prefix)) return false;
  const inner = relFile.slice(prefix.length);
  return inner === 'plugin.xml' || knownArtifactDirs.some((d) => inner === d || inner.startsWith(d + '/'));
}

/**
 * Check whether the workspace's repo can be released, and work out what the
 * release would do. Collects every check result rather than stopping at the
 * first failure. Read-only except for `git fetch`.
 * `openDir` is where ps-mcp was started (the open repo); the plugin must be in that repo.
 */
export function planRelease(ws: WorkspaceContext, openDir: string, run: Runner = execRunner): ReleasePlan {
  const checks: ReleaseCheck[] = [];
  const plan: ReleasePlan = { ready: false, checks };
  const ok = (check: string, detail?: string) => checks.push({ check, status: 'ok', ...(detail ? { detail } : {}) });
  const fail = (check: string, detail: string) => checks.push({ check, status: 'error', detail });
  const warn = (check: string, detail: string) => checks.push({ check, status: 'warning', detail });
  const finish = () => {
    plan.ready = checks.every((c) => c.status !== 'error');
    return plan;
  };

  ok('workspace', ws.pluginXmlPath);

  // 2. Repo root must hold the workspace: plugin.xml at the root or in <root>/src
  let root: string;
  try {
    root = gitRepoRoot(ws.artifactsRoot, run);
  } catch (e) {
    fail('repo root', `Not a git repo: ${e instanceof Error ? e.message : e}`);
    return finish();
  }
  plan.repoRoot = root;
  const projectRoot = path.basename(ws.artifactsRoot) === 'src' ? path.dirname(ws.artifactsRoot) : ws.artifactsRoot;
  if (fs.realpathSync(projectRoot) !== fs.realpathSync(root)) {
    fail('repo root', `Workspace ${ws.artifactsRoot} is not at the root of git repo ${root} (or its src/). Check PS_PLUGIN_ROOT.`);
    return finish();
  }
  ok('repo root', root);
  const otherRepo = otherRepoError(root, openDir, run);
  if (otherRepo) {
    fail('open repo', otherRepo);
    return finish();
  }
  ok('open repo');
  const relArtifacts = path.relative(fs.realpathSync(root), fs.realpathSync(ws.artifactsRoot)).split(path.sep).join('/');

  // 3. gh installed and logged in
  const auth = tryRun(run, 'gh', ['auth', 'status'], root);
  if (auth.err) fail('gh auth', `gh is not installed or not logged in: ${auth.err}`);
  else ok('gh auth');

  // 4. GitHub repo and default branch
  const view = tryRun(run, 'gh', ['repo', 'view', '--json', 'nameWithOwner,defaultBranchRef,url'], root);
  if (view.out) {
    const info = JSON.parse(view.out) as { nameWithOwner: string; defaultBranchRef: { name: string }; url: string };
    plan.nameWithOwner = info.nameWithOwner;
    plan.url = info.url;
    plan.defaultBranch = info.defaultBranchRef?.name;
    ok('github repo', `${info.nameWithOwner} (default branch ${plan.defaultBranch})`);
  } else {
    fail('github repo', `gh repo view failed (is "origin" a GitHub remote you can access?): ${view.err}`);
  }

  // 5. Up to date with GitHub
  const fetch = tryRun(run, 'git', ['fetch', 'origin', '--tags', '--prune'], root);
  if (fetch.err) fail('fetch', `git fetch origin failed: ${fetch.err}`);
  else ok('fetch');

  const head = tryRun(run, 'git', ['rev-parse', 'HEAD'], root).out;
  plan.head = head;

  // 6. On the default branch / 8. matches origin
  if (plan.defaultBranch) {
    const branch = tryRun(run, 'git', ['rev-parse', '--abbrev-ref', 'HEAD'], root).out;
    if (branch === plan.defaultBranch) ok('branch', branch);
    else fail('branch', `On "${branch}", not the default branch "${plan.defaultBranch}".`);

    const remoteHead = tryRun(run, 'git', ['rev-parse', `origin/${plan.defaultBranch}`], root).out;
    if (head && head === remoteHead) ok('in sync with origin', head);
    else fail('in sync with origin', `HEAD ${head} differs from origin/${plan.defaultBranch} ${remoteHead}. Pull or push first.`);
  }

  // 7. Clean package files (other changes are warnings)
  const status = tryRun(run, 'git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], root);
  if (status.err) {
    fail('clean package files', status.err);
  } else {
    const entries = (status.out ?? '').split('\0').filter(Boolean);
    const dirty: string[] = [];
    const other: string[] = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;
      const file = e.slice(3);
      if (e[0] === 'R' || e[0] === 'C') i++; // skip the rename source
      (isPackagePath(file, relArtifacts) ? dirty : other).push(e.slice(0, 2).trim() + ' ' + file);
    }
    if (dirty.length) fail('clean package files', `Uncommitted or untracked plugin files: ${dirty.join(', ')}`);
    else ok('clean package files');
    if (other.length) warn('other changes', `Not in the plugin package, ignored by the release: ${other.join(', ')}`);
  }

  // 9. plugin.xml valid
  const validation = validateForPackage(ws.pluginXmlPath, ws.dirs.queriesRoot);
  if (validation.valid) ok('plugin.xml valid');
  else fail('plugin.xml valid', validation.errors.join('; '));

  // 10. Version is X.Y.Z
  let version: string | undefined;
  try {
    version = readPluginXml(ws.pluginXmlPath).version;
  } catch {
    // reported by validation
  }
  const current = version ? semverTuple(version) : null;
  if (!current) {
    fail('version', `Version "${version ?? ''}" must be X.Y.Z. Set it in a PR with bump_plugin_version.`);
    return finish();
  }
  ok('version', version);
  const tag = `v${version}`;
  plan.version = version;
  plan.tag = tag;
  plan.zipPath = defaultPackagePath(ws.artifactsRoot, version!).zipPath;

  // 11. Tag state
  const localTag = tryRun(run, 'git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}^{commit}`], root).out;
  const lsRemote = tryRun(run, 'git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`], root);
  const remoteLines = (lsRemote.out ?? '').split('\n').filter(Boolean).map((l) => l.split('\t'));
  const remoteTag = (remoteLines.find((l) => l[1]!.endsWith('^{}')) ?? remoteLines[0])?.[0];
  if (lsRemote.err) {
    fail('tag', `git ls-remote origin failed: ${lsRemote.err}`);
  } else if (remoteTag) {
    if (remoteTag === head) {
      plan.tagState = 'remote';
      ok('tag', `${tag} is already on GitHub at HEAD; the release will be created for it (resuming).`);
    } else {
      fail('tag', `${tag} already exists on GitHub at ${remoteTag}, not HEAD ${head}. Bump the version in a PR.`);
    }
  } else if (localTag) {
    if (localTag === head) {
      plan.tagState = 'local';
      ok('tag', `${tag} exists locally at HEAD and will be pushed.`);
    } else {
      fail('tag', `Local tag ${tag} points at ${localTag}, not HEAD ${head}. Delete it (git tag -d ${tag}) or bump the version.`);
    }
  } else {
    plan.tagState = 'none';
    ok('tag', `${tag} will be created at HEAD.`);
  }

  // 12. Newer than every other release tag
  const tags = (tryRun(run, 'git', ['tag', '-l', 'v*'], root).out ?? '').split('\n')
    .map((t) => t.trim())
    .filter((t) => t !== tag && semverTuple(t.slice(1)) && t.startsWith('v'));
  const latest = tags.sort((a, b) => compareSemver(semverTuple(b.slice(1))!, semverTuple(a.slice(1))!))[0] ?? null;
  plan.latestTag = latest;
  if (latest && compareSemver(current, semverTuple(latest.slice(1))!) <= 0) {
    fail('newer than releases', `${tag} is not newer than ${latest}. Bump the version in a PR.`);
  } else {
    ok('newer than releases', latest ? `latest is ${latest}` : 'no earlier releases');
  }

  // 13. No release for this tag yet
  const rel = tryRun(run, 'gh', ['release', 'view', tag, '--json', 'url'], root);
  if (rel.out) fail('no existing release', `A release for ${tag} already exists: ${rel.out}`);
  else if (rel.err && /not found/i.test(rel.err)) ok('no existing release');
  else fail('no existing release', `gh release view failed: ${rel.err}`);

  return finish();
}

/**
 * Package, tag, push the tag and create the GitHub release for a ready plan.
 * Holds <repoRoot>/.git/ps-mcp-release.lock while it runs.
 */
export async function executeRelease(
  ws: WorkspaceContext,
  plan: ReleasePlan,
  run: Runner = execRunner,
): Promise<ReleaseResult> {
  if (!plan.ready || !plan.repoRoot || !plan.tag || !plan.zipPath || !plan.head || !plan.tagState) {
    throw new Error('Release plan is not ready; run a dry run and fix the errors first.');
  }
  const root = plan.repoRoot;
  const { tag, zipPath, head } = plan;

  const lockPath = path.join(run('git', ['rev-parse', '--absolute-git-dir'], root), 'ps-mcp-release.lock');
  let lock: number;
  try {
    lock = fs.openSync(lockPath, 'wx');
  } catch {
    throw new Error(`Another release is running in this repo. If none is, a previous one crashed: delete ${lockPath}.`);
  }

  try {
    // 1. Always rebuild the zip from the checked (clean) HEAD
    fs.rmSync(zipPath, { force: true });
    const pkg = await buildPluginZip(ws.artifactsRoot, zipPath);

    // 2. Check the zip
    const entries = run('unzip', ['-Z1', zipPath], root).split('\n');
    if (!entries.includes('plugin.xml')) throw new Error(`${zipPath} has no plugin.xml at its root.`);
    if (!entries.some((e) => knownArtifactDirs.some((d) => e.startsWith(d + '/')))) {
      throw new Error(`${zipPath} has no files under ${knownArtifactDirs.join(', ')}.`);
    }

    // 3. Tag and push
    if (plan.tagState === 'none') run('git', ['tag', '-a', tag, '-m', tag, head], root);
    if (plan.tagState !== 'remote') run('git', ['push', 'origin', `refs/tags/${tag}`], root);

    // 4. Create the release
    const out = run('gh', ['release', 'create', tag, zipPath, '--title', tag, '--generate-notes', '--verify-tag'], root);
    const releaseUrl = out.split('\n').filter(Boolean).pop() ?? '';

    return { releaseUrl, tag, zipPath, sizeBytes: pkg.sizeBytes, fileCount: pkg.fileCount };
  } finally {
    fs.closeSync(lock);
    fs.rmSync(lockPath, { force: true });
  }
}
