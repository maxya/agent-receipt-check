import fs from 'node:fs';
import path from 'node:path';

export function isAbsoluteAny(p: string): boolean {
  return path.posix.isAbsolute(p) || path.win32.isAbsolute(p);
}

/** Resolve a root-relative path, rejecting absolute paths, NUL bytes and escapes. */
export function resolveInRoot(root: string, rel: string): string {
  if (rel.includes('\0')) throw new Error('path contains NUL');
  if (isAbsoluteAny(rel)) throw new Error('path must be relative to root');
  const abs = path.resolve(root, rel);
  const r = path.relative(root, abs);
  if (r === '') return abs;
  if (r === '..' || r.startsWith(`..${path.sep}`) || path.isAbsolute(r)) {
    throw new Error('path escapes root');
  }
  return abs;
}

/** POSIX-separated path relative to root. */
export function toPosixRel(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join('/');
}

export type RealpathResult =
  | { ok: true; real: string }
  | { ok: false; escape: boolean; error?: string };

/** realpath a target and check that it stays inside root (symlink escape guard). */
export function safeRealpath(root: string, abs: string): RealpathResult {
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    realRoot = root;
  }
  try {
    const real = fs.realpathSync(abs);
    const rel = path.relative(realRoot, real);
    if (rel !== '' && (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel))) {
      return { ok: false, escape: true };
    }
    return { ok: true, real };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? 'UNKNOWN';
    return { ok: false, escape: false, error: code };
  }
}

/** True when `abs` resolves inside `root` without escaping via any symlink segment. */
function resolvePossiblyDangling(
  target: string,
): { ok: true; resolved: string } | { ok: false; code: string } {
  try {
    return { ok: true, resolved: fs.realpathSync(target) };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? 'UNKNOWN';
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      return { ok: false, code };
    }
  }

  let hops = 0;
  let pending = path.resolve(target);
  while (hops <= 40) {
    const parsed = path.parse(pending);
    const segments = pending
      .slice(parsed.root.length)
      .split(path.sep)
      .filter((s) => s.length > 0);
    let current = parsed.root;
    let restarted = false;

    for (let i = 0; i < segments.length; i++) {
      const next = path.join(current, segments[i]!);
      let lst: fs.Stats;
      try {
        lst = fs.lstatSync(next);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? 'UNKNOWN';
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          return { ok: true, resolved: path.join(current, ...segments.slice(i)) };
        }
        return { ok: false, code };
      }

      if (lst.isSymbolicLink()) {
        hops++;
        if (hops > 40) return { ok: false, code: 'ELOOP' };
        let linkTarget: string;
        try {
          linkTarget = fs.readlinkSync(next);
        } catch (err) {
          return { ok: false, code: (err as NodeJS.ErrnoException).code ?? 'UNKNOWN' };
        }
        const resolvedLink = path.resolve(path.dirname(next), linkTarget);
        pending = path.join(resolvedLink, ...segments.slice(i + 1));
        restarted = true;
        break;
      }

      try {
        current = fs.realpathSync(next);
      } catch (err) {
        return { ok: false, code: (err as NodeJS.ErrnoException).code ?? 'UNKNOWN' };
      }
    }

    if (!restarted) return { ok: true, resolved: current };
  }
  return { ok: false, code: 'ELOOP' };
}

export type ContainmentResult = { ok: true } | { ok: false; reason: string };

/**
 * Verify that `abs` (already validated lexically inside `root`) does not traverse any
 * symlink—leaf, intermediate directory, or dangling—whose target escapes `root`.
 */
export function checkRootContainment(root: string, abs: string): ContainmentResult {
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    realRoot = root;
  }

  const rel = path.relative(root, abs);
  if (rel === '') return { ok: true };

  const segments = rel.split(path.sep).filter((s) => s.length > 0 && s !== '.');
  let cur = root;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    let lst: fs.Stats;
    try {
      lst = fs.lstatSync(cur);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? 'UNKNOWN';
      if (code === 'ENOENT' || code === 'ENOTDIR') return { ok: true };
      return { ok: false, reason: `unreadable: ${code}` };
    }

    if (lst.isSymbolicLink()) {
      const resolved = resolvePossiblyDangling(abs);
      if (!resolved.ok) {
        return { ok: false, reason: `unreadable: ${resolved.code}` };
      }
      const r = path.relative(realRoot, resolved.resolved);
      if (r !== '' && (r === '..' || r.startsWith(`..${path.sep}`) || path.isAbsolute(r))) {
        return { ok: false, reason: 'symlink points outside root' };
      }
      return { ok: true };
    }
  }

  return { ok: true };
}
