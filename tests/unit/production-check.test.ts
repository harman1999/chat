import { describe, expect, it } from "vitest";
import { assertProductionConfig, productionConfigProblems } from "@server/lib/production-check";

const good = {
  NODE_ENV: "production",
  ENCRYPTION_SECRET: "k3j9fh2Lq0pZx8vB7nM4cT1yU6wE5rA2sD9gH0jK",
  DATABASE_URL: "postgresql://helix:a-real-password@postgres:5432/helix",
  REDIS_URL: "redis://redis:6379",
  PUBLIC_URL: "https://chat.example.com",
} as unknown as NodeJS.ProcessEnv;

describe("production start-up check", () => {
  it("accepts a sound configuration", () => {
    expect(productionConfigProblems(good)).toEqual([]);
    expect(() => assertProductionConfig(good)).not.toThrow();
  });

  it("with several servers, requires shared file storage", () => {
    expect(productionConfigProblems({ ...good, MULTI_SERVER: "true" })).toEqual([expect.stringMatching(/S3_BUCKET is not set/)]);
    expect(productionConfigProblems({ ...good, MULTI_SERVER: "true", S3_BUCKET: "b" })).toEqual([expect.stringMatching(/S3_ACCESS_KEY_ID or S3_SECRET_ACCESS_KEY/)]);
    expect(productionConfigProblems({ ...good, MULTI_SERVER: "true", S3_BUCKET: "b", S3_ACCESS_KEY_ID: "k", S3_SECRET_ACCESS_KEY: "s" })).toEqual([]);
    expect(productionConfigProblems({ ...good, MULTI_SERVER: "false" })).toEqual([]); // one server: local disk is fine
  });

  it("checks the old secrets kept for key rotation", () => {
    const old = "0ld-s3cret-0ld-s3cret-0ld-s3cret-0001";
    expect(productionConfigProblems({ ...good, ENCRYPTION_SECRET_PREVIOUS: old })).toEqual([]);
    expect(productionConfigProblems({ ...good, ENCRYPTION_SECRET_PREVIOUS: `${old}, ${old}x` })).toEqual([]);
    expect(productionConfigProblems({ ...good, ENCRYPTION_SECRET_PREVIOUS: good.ENCRYPTION_SECRET })).toEqual([expect.stringMatching(/contains the current/)]);
    expect(productionConfigProblems({ ...good, ENCRYPTION_SECRET_PREVIOUS: "short" })).toEqual([expect.stringMatching(/shorter than 32/)]);
  });

  it.each([
    ["no encryption secret", { ENCRYPTION_SECRET: "" }, /ENCRYPTION_SECRET is not set/],
    ["a short secret", { ENCRYPTION_SECRET: "short" }, /ENCRYPTION_SECRET/],
    ["the development secret", { ENCRYPTION_SECRET: "helix-development-encryption-secret-0000" }, /placeholder/],
    ["a 'changeme' secret", { ENCRYPTION_SECRET: "change-me-before-storing-real-credentials" }, /placeholder/],
    ["a 'test' secret", { ENCRYPTION_SECRET: "testtesttesttesttesttesttesttesttest" }, /placeholder/],
    ["no database", { DATABASE_URL: "" }, /DATABASE_URL is not set/],
    ["the default database password", { DATABASE_URL: "postgresql://helix:helix@localhost:5434/helix" }, /default helix:helix/],
    ["no redis", { REDIS_URL: "" }, /REDIS_URL is not set/],
    ["no public url", { PUBLIC_URL: "" }, /PUBLIC_URL is not set/],
    ["an http public url", { PUBLIC_URL: "http://chat.example.com" }, /https/],
  ])("refuses %s", (_name, override, message) => {
    const problems = productionConfigProblems({ ...good, ...override } as NodeJS.ProcessEnv);
    expect(problems.join("\n")).toMatch(message);
    expect(() => assertProductionConfig({ ...good, ...override } as NodeJS.ProcessEnv)).toThrow(/Unsafe production configuration/);
  });

  it("lists every problem at once, not only the first", () => {
    const problems = productionConfigProblems({ NODE_ENV: "production" } as unknown as NodeJS.ProcessEnv);
    expect(problems.length).toBeGreaterThanOrEqual(4);
  });

  it("checks nothing outside production", () => {
    expect(() => assertProductionConfig({ NODE_ENV: "development" } as unknown as NodeJS.ProcessEnv)).not.toThrow();
  });
});
