import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync, execFileSync } from 'child_process';
import { renderCiWorkflow, scaffoldCiWorkflow } from '../lib/ci-template.js';
import { validateForPackage } from '../lib/packager.js';
import { writePlugin, queryFile, FixtureOptions } from './plugin-fixture.js';

const hasPython = spawnSync('python3', ['--version']).status === 0;
if (!hasPython) console.warn('python3 not installed: skipping CI check script tests');

/** The script exactly as the workflow runs it: pulled back out of the rendered YAML. */
function scriptFromYaml(yaml: string): string {
  const lines = yaml.split('\n');
  const start = lines.findIndex((l) => l.trim() === "python3 - <<'PY'");
  const end = lines.findIndex((l, i) => i > start && l.trim() === 'PY');
  return lines.slice(start + 1, end).map((l) => l.replace(/^ {10}/, '')).join('\n') + '\n';
}
const SCRIPT = scriptFromYaml(renderCiWorkflow('self-hosted'));

function repo(withSrc: boolean, opts: FixtureOptions = {}): { dir: string; root: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-'));
  const root = withSrc ? path.join(dir, 'src') : dir;
  fs.mkdirSync(root, { recursive: true });
  writePlugin(root, opts);
  return { dir, root };
}

function runCheck(dir: string, env: Record<string, string> = {}) {
  const r = spawnSync('python3', ['-'], {
    cwd: dir,
    input: SCRIPT,
    encoding: 'utf-8',
    env: { ...process.env, GITHUB_EVENT_NAME: '', ...env },
  });
  return { ok: r.status === 0, out: r.stdout + r.stderr };
}

const parityCases: Array<[string, FixtureOptions]> = [
  ['valid', {}],
  ['bad namespace', { namespace: 'http://example.com/wrong' }],
  ['long name', { name: 'x'.repeat(41) }],
  ['malformed named query', { queries: { 'bad.named_queries.xml': '<queries><query name="a"></queries>' } }],
  ['duplicate query name', {
    queries: { 'a.named_queries.xml': queryFile('dup'), 'b.named_queries.xml': queryFile('dup') },
  }],
];

describe.skipIf(!hasPython)('CHECK_SCRIPT', () => {
  for (const withSrc of [true, false]) {
    const layout = withSrc ? 'src' : 'flat';
    for (const [label, opts] of parityCases) {
      it(`matches validateForPackage: ${label} (${layout})`, () => {
        const { dir, root } = repo(withSrc, opts);
        const expected = validateForPackage(path.join(root, 'plugin.xml'), path.join(root, 'queries_root')).valid;
        const { ok, out } = runCheck(dir);
        expect(ok, out).toBe(expected);
        if (label === 'valid') expect(expected).toBe(true);
        else expect(out).toContain('::error');
      });
    }
  }

  it('fails when there is no plugin.xml', () => {
    expect(runCheck(fs.mkdtempSync(path.join(os.tmpdir(), 'ci-'))).ok).toBe(false);
  });

  it('requires an X.Y.Z version (stricter than the packager)', () => {
    const { dir } = repo(true, { version: '1.0' });
    const { ok, out } = runCheck(dir);
    expect(ok).toBe(false);
    expect(out).toContain('must be X.Y.Z');
  });

  it('fails on a malformed .xml in another package dir', () => {
    const { dir, root } = repo(true);
    fs.mkdirSync(path.join(root, 'permissions_root'));
    fs.writeFileSync(path.join(root, 'permissions_root', 'x.permission_mappings.xml'), '<a>');
    expect(runCheck(dir).ok).toBe(false);
  });

  describe('version vs tags on a pull request', () => {
    function tagged(version: string, tags: string[]) {
      const { dir } = repo(true, { version });
      const git = (...a: string[]) => execFileSync('git', a, { cwd: dir });
      git('init', '-q');
      git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
      for (const t of tags) git('tag', t);
      return runCheck(dir, { GITHUB_EVENT_NAME: 'pull_request' });
    }

    it('fails when the version is lower than the latest tag', () => {
      const { ok, out } = tagged('1.0.0', ['v1.2.0', 'v0.9.0']);
      expect(ok).toBe(false);
      expect(out).toContain('lower than the latest release v1.2.0');
    });

    it('only notices an already-released version', () => {
      const { ok, out } = tagged('1.2.0', ['v1.2.0']);
      expect(ok).toBe(true);
      expect(out).toContain('::notice::Version 1.2.0 is already released');
    });

    it('passes a new version', () => {
      expect(tagged('1.3.0', ['v1.2.0']).ok).toBe(true);
    });
  });
});

describe('renderCiWorkflow', () => {
  it('uses runsOn and names no branch or repo', () => {
    const yaml = renderCiWorkflow('ubuntu-latest');
    expect(yaml).toContain('runs-on: "ubuntu-latest"');
    expect(yaml).not.toMatch(/\bmain\b/);
    expect(yaml).not.toMatch(/tps-|ps-custom|tulsaschoolsdata/);
    expect(yaml).toContain('github.event.repository.default_branch');
  });
});

describe('scaffoldCiWorkflow', () => {
  function gitRepo(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scaf-'));
    execFileSync('git', ['init', '-q'], { cwd: dir });
    // Ignore the developer's global excludes file (which may ignore .github)
    execFileSync('git', ['config', 'core.excludesFile', os.devNull], { cwd: dir });
    return dir;
  }

  it('writes ci.yml and refuses to overwrite without force', () => {
    const dir = gitRepo();
    const { path: written, warnings } = scaffoldCiWorkflow(dir, 'self-hosted', false);
    expect(fs.readFileSync(written, 'utf-8')).toContain('runs-on: "self-hosted"');
    expect(warnings).toEqual([]);
    expect(() => scaffoldCiWorkflow(dir, 'self-hosted', false)).toThrow(/already exists/);
    expect(() => scaffoldCiWorkflow(dir, 'ubuntu-latest', true)).not.toThrow();
  });

  it('warns, without editing .gitignore, when .github is ignored', () => {
    const dir = gitRepo();
    const excludes = path.join(dir, 'global-ignore');
    fs.writeFileSync(excludes, '.github\n');
    execFileSync('git', ['config', 'core.excludesFile', excludes], { cwd: dir });
    const { warnings } = scaffoldCiWorkflow(dir, 'self-hosted', false);
    expect(warnings[0]).toMatch(/git-ignored .*Add "!\.github\/"/);
    expect(fs.existsSync(path.join(dir, '.gitignore'))).toBe(false);
  });

  it('points out ps-support leftovers without deleting them', () => {
    const dir = gitRepo();
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.writeFileSync(path.join(dir, 'scripts', 'github_release.py'), '');
    const { warnings } = scaffoldCiWorkflow(dir, 'self-hosted', false);
    expect(warnings).toEqual(["scripts/github_release.py isn't needed with release_plugin and can be removed."]);
    expect(fs.existsSync(path.join(dir, 'scripts', 'github_release.py'))).toBe(true);
  });
});
