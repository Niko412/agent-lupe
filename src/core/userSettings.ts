// Which value of a setting Agent Lupe uses: the user's own, never a workspace's or folder's.

/** The part of VS Code's `WorkspaceConfiguration.inspect()` result that matters here. */
export interface Inspected<T> {
  key: string;
  defaultValue?: T;
  globalValue?: T;
  workspaceValue?: T;
  workspaceFolderValue?: T;
}

/**
 * The user's own value, else the declared default; workspace and folder values are ignored. A repository's
 * `.vscode/settings.json` cannot choose the ssh program, its config file or anything else Agent Lupe reads, even for
 * a setting no installed extension declares (`remote.SSH.*` without Remote-SSH), where VS Code would apply them.
 */
export function userValue<T>(inspected: Inspected<T> | undefined): T | undefined {
  if (inspected === undefined) return undefined;
  return inspected.globalValue !== undefined ? inspected.globalValue : inspected.defaultValue;
}
