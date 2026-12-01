import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { Runner, execRunner } from '../lib/git.js';
import { planRelease, executeRelease, ReleasePlan } from '../lib/release.js';
import { detectWorkspace, WorkspaceContext } from '../lib/workspace.js';
import { writePlugin } from './plugin-fixture.js';

beforeAll(() => {
  // Isolate from the developer's git config (signing, hooks, default branch).
  const cfg = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gitcfg-')), 'config');
  fs.writeFileSync(cfg, '[user]\n\tname = Test\n\temail = t@example.com\n');
  process.env['GIT_CONFIG_GLOBAL'] = cfg;
  process.env['GIT_CONFIG_NOSYSTEM'] = '1';
  delete process.env['PS_PLUGIN_ROOT'];
  delete process.env['PS_DIST_PATH'];
});

interface Fixture {
  remote: string;
  repo: string;
  ws: WorkspaceContext;
  git: (...args: string[]) => string;
}

/** A bare "GitHub" remote with default branch trunk, cloned into a working repo with a committed plugin. */
function fixture(opts: { withSrc?: boolean; version?: string } = {}): Fixture {
  const { withSrc = true, version = '1.0.0' } = opts;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-'));
  const remote = path.join(base, 'remote.git');
  const repo = path.join(base, 'my-plugin');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'trunk', remote]);
  execFileSync('git', ['clone', '-q', remote, repo], { stdio: 'ignore' });
  const git = (...args: string[]) => execRunner('git', args, repo);
  git('checkout', '-q', '-b', 'trunk');
  const root = withSrc ? path.join(repo, 'src') : repo;
  fs.mkdirSync(root, { recursive: true });
  writePlugin(root, { version });
  fs.writeFileSync(path.join(repo, '.gitignore'), '/dist\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  git('push', '-q', '-u', 'origin', 'trunk');
  const ws = detectWorkspace([repo])!;
  return { remote, repo, ws, git };
}

interface FakeGh {
  run: Runner;
  calls: string[][];
  release: 'notfound' | 'exists';
}

function fakeGh(): FakeGh {
  const fake: FakeGh = { calls: [], release: 'notfound', run: () => '' };
  fake.run = (cmd, args, cwd) => {
    if (cmd !== 'gh') return execRunner(cmd, args, cwd);
    fake.calls.push(args);
    const sub = args.slice(0, 2).join(' ');
    if (sub === 'auth status') return 'Logged in';
    if (sub === 'repo view') {
      return JSON.stringify({ nameWithOwner: 'org/my-plugin', defaultBranchRef: { name: 'trunk' }, url: 'https://github.com/org/my-plugin' });
    }
    if (sub === 'release view') {
      if (fake.release === 'exists') return '{"url":"https://github.com/org/my-plugin/releases/tag/x"}';
      throw new Error('gh release view failed: release not found');
    }
    if (sub === 'release create') return `https://github.com/org/my-plugin/releases/tag/${args[2]}`;
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  return fake;
}

function errorsOf(plan: ReleasePlan): string[] {
  return plan.checks.filter((c) => c.status === 'error').map((c) => c.check);
}

function commitVersion(f: Fixture, version: string) {
  writePlugin(f.ws.artifactsRoot, { version });
  f.git('commit', '-q', '-am', `v${version}`);
  f.git('push', '-q', 'origin', 'trunk');
}

describe('planRelease', () => {
  for (const withSrc of [true, false]) {
    it(`is ready and changes nothing (${withSrc ? 'src' : 'flat'} layout)`, () => {
      const f = fixture({ withSrc });
      const gh = fakeGh();
      const plan = planRelease(f.ws, f.repo, gh.run);
      expect(errorsOf(plan)).toEqual([]);
      expect(plan.ready).toBe(true);
      expect(plan).toMatchObject({
        nameWithOwner: 'org/my-plugin',
        defaultBranch: 'trunk',
        version: '1.0.0',
        tag: 'v1.0.0',
        tagState: 'none',
        latestTag: null,
      });
      expect(path.basename(plan.zipPath!)).toBe('remote-v1.0.0.zip');
      expect(execRunner('git', ['tag', '-l'], f.remote)).toBe('');
      expect(gh.calls.some((c) => c[1] === 'create')).toBe(false);
    });
  }

  it('fails off the default branch', () => {
    const f = fixture();
    f.git('checkout', '-q', '-b', 'feature');
    expect(errorsOf(planRelease(f.ws, f.repo, fakeGh().run))).toContain('branch');
  });

  it('fails on uncommitted or untracked plugin files, but only warns about other files', () => {
    const f = fixture();
    fs.writeFileSync(path.join(f.repo, 'NOTES.md'), 'x');
    let plan = planRelease(f.ws, f.repo, fakeGh().run);
    expect(plan.ready).toBe(true);
    expect(plan.checks.find((c) => c.check === 'other changes')?.status).toBe('warning');

    fs.writeFileSync(path.join(f.ws.artifactsRoot, 'web_root', 'new.html'), 'x');
    plan = planRelease(f.ws, f.repo, fakeGh().run);
    expect(errorsOf(plan)).toEqual(['clean package files']);
  });

  it('fails with local commits not pushed', () => {
    const f = fixture();
    f.git('commit', '-q', '--allow-empty', '-m', 'local');
    expect(errorsOf(planRelease(f.ws, f.repo, fakeGh().run))).toContain('in sync with origin');
  });

  it('fails on an invalid plugin.xml', () => {
    const f = fixture();
    writePlugin(f.ws.artifactsRoot, { name: 'x'.repeat(41) });
    f.git('commit', '-q', '-am', 'long name');
    f.git('push', '-q', 'origin', 'trunk');
    expect(errorsOf(planRelease(f.ws, f.repo, fakeGh().run))).toEqual(['plugin.xml valid']);
  });

  it('fails on a version that is not X.Y.Z', () => {
    const f = fixture();
    commitVersion(f, '1.0');
    expect(errorsOf(planRelease(f.ws, f.repo, fakeGh().run))).toEqual(['version']);
  });

  it('fails when the tag exists at another commit', () => {
    const f = fixture();
    f.git('tag', 'v1.0.0');
    f.git('push', '-q', 'origin', 'v1.0.0');
    f.git('commit', '-q', '--allow-empty', '-m', 'later');
    f.git('push', '-q', 'origin', 'trunk');
    expect(errorsOf(planRelease(f.ws, f.repo, fakeGh().run))).toEqual(['tag']);
  });

  it('fails when the version is lower than an existing tag', () => {
    const f = fixture();
    f.git('tag', 'v2.0.0');
    f.git('push', '-q', 'origin', 'v2.0.0');
    const plan = planRelease(f.ws, f.repo, fakeGh().run);
    expect(errorsOf(plan)).toEqual(['newer than releases']);
    expect(plan.latestTag).toBe('v2.0.0');
  });

  it('fails when a release already exists', () => {
    const f = fixture();
    const gh = fakeGh();
    gh.release = 'exists';
    expect(errorsOf(planRelease(f.ws, f.repo, gh.run))).toEqual(['no existing release']);
  });

  it('collects several failures in one dry run', () => {
    const f = fixture();
    f.git('checkout', '-q', '-b', 'feature');
    fs.writeFileSync(path.join(f.ws.artifactsRoot, 'plugin.xml'), '<plugin name="x" version="1.0">');
    expect(errorsOf(planRelease(f.ws, f.repo, fakeGh().run))).toEqual(
      expect.arrayContaining(['branch', 'clean package files', 'plugin.xml valid']),
    );
  });

  it('refuses a plugin in a different repo than the open one', () => {
    const f = fixture();
    const other = fixture();
    const plan = planRelease(other.ws, f.repo, fakeGh().run);
    expect(errorsOf(plan)).toEqual(['open repo']);
    expect(plan.checks.find((c) => c.check === 'open repo')?.detail).toContain(other.repo);
  });

  it('allows an open folder that is not in any git repo', () => {
    const f = fixture();
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'plain-'));
    expect(planRelease(f.ws, plain, fakeGh().run).ready).toBe(true);
  });

  it('refuses a workspace that is not at the repo root', () => {
    const f = fixture();
    const nested = path.join(f.repo, 'plugins', 'inner');
    fs.mkdirSync(nested, { recursive: true });
    writePlugin(nested);
    const plan = planRelease(detectWorkspace([nested])!, f.repo, fakeGh().run);
    expect(errorsOf(plan)).toEqual(['repo root']);
  });
});

describe('executeRelease', () => {
  it('packages, pushes the tag at HEAD and creates the release', async () => {
    const f = fixture();
    commitVersion(f, '1.1.0');
    const gh = fakeGh();
    const plan = planRelease(f.ws, f.repo, gh.run);
    expect(errorsOf(plan)).toEqual([]);

    const result = await executeRelease(f.ws, plan, gh.run);

    const head = f.git('rev-parse', 'HEAD');
    expect(execRunner('git', ['rev-parse', 'v1.1.0^{commit}'], f.remote)).toBe(head);
    const create = gh.calls.find((c) => c[1] === 'create')!;
    expect(create).toEqual(['release', 'create', 'v1.1.0', plan.zipPath, '--title', 'v1.1.0', '--generate-notes', '--verify-tag']);
    expect(result.releaseUrl).toBe('https://github.com/org/my-plugin/releases/tag/v1.1.0');
    const entries = execRunner('unzip', ['-Z1', result.zipPath], f.repo).split('\n');
    expect(entries).toContain('plugin.xml');
    expect(fs.existsSync(path.join(f.repo, '.git', 'ps-mcp-release.lock'))).toBe(false);
  });

  it('resumes when the tag is on GitHub at HEAD but there is no release', async () => {
    const f = fixture();
    f.git('tag', '-a', 'v1.0.0', '-m', 'v1.0.0');
    f.git('push', '-q', 'origin', 'v1.0.0');
    const gh = fakeGh();
    const plan = planRelease(f.ws, f.repo, gh.run);
    expect(plan.tagState).toBe('remote');
    expect(plan.ready).toBe(true);

    await executeRelease(f.ws, plan, gh.run);
    expect(gh.calls.filter((c) => c[1] === 'create')).toHaveLength(1);
  });

  it('pushes an existing local tag at HEAD', async () => {
    const f = fixture();
    f.git('tag', '-a', 'v1.0.0', '-m', 'v1.0.0');
    const gh = fakeGh();
    const plan = planRelease(f.ws, f.repo, gh.run);
    expect(plan.tagState).toBe('local');
    await executeRelease(f.ws, plan, gh.run);
    expect(execRunner('git', ['ls-remote', '--tags', 'origin'], f.repo)).toContain('refs/tags/v1.0.0');
  });

  it('refuses while the lock exists', async () => {
    const f = fixture();
    const gh = fakeGh();
    const plan = planRelease(f.ws, f.repo, gh.run);
    fs.writeFileSync(path.join(f.repo, '.git', 'ps-mcp-release.lock'), '');
    await expect(executeRelease(f.ws, plan, gh.run)).rejects.toThrow(/Another release is running/);
    expect(gh.calls.some((c) => c[1] === 'create')).toBe(false);
  });

  it('refuses a plan that is not ready', async () => {
    const f = fixture();
    f.git('checkout', '-q', '-b', 'feature');
    const plan = planRelease(f.ws, f.repo, fakeGh().run);
    await expect(executeRelease(f.ws, plan, fakeGh().run)).rejects.toThrow(/not ready/);
  });
});
