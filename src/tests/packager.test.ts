import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { defaultPackagePath, buildPluginZip } from '../lib/packager.js';

function makeRepo(name: string, withSrc: boolean): string {
  const repo = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pkg-')), name);
  const root = withSrc ? path.join(repo, 'src') : repo;
  const files = [
    'plugin.xml',
    'MessageKeys/x.US_en.properties',
    'pagecataloging/x.json',
    'queries_root/x.named_queries.xml',
    'permissions_root/x.permission_mappings.xml',
    'user_schema_root/u_x.xml',
    'web_root/admin/x.html',
    // should NOT be packaged
    'README.md',
    '.claude/notes.md',
    'node_modules/x/index.js',
  ];
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), 'x');
  }
  return repo;
}

describe('defaultPackagePath', () => {
  it('uses the repo name and puts dist beside src/ for src layouts', () => {
    const { distDir, zipPath } = defaultPackagePath('/w/ps-custom-pages/src', '0.50.1');
    expect(distDir).toBe('/w/ps-custom-pages/dist');
    expect(zipPath).toBe('/w/ps-custom-pages/dist/ps-custom-pages-v0.50.1.zip');
  });

  it('uses the repo name and puts dist in the repo root for flat layouts', () => {
    const { zipPath } = defaultPackagePath('/w/reg_by_site', '0.5.1');
    expect(zipPath).toBe('/w/reg_by_site/dist/reg_by_site-v0.5.1.zip');
  });

  it('honors PS_DIST_PATH for the output dir but keeps the repo name', () => {
    const old = process.env['PS_DIST_PATH'];
    process.env['PS_DIST_PATH'] = '/out';
    try {
      const { zipPath } = defaultPackagePath('/w/ps-custom-pages/src', '0.50.1');
      expect(zipPath).toBe('/out/ps-custom-pages-v0.50.1.zip');
    } finally {
      if (old === undefined) delete process.env['PS_DIST_PATH'];
      else process.env['PS_DIST_PATH'] = old;
    }
  });
});

describe('buildPluginZip', () => {
  for (const withSrc of [true, false]) {
    it(`packages only plugin dirs (${withSrc ? 'src' : 'flat'} layout)`, async () => {
      const repo = makeRepo('my-plugin', withSrc);
      const artifactsRoot = withSrc ? path.join(repo, 'src') : repo;
      const { zipPath } = defaultPackagePath(artifactsRoot, '1.2.3');
      await buildPluginZip(artifactsRoot, zipPath);

      expect(path.basename(zipPath)).toBe('my-plugin-v1.2.3.zip');
      const entries = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf-8' })
        .trim().split('\n').filter((e) => !e.endsWith('/')).sort();
      expect(entries).toEqual([
        'MessageKeys/x.US_en.properties',
        'pagecataloging/x.json',
        'permissions_root/x.permission_mappings.xml',
        'plugin.xml',
        'queries_root/x.named_queries.xml',
        'user_schema_root/u_x.xml',
        'web_root/admin/x.html',
      ]);
    });
  }
});
