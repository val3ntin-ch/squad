// squad git (bash's cmd_git), pure: which git writes a Codex seat may run through squad. Only inside a squad team; it
// pushes only the integration branch and never forces or deletes.

export type GitRule = { readonly run: 'git' | 'push' } | { readonly die: string };

// the letters that take a value (the rest of the word, or the next word), and the letters that force, delete or rename
const VALUES: Record<string, string> = { commit: 'mFcCtuS', merge: 'mFsXS', rebase: 'sXxCS', stash: 'm', restore: 'sU', switch: 'c', branch: 'u' };
const BAD: Record<string, string> = { switch: 'fC', branch: 'fdDmMC', rebase: 'fx' };

// true when an option forces, deletes, renames or runs a command, also joined (-Df) or cut (--forc)
function forbids([sub = '', ...args]: readonly string[]): boolean {
  let skip = false;
  for (const a of args) {
    if (skip) { skip = false; continue; }
    if (a === '--' && sub !== 'switch' && sub !== 'branch') return false; // these two take no paths: a -- there can be an option's value
    if (a === '--message' || a === '--sort') { skip = true; continue; }
    if (/^--fo(r|rc|rce.*)?$/s.test(a)) return true;
    if (sub === 'rebase' && a.startsWith('--ex')) return true; // --exec runs any command
    if (sub === 'switch' && a.startsWith('--di')) return true; // --discard-changes is switch's -f
    if (sub === 'branch' && /^--(d|de.*|mo.*)$/s.test(a)) return true;
    if (a.startsWith('--') || !/^-./s.test(a)) continue;
    for (let i = 1; i < a.length; i++) {
      const c = a[i]!;
      if ((BAD[sub] ?? 'f').includes(c)) return true;
      if ((VALUES[sub] ?? '').includes(c)) { skip = i === a.length - 1 && c !== 'S' && !(sub === 'commit' && c === 'u'); break; } // -S and commit's -u: only in the same word
    }
  }
  return false;
}

// args: squad git's arguments; base: TEAM_BASE (asked only for push)
export function gitRule(args: readonly string[], base: () => string): GitRule {
  switch (args[0] ?? '') {
    case 'switch': case 'add': case 'commit': case 'merge': case 'rebase': case 'restore': case 'stash': break;
    case 'push': {
      const b = base();
      if (args.length !== 1) return { die: `squad git push takes no arguments: it pushes ${b} to origin.` };
      if (['main', 'master', 'production', 'prod'].includes(b)) return { die: `squad git push: the team's base is ${b}; main and production stay the owner's.` };
      return { run: 'push' };
    }
    case 'branch':
      if (forbids(args)) return { die: 'squad git branch: deleting, renaming or forcing branches is not allowed.' };
      break;
    default:
      return { die: `squad git: '${args[0] ?? ''}' is not allowed. Allowed: switch add commit merge rebase restore stash branch push. Read-only git (status, diff, log, show) runs as plain git.` };
  }
  if (args[0] === 'stash' && args[1] === 'clear') return { die: 'squad git: stash clear is not allowed: every worktree of the repository shares the stash.' };
  if (forbids(args)) return { die: 'squad git: forcing is not allowed, nor a command run by rebase (--exec).' };
  return { run: 'git' };
}
