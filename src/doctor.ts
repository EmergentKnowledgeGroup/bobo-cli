import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.js';

export type DoctorStatus = 'pass' | 'warn' | 'fail';

export interface DoctorCheck {
  id: string;
  label: string;
  status: DoctorStatus;
  detail: string;
  required: boolean;
}

export interface DoctorReport {
  ok: boolean;
  checks: DoctorCheck[];
}

export interface DoctorInput {
  config: Config;
  cwd: string;
  nodeVersion?: string;
  commandRunner?: (command: string, args: string[]) => string;
  fileSystem?: {
    exists(path: string): boolean;
    canRead(path: string): boolean;
    canWrite(path: string): boolean;
    canCreateFile(path: string): boolean;
  };
}

const REQUIRED_COMMANDS = [
  { id: 'node', label: 'Node.js', command: 'node', args: ['--version'] },
  { id: 'npm', label: 'npm', command: 'npm', args: ['--version'] },
  { id: 'git', label: 'Git', command: 'git', args: ['--version'] },
];

const OPTIONAL_COMMANDS = [
  { id: 'python', label: 'Python', command: 'python', args: ['--version'] },
  { id: 'ffmpeg', label: 'ffmpeg', command: 'ffmpeg', args: ['-version'] },
];

export function runDoctor(input: DoctorInput): DoctorReport {
  const checks: DoctorCheck[] = [];
  const config = input.config;
  const nodeVersion = input.nodeVersion ?? process.versions.node;
  const runner = input.commandRunner ?? runCommand;
  const fileSystem = input.fileSystem ?? realFileSystem;

  checks.push(checkNodeVersion(nodeVersion));
  for (const command of REQUIRED_COMMANDS) {
    checks.push(checkCommand(command.id, command.label, command.command, command.args, true, runner));
  }
  for (const command of OPTIONAL_COMMANDS) {
    checks.push(checkCommand(command.id, command.label, command.command, command.args, false, runner));
  }

  checks.push(checkApiKey(config.apiKey));
  checks.push(checkModel(config.model));
  checks.push(checkBaseUrl(config.baseUrl));
  checks.push(checkKnowledgeDir(config.knowledgeDir, fileSystem));
  checks.push(checkWorkspace(input.cwd, fileSystem));

  return {
    ok: !checks.some(check => check.required && check.status === 'fail'),
    checks,
  };
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines = ['Bobo Doctor - Environment Check', ''];
  for (const check of report.checks) {
    const icon = check.status === 'pass' ? 'PASS' : check.status === 'warn' ? 'WARN' : 'FAIL';
    lines.push(`${icon.padEnd(4)} ${check.label.padEnd(16)} ${check.detail}`);
  }
  lines.push('');
  lines.push(report.ok ? 'Result: ready' : 'Result: required checks failed');
  return lines.join('\n');
}

function checkNodeVersion(version: string): DoctorCheck {
  const major = Number.parseInt(version.replace(/^v/, '').split('.')[0] ?? '0', 10);
  if (Number.isFinite(major) && major >= 18) {
    return pass('node-version', 'Node version', `supported (${sanitizeVersion(version)})`, true);
  }
  return fail('node-version', 'Node version', `unsupported (${sanitizeVersion(version)}); use Node.js 18 or newer`, true);
}

function checkCommand(
  id: string,
  label: string,
  command: string,
  args: string[],
  required: boolean,
  runner: (command: string, args: string[]) => string,
): DoctorCheck {
  try {
    const output = runner(command, args).trim().split(/\r?\n/)[0] ?? '';
    return pass(id, label, output ? `available (${sanitizeCommandOutput(output)})` : 'available', required);
  } catch (_) {
    return required
      ? fail(id, label, 'missing from PATH', true)
      : warn(id, label, 'not found; optional integration may be unavailable', false);
  }
}

function checkApiKey(apiKey: string): DoctorCheck {
  if (apiKey && apiKey.trim().length >= 8) {
    return pass('api-key', 'Provider key', 'configured (value hidden)', true);
  }
  return fail('api-key', 'Provider key', 'missing; run bobo config set apiKey <key>', true);
}

function checkModel(model: string): DoctorCheck {
  if (model && model.trim().length > 0) {
    return pass('model', 'Model', `configured (${sanitizeToken(model)})`, true);
  }
  return fail('model', 'Model', 'missing from config', true);
}

function checkBaseUrl(baseUrl: string): DoctorCheck {
  try {
    const url = new URL(baseUrl);
    if (!['http:', 'https:'].includes(url.protocol)) {
      return fail('base-url', 'Base URL', 'must use http or https', true);
    }
    return pass('base-url', 'Base URL', `${url.protocol}//${url.hostname}${url.pathname.endsWith('/v1') ? '/v1' : ''}`, true);
  } catch (_) {
    return fail('base-url', 'Base URL', 'invalid URL', true);
  }
}

function checkKnowledgeDir(path: string, fileSystem: DoctorInput['fileSystem']): DoctorCheck {
  if (!path || !path.trim()) {
    return fail('knowledge-dir', 'Knowledge dir', 'missing from config', true);
  }
  if (!fileSystem?.exists(path)) {
    return warn('knowledge-dir', 'Knowledge dir', 'not created yet; run bobo init', false);
  }
  if (!fileSystem.canRead(path)) {
    return fail('knowledge-dir', 'Knowledge dir', 'exists but is not readable', true);
  }
  return pass('knowledge-dir', 'Knowledge dir', 'readable', true);
}

function checkWorkspace(cwd: string, fileSystem: DoctorInput['fileSystem']): DoctorCheck {
  if (!cwd || !fileSystem?.exists(cwd)) {
    return fail('workspace', 'Workspace', 'current workspace is unavailable', true);
  }
  if (!fileSystem.canRead(cwd)) {
    return fail('workspace', 'Workspace', 'current workspace is not readable', true);
  }
  if (!fileSystem.canWrite(cwd) || !fileSystem.canCreateFile(cwd)) {
    return fail('workspace', 'Workspace', 'current workspace is not writable', true);
  }
  return pass('workspace', 'Workspace', 'readable and writable', true);
}

function runCommand(command: string, args: string[]): string {
  const candidates = process.platform === 'win32' ? [command, `${command}.cmd`] : [command];
  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      return execFileSync(candidate, args, {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 5000,
      });
    } catch (error) {
      lastError = error;
    }
  }
  if (process.platform === 'win32') {
    try {
      return execFileSync(command, args, {
        encoding: 'utf-8',
        shell: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 5000,
      });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

const realFileSystem = {
  exists: existsSync,
  canRead(path: string): boolean {
    try {
      accessSync(path, constants.R_OK);
      return true;
    } catch (_) {
      return false;
    }
  },
  canWrite(path: string): boolean {
    try {
      accessSync(path, constants.W_OK);
      return true;
    } catch (_) {
      return false;
    }
  },
  canCreateFile(path: string): boolean {
    const probeDir = join(path, '.bobo-doctor-probe');
    const probeFile = join(probeDir, 'write-check.tmp');
    try {
      mkdirSync(probeDir, { recursive: true });
      writeFileSync(probeFile, 'ok\n');
      rmSync(probeDir, { recursive: true, force: true });
      return true;
    } catch (_) {
      return false;
    }
  },
};

function pass(id: string, label: string, detail: string, required: boolean): DoctorCheck {
  return { id, label, detail, required, status: 'pass' };
}

function warn(id: string, label: string, detail: string, required: boolean): DoctorCheck {
  return { id, label, detail, required, status: 'warn' };
}

function fail(id: string, label: string, detail: string, required: boolean): DoctorCheck {
  return { id, label, detail, required, status: 'fail' };
}

function sanitizeCommandOutput(output: string): string {
  return output.replace(/[A-Za-z]:\\[^\s]+/g, '<path>').replace(/\/[^\s]+/g, '<path>').slice(0, 80);
}

function sanitizeVersion(version: string): string {
  return version.replace(/[^0-9.v-]/g, '').slice(0, 24);
}

function sanitizeToken(value: string): string {
  return value.replace(/[^A-Za-z0-9._:/-]/g, '').slice(0, 80);
}
