import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { repoRoot, repoName } from '../lib/git.js';
import { defaultPackagePath } from '../lib/packager.js';

function gitRepo(folder: string, origin?: string): string {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'git-')), folder);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  if (origin) execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: dir });
  return dir;
}

describe('repoRoot', () => {
  it('finds the repo root from a subfolder', () => {
    const dir = gitRepo('r');
    expect(fs.realpathSync(repoRoot(path.join(dir, 'src')))).toBe(fs.realpathSync(dir));
  });

  it('throws outside a git repo', () => {
    expect(() => repoRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'nogit-')))).toThrow();
  });
});

describe('repoName', () => {
  it('uses the ssh origin name, not the folder name', () => {
    expect(repoName(gitRepo('other-name', 'git@github.com:org/real-name.git'))).toBe('real-name');
  });

  it('handles https origins without .git', () => {
    expect(repoName(gitRepo('other-name', 'https://github.com/org/real-name'))).toBe('real-name');
  });

  it('falls back to the folder name with no origin', () => {
    expect(repoName(gitRepo('folder-name'))).toBe('folder-name');
  });

  it('falls back to the folder name with no git', () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nogit-')), 'plain');
    fs.mkdirSync(dir);
    expect(repoName(dir)).toBe('plain');
  });
});

describe('defaultPackagePath with git', () => {
  it('names the zip after the origin repo', () => {
    const dir = gitRepo('other-name', 'git@github.com:org/real-name.git');
    const { zipPath } = defaultPackagePath(path.join(dir, 'src'), '1.0.0');
    expect(path.basename(zipPath)).toBe('real-name-v1.0.0.zip');
  });
});
