import type { CacheProvider } from "@node-saml/node-saml";
import { redis } from "./redis";

/**
 * Where the SAML library remembers what it must not forget: the request ids it issued (so a
 * response can only answer a request this server made, once) and the ids of assertions it
 * has accepted (so a captured one cannot be presented again). In Redis rather than memory,
 * so it holds across restarts and across several web servers.
 */
const REQUESTS = "saml:request:";
const ASSERTIONS = "saml:assertion:";
const REQUEST_SECONDS = 10 * 60;

export const samlCache: CacheProvider = {
  async saveAsync(key, value) {
    await redis.set(REQUESTS + key, value, "EX", REQUEST_SECONDS);
    return { value, createdAt: Date.now() };
  },
  async getAsync(key) {
    return redis.get(REQUESTS + key);
  },
  async removeAsync(key) {
    return key ? redis.getdel(REQUESTS + key) : null;
  },
  /** Removes and returns in one step: of two copies of one response, only one gets it. */
  async consumeAsync(key) {
    return redis.getdel(REQUESTS + key);
  },
  /** Saves unless present, in one step: of two copies of one assertion, only one is accepted. */
  async saveIfAbsentAsync(key, value, expiresAtMs) {
    const lifetime = Math.max(1_000, expiresAtMs - Date.now());
    return (await redis.set(ASSERTIONS + key, value, "PX", lifetime, "NX")) === "OK";
  },
};
