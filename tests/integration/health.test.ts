import { describe, expect, it } from "vitest";
import { api, owner } from "./helpers";

describe("health and metrics", () => {
  it("answers liveness without a session", async () => {
    const reply = await api("GET", "/health");
    expect(reply.status).toBe(200);
    expect(reply.data.status).toBe("ok");
  });

  it("answers readiness, checking Postgres and Redis", async () => {
    const reply = await api("GET", "/health?ready=1");
    expect(reply.status).toBe(200);
    expect(reply.data).toMatchObject({ status: "ready", database: true, cache: true });
  });

  it("does not reveal anything about what is inside", async () => {
    const reply = await api("GET", "/health?ready=1");
    expect(JSON.stringify(reply.data)).not.toMatch(/postgres|redis:\/\/|password|helix:/i);
  });

  it("serves Prometheus metrics to an administrator only", async () => {
    expect((await api("GET", "/admin/metrics/prometheus")).status).toBe(401);
    const boss = await owner();
    const reply = await boss.get("/admin/metrics/prometheus");
    expect(reply.status).toBe(200);
    expect(reply.headers.get("content-type")).toMatch(/text\/plain/);
    expect(reply.data).toContain("helix_process_uptime_seconds");
  });
});
