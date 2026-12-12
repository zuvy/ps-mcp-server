import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { deleteLesson, getLesson, upsertLesson } from '../lib/lessons.js';
import { summarizeParams } from '../lib/logger.js';
import { psAdminWarning } from '../lib/ps-server.js';

describe('lesson ids cannot escape the lessons folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lessons-'));
  const lessonsDir = path.join(root, 'lessons');
  const outside = path.join(root, 'victim.json');
  fs.writeFileSync(outside, '{}');

  it('rejects a traversal id on delete, read and write', () => {
    expect(() => deleteLesson(lessonsDir, '../victim')).toThrow(/Invalid lesson id/);
    expect(() => getLesson(lessonsDir, '../victim')).toThrow(/Invalid lesson id/);
    expect(() =>
      upsertLesson(lessonsDir, { id: '../victim', title: 't', topic: 'general' as never, content: 'c', tags: [] }),
    ).toThrow(/Invalid lesson id/);
    expect(fs.existsSync(outside)).toBe(true);
  });

  it('still accepts normal ids', () => {
    const { lesson } = upsertLesson(lessonsDir, { title: 'My Lesson', topic: 'general' as never, content: 'c', tags: [] });
    expect(lesson.id).toBe('my-lesson');
    expect(getLesson(lessonsDir, 'my-lesson')?.title).toBe('My Lesson');
    expect(deleteLesson(lessonsDir, 'my-lesson')).toBe(true);
  });
});

describe('tool logging leaves out parameter values', () => {
  it('logs names and sizes, and the server name only', () => {
    const s = summarizeParams({
      sql: "SELECT * FROM students WHERE last_name = 'Smith'",
      binds: { studentId: 12345 },
      args: ['a', 'b'],
      limit: 10,
      server: 'psprod',
    });
    expect(s).not.toMatch(/Smith|12345|students/);
    expect(s).toContain('server=psprod');
    expect(s).toContain('sql=<');
    expect(s).toContain('binds=<1 keys>');
  });
});

describe('PS admin warning', () => {
  it('is returned once per server, and marks production', () => {
    const first = psAdminWarning('psprod');
    expect(first).toMatch(/^PRODUCTION:/);
    expect(first).toMatch(/full PowerSchool admin/);
    expect(psAdminWarning('psprod')).toBeUndefined();
    expect(psAdminWarning('pstest')).not.toMatch(/PRODUCTION/);
  });
});
