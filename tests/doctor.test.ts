import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../src/config.js';
import { formatDoctorReport, runDoctor } from '../src/doctor.js';

function fixture(name: string): Config {
  return JSON.parse(readFileSync(join(process.cwd(), 'tests', 'fixtures', 'doctor', name), 'utf-8')) as Config;
}

function mockFs(existing: string[], writable = true) {
  return {
    exists: (path: string) => existing.includes(path),
    canRead: (path: string) => existing.includes(path),
    canWrite: () => writable,
    canCreateFile: () => writable,
  };
}

describe('doctor checks', () => {
  it('passes with supported runtime, configured provider, and writable workspace', () => {
    const report = runDoctor({
      config: fixture('good-config.json'),
      cwd: '/fixture/workspace',
      nodeVersion: '20.11.1',
      commandRunner: command => command === 'git' ? 'git version 2.50.0' : 'v20.11.1',
      fileSystem: mockFs(['/fixture/knowledge', '/fixture/workspace']),
    });

    expect(report.ok).toBe(true);
    expect(report.checks.find(check => check.id === 'api-key')?.detail).toBe('configured (value hidden)');
    expect(formatDoctorReport(report)).toContain('Result: ready');
  });

  it('fails required checks without leaking local paths or keys', () => {
    const report = runDoctor({
      config: fixture('bad-config.json'),
      cwd: '/private/customer/workspace',
      nodeVersion: '16.20.0',
      commandRunner: command => {
        if (command === 'node') return 'v16.20.0';
        throw new Error('missing');
      },
      fileSystem: mockFs([], false),
    });
    const output = formatDoctorReport(report);

    expect(report.ok).toBe(false);
    expect(output).toContain('unsupported (16.20.0)');
    expect(output).toContain('Provider key');
    expect(output).not.toContain('/private/customer/workspace');
    expect(output).not.toContain('sk-test-hidden');
  });
});
