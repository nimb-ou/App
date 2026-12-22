// What the repository says right now. Every git call is read-only and tolerates "not a git repo".

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export function git(cwd: string, ...args: string[]): string {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024 }).replace(/\n$/, '');
  } catch {
    return '';
  }
}

export interface RepoState {
  root: string;
  isGit: boolean;
  branch: string; // empty when detached or not a repo
  head: string;
  subject: string;
  upstream: string;
  ahead: number;
  dirty: { status: string; path: string }[]; // paths relative to root
  commits: { hash: string; subject: string }[]; // on HEAD since the session started, newest first
  committedFiles: string[];
}

export function repoState(cwd: string, sinceMs: number): RepoState {
  const root = git(cwd, 'rev-parse', '--show-toplevel') || cwd;
  const isGit = git(cwd, 'rev-parse', '--is-inside-work-tree') === 'true';
  const s: RepoState = { root, isGit, branch: '', head: '', subject: '', upstream: '', ahead: 0, dirty: [], commits: [], committedFiles: [] };
  if (!isGit) return s;
  s.branch = git(root, 'symbolic-ref', '--short', '-q', 'HEAD');
  [s.head, s.subject] = [git(root, 'rev-parse', 'HEAD'), git(root, 'log', '-1', '--format=%s')];
  s.upstream = git(root, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}');
  if (s.upstream) s.ahead = Number(git(root, 'rev-list', '--count', '@{upstream}..HEAD')) || 0;
  const parts = git(root, 'status', '--porcelain=v1', '-z', '--untracked-files=all').split('\0').filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const status = parts[i].slice(0, 2);
    const path = parts[i].slice(3);
    if (/[RC]/.test(status)) i++; // -z puts the old name in the next field
    if (!path.startsWith('.handoff/')) s.dirty.push({ status: status.trim(), path });
  }
  if (sinceMs && s.head) {
    const since = `--since=${new Date(sinceMs).toISOString()}`;
    s.commits = git(root, 'log', since, '--format=%h%x09%s')
      .split('\n')
      .filter(Boolean)
      .map((l) => ({ hash: l.split('\t')[0], subject: l.split('\t').slice(1).join('\t') }));
    s.committedFiles = [...new Set(git(root, 'log', since, '--name-only', '--format=').split('\n').filter(Boolean))];
  }
  return s;
}

/** Short content hash, or null when the file is not there. */
export function fileHash(path: string): string | null {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 12);
  } catch {
    return null;
  }
}

export function mtime(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

export const rel = (root: string, path: string): string => (relative(root, path).startsWith('..') ? path : relative(root, path) || '.');
export const abs = (root: string, path: string): string => (path.startsWith('/') || /^[A-Za-z]:/.test(path) ? path : join(root, path));
