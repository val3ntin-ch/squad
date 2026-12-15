// squad git (bash's cmd_git), pure: which git writes a Codex seat may run through squad. Only inside a squad team; it
// pushes only the integration branch and never forces or deletes.

export type GitRule = { readonly run: 'git' | 'push' } | { readonly die: string };

// args: squad git's arguments; base: TEAM_BASE (asked only for push)
export function gitRule(args: readonly string[], base: () => string): GitRule {
  const all = ` ${args.join(' ')} `;
  switch (args[0] ?? '') {
    case 'switch': case 'add': case 'commit': case 'merge': case 'rebase': case 'restore': case 'stash': break;
    case 'push': {
      const b = base();
      if (args.length !== 1) return { die: `squad git push takes no arguments: it pushes ${b} to origin.` };
      if (['main', 'master', 'production', 'prod'].includes(b)) return { die: `squad git push: the team's base is ${b}; main and production stay the owner's.` };
      return { run: 'push' };
    }
    case 'branch':
      if ([' -d ', ' -D ', ' --delete ', ' -m ', ' -M ', ' --force '].some((x) => all.includes(x))) return { die: 'squad git branch: deleting, renaming or forcing branches is not allowed.' };
      break;
    default:
      return { die: `squad git: '${args[0] ?? ''}' is not allowed. Allowed: switch add commit merge rebase restore stash branch push. Read-only git (status, diff, log, show) runs as plain git.` };
  }
  if ([' --force ', ' -f '].some((x) => all.includes(x)) || all.includes(' --force-with-lease')) return { die: 'squad git: forcing is not allowed.' };
  return { run: 'git' };
}
