// squad git (bash's cmd_git), pure: which git writes a Codex seat may run through squad. Only inside a squad team; it
// pushes only the integration branch and never forces or deletes.

export type GitRule = { readonly run: 'git' | 'push' } | { readonly die: string };

// the letters that force, delete, rename or run a command, and the letters whose value can be in the same word (-cfix).
// commit, merge and restore have no such option (stash clear and export: gitRule), and a message may start with -f.
const BAD: Record<string, string> = { stash: '', add: 'f', rebase: 'fx', switch: 'fC', branch: 'fdDmMC' };
const VALUES: Record<string, string> = { rebase: 'sXCS', switch: 'c', branch: 'u' };
const LONG: Record<string, RegExp> = { stash: /^--ou/, rebase: /^--(ex.*|no-ff|u.*)$/s, switch: /^--di/, branch: /^--(d|de.*|mo.*)$/s };

// true when an option does one of these, also joined (-Df) or cut (--forc). Every word with a - is read as an option, also
// after a -- and where git takes it as a value: which of them git reads as options depends on all the words before, and a
// wrong guess lets a forced command through (use --sort=-key, ./-file)
function forbids([sub = '', ...args]: readonly string[]): boolean {
  const bad = BAD[sub];
  if (bad === undefined) return false;
  return args.some((a) => {
    if (a.startsWith('--')) return /^--fo(r|rc|rce.*)?$/s.test(a) || (LONG[sub]?.test(a) ?? false);
    if (!a.startsWith('-')) return false;
    for (const c of a.slice(1)) {
      if (bad.includes(c)) return true;
      if (VALUES[sub]?.includes(c)) return false;
    }
    return false;
  });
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
  if (args[0] === 'stash' && args[1] === 'export') return { die: 'squad git: stash export is not allowed: it can overwrite a branch.' };
  if (forbids(args)) return { die: 'squad git: forcing is not allowed, nor a rebase that runs a command (--exec) or moves other branches (--update-refs), nor a stash that writes a file (--output).' };
  return { run: 'git' };
}
