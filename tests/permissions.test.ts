import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Who is calling: set per test. The real check (token -> user -> role) lives in
// getAuthedUser; here we verify each route refuses the wrong role.
const auth = vi.hoisted(() => ({ user: null as null | { id: string; role: string } }));
vi.mock("@/lib/supabase/authServer", () => ({ getAuthedUser: vi.fn(async () => auth.user) }));

// Any database call would be a failure of the permission check: make it explode.
vi.mock("@/lib/supabase/admin", () => ({
  adminClient: () => { throw new Error("database must not be reached"); },
}));
vi.mock("@/lib/errors", () => ({
  logError: vi.fn(),
  apiError: vi.fn(async () => new Response(JSON.stringify({ error: "x" }), { status: 500 })),
  dbError: vi.fn(async () => new Response(JSON.stringify({ error: "x" }), { status: 400 })),
}));

const req = (url: string, init?: RequestInit) => new NextRequest(new URL(url, "http://localhost"), init as never);

describe("audit log API", () => {
  beforeEach(() => { auth.user = null; });

  it("refuses anonymous callers", async () => {
    const { GET } = await import("@/app/api/audit/route");
    expect((await GET(req("/api/audit"))).status).toBe(403);
  });
  it("refuses employees and clients", async () => {
    const { GET } = await import("@/app/api/audit/route");
    auth.user = { id: "u1", role: "employee" };
    expect((await GET(req("/api/audit"))).status).toBe(403);
    auth.user = { id: "u2", role: "client" };
    expect((await GET(req("/api/audit"))).status).toBe(403);
  });
  it("has no way to write, edit or delete entries", async () => {
    const mod = await import("@/app/api/audit/route");
    expect("POST" in mod).toBe(false);
    expect("PATCH" in mod).toBe(false);
    expect("DELETE" in mod).toBe(false);
  });
  it("rejects malformed filters before touching the database", async () => {
    const { GET } = await import("@/app/api/audit/route");
    auth.user = { id: "a1", role: "admin" };
    expect((await GET(req("/api/audit?user_id=not-a-uuid"))).status).toBe(400);
    expect((await GET(req("/api/audit?from=2026-13-99x"))).status).toBe(400);
    expect((await GET(req("/api/audit?entity_type=secrets"))).status).toBe(400);
  });
});

describe("project deletion", () => {
  it("is admin-only", async () => {
    const { DELETE } = await import("@/app/api/projects/route");
    auth.user = { id: "u1", role: "employee" };
    expect((await DELETE(req("/api/projects?id=x", { method: "DELETE" }))).status).toBe(403);
  });
});

describe("scheduled jobs", () => {
  it("refuse calls without the right CRON_SECRET", async () => {
    const { isCronAuthorized } = await import("@/lib/cronAuth");
    const withHeader = (h?: string) => req("/api/cron/x", h ? { headers: { authorization: h } } : undefined);

    delete process.env.CRON_SECRET;
    expect(isCronAuthorized(withHeader("Bearer anything"))).toBe(false); // no secret configured -> always refuse

    process.env.CRON_SECRET = "s3cret-value-long-enough";
    expect(isCronAuthorized(withHeader())).toBe(false);
    expect(isCronAuthorized(withHeader("Bearer wrong-value-long-enough"))).toBe(false);
    expect(isCronAuthorized(withHeader("Bearer s3cret-value-long-enough"))).toBe(true);
  });
});
