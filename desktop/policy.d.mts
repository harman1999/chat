export function appOrigin(address: unknown): string | null;
export function isInApp(address: string, origin: string): boolean;
export function mayOpenExternally(address: string): boolean;
export function mayGrant(permission: string, requestingUrl: string, origin: string): boolean;
export const webPreferences: Readonly<{
  contextIsolation: boolean; nodeIntegration: boolean; sandbox: boolean; webSecurity: boolean;
  allowRunningInsecureContent: boolean; spellcheck: boolean;
}>;
