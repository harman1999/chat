export function capacitorConfig(address: unknown): {
  appId: string; appName: string; webDir: string;
  server: { url: string; allowNavigation: string[]; cleartext: boolean };
  ios: { contentInset: string; limitsNavigationsToAppBoundDomains: boolean };
  android: { allowMixedContent: boolean; webContentsDebuggingEnabled: boolean };
} | null;

export function multiServerConfig(patterns: string[]): {
  appId: string; appName: string; webDir: string; appendUserAgent: string;
  server: { allowNavigation: string[]; cleartext: boolean };
  ios: { contentInset: string; limitsNavigationsToAppBoundDomains: boolean };
  android: { allowMixedContent: boolean; webContentsDebuggingEnabled: boolean };
};
