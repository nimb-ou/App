// Compares a brief's snapshot with the repository as it is now.

import { join } from 'node:path';
import { SNAPSHOT_RE, type Snapshot } from './brief.ts';
import { fileHash, git, repoState } from './repo.ts';

export interface Drift {
  ok: boolean;
  lines: string[];
}

export function readSnapshot(markdown: string): Snapshot {
  const m = markdown.match(SNAPSHOT_RE);
  if (!m) throw new Error('This file has no handoff snapshot, so there is nothing to compare. Was it written by this skill?');
  return JSON.parse(m[1]) as Snapshot;
}

export function drift(snap: Snapshot, cwd: string): Drift {
  const repo = repoState(cwd, 0);
  const lines: string[] = [];
  if (snap.head && repo.head !== snap.head) {
    const known = git(repo.root, 'cat-file', '-t', snap.head) === 'commit';
    const after = known ? git(repo.root, 'log', '--format=%h %s', `${snap.head}..HEAD`).split('\n').filter(Boolean) : [];
    if (!known) lines.push(`Commit ${snap.head.slice(0, 7)} from the handoff is not in this clone. Fetch or pull first; the work may never have been pushed.`);
    else if (after.length) lines.push(`${after.length} newer commit(s) since the handoff: ${after.slice(0, 5).join(' · ')}${after.length > 5 ? ' · …' : ''}`);
    else lines.push(`HEAD moved from ${snap.head.slice(0, 7)} to ${repo.head.slice(0, 7) || 'nothing'}, which does not contain the handoff's commit.`);
  }
  if (snap.branch && repo.branch !== snap.branch) lines.push(`You are on ${repo.branch || 'a detached HEAD'}; the handoff was written on ${snap.branch}.`);
  const changed: string[] = [];
  const missing: string[] = [];
  const back: string[] = [];
  for (const [path, hash] of Object.entries(snap.files)) {
    const now = fileHash(join(repo.root, path));
    if (now === hash) continue;
    (now === null ? missing : hash === null ? back : changed).push(path);
  }
  const list = (a: string[]) => a.slice(0, 8).join(', ') + (a.length > 8 ? `, and ${a.length - 8} more` : '');
  if (missing.length) lines.push(`Missing here: ${list(missing)}`);
  if (changed.length) lines.push(`Changed since the handoff: ${list(changed)}`);
  if (back.length) lines.push(`Deleted at handoff, present now: ${list(back)}`);
  return { ok: lines.length === 0, lines };
}
