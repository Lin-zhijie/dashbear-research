export function userHome(env?: NodeJS.ProcessEnv): string;
export function defaultHomeDir(env?: NodeJS.ProcessEnv): string;
export function homeDir(env?: NodeJS.ProcessEnv): string;
export function canImportLegacy(env?: NodeJS.ProcessEnv): boolean;
export function pluginDataDir(id: string, env?: NodeJS.ProcessEnv): string;
export function guidancePath(id: string, options?: { flat?: boolean }, env?: NodeJS.ProcessEnv): string;
export function tempDir(env?: NodeJS.ProcessEnv): string;
