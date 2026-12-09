/**
 * Which directories may be asked about a name that matches no local account, with the typed password.
 *
 * A directory is a server some workspace's administrator pointed Helix at, and the typed password goes to it, so a
 * sign-in must never be offered to a directory the person did not mean. A bare username has no other way to be
 * resolved (kept as it always was). A name with an "@" that matches no account here may be an Active Directory user
 * principal name: it is asked only where that is unambiguous — the sign-in named its workspace, or the installation has
 * exactly one directory switched on (the usual single-company install). Otherwise it is a wrong address, not a lookup.
 */
export function mayAskEveryDirectory(input: { bareUsername: boolean; hasLocalAccount: boolean; workspaceNamed: boolean; enabledDirectories: number }): boolean {
  if (input.bareUsername) return true;
  if (input.hasLocalAccount) return false;
  return input.workspaceNamed || input.enabledDirectories === 1;
}
