import { request, USE_MOCK_TRANSPORT } from "./http";

export interface PushDevice {
  id: string;
  /** "Chrome on Android" and so on. */
  label: string;
  createdAt: string;
  lastSentAt: string | null;
}

/** Notifications on phones and browsers (Web Push). Needs the real server. */
export const pushService = {
  /** The public key a browser subscribes with. */
  async publicKey(): Promise<string> {
    if (USE_MOCK_TRANSPORT) throw new Error("Notifications need the real server.");
    return (await request<{ publicKey: string }>("/push/config")).publicKey;
  },

  async devices(): Promise<PushDevice[]> {
    if (USE_MOCK_TRANSPORT) return [];
    return request<PushDevice[]>("/users/me/push");
  },

  async add(subscription: PushSubscriptionJSON): Promise<void> {
    if (USE_MOCK_TRANSPORT) throw new Error("Notifications need the real server.");
    await request("/users/me/push", { method: "POST", body: { subscription } });
  },

  async remove(id: string): Promise<void> {
    await request<void>(`/users/me/push/${encodeURIComponent(id)}`, { method: "DELETE" });
  },

  async removeEndpoint(endpoint: string): Promise<void> {
    if (USE_MOCK_TRANSPORT) return;
    await request<void>("/users/me/push", { method: "DELETE", body: { endpoint } });
  },

  /** The native phone app hands over its Firebase token (see src/lib/native-push.ts). */
  async addNative(device: { platform: "android" | "ios"; token: string }): Promise<void> {
    if (USE_MOCK_TRANSPORT) return;
    await request("/users/me/devices", { method: "POST", body: device });
  },

  async removeNative(token: string): Promise<void> {
    if (USE_MOCK_TRANSPORT) return;
    await request<void>("/users/me/devices", { method: "DELETE", body: { token } });
  },

  async test(): Promise<{ sent: number }> {
    if (USE_MOCK_TRANSPORT) throw new Error("Notifications need the real server.");
    return request<{ sent: number }>("/users/me/push/test", { method: "POST" });
  },
};
