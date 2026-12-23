import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import fs from "fs";
import { buildMonthlyPdf, monthBounds, monthRangeISO, previousMonth, totalSeconds, isMonthString } from "@/lib/pdf/monthlyReport";
import { toVisual } from "@/lib/pdf/bidi";
import { israelDayStartISO, israelDayEndISO } from "@/lib/utils";

// ── A tiny in-memory stand-in for the Supabase client ─────────────────────
type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, signed: [] as string[], writes: 0 }));

function query(table: string) {
  let rows = [...(db.tables[table] ?? [])];
  const q: Record<string, unknown> = {
    select: () => q, order: () => q, limit: () => q, range: () => q, not: () => q, gte: () => q, lte: () => q,
    eq: (k: string, v: unknown) => { rows = rows.filter(r => r[k] === v); return q; },
    ilike: (k: string, v: string) => { rows = rows.filter(r => String(r[k]).toLowerCase() === v.toLowerCase()); return q; },
    in: (k: string, v: unknown[]) => { rows = rows.filter(r => v.includes(r[k])); return q; },
    single: async () => ({ data: rows[0] ?? null, error: rows[0] ? null : { message: "none" } }),
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    insert: () => { db.writes++; return q; }, update: () => { db.writes++; return q; }, upsert: () => { db.writes++; return q; },
    then: (res: (v: unknown) => unknown) => res({ data: rows, error: null }),
  };
  return q;
}
vi.mock("@/lib/supabase/admin", () => ({
  adminClient: () => ({
    from: (t: string) => query(t),
    storage: { from: () => ({ createSignedUrl: async (p: string) => { db.signed.push(p); return { data: { signedUrl: "https://signed/" + p }, error: null }; } }) },
  }),
}));
const auth = vi.hoisted(() => ({ user: null as null | { id: string; role: string } }));
vi.mock("@/lib/supabase/authServer", () => ({ getAuthedUser: vi.fn(async () => auth.user) }));
vi.mock("@/lib/errors", () => ({
  logError: vi.fn(),
  apiError: vi.fn(async () => new Response(JSON.stringify({ error: "x" }), { status: 500 })),
  dbError: vi.fn(async () => new Response(JSON.stringify({ error: "x" }), { status: 400 })),
}));

const req = (url: string, init?: RequestInit) => new NextRequest(new URL(url, "http://localhost"), init as never);
const json = (body: unknown, method: string) => ({ method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });

const A = "11111111-1111-4111-8111-111111111111"; // client A's customer
const B = "22222222-2222-4222-8222-222222222222"; // client B's customer
const R_A_OK = "aaaaaaaa-0000-4000-8000-000000000001";     // A, approved + visible
const R_A_DRAFT = "aaaaaaaa-0000-4000-8000-000000000002";  // A, draft
const R_B_OK = "bbbbbbbb-0000-4000-8000-000000000001";     // B, approved + visible

beforeEach(() => {
  auth.user = null; db.signed = []; db.writes = 0;
  db.tables = {
    users: [{ id: "client-a", role: "client", email: "a@x.co" }, { id: "client-b", role: "client", email: "b@x.co" }],
    customers: [{ id: A, email: "A@x.co" }, { id: B, email: "b@x.co" }],
    monthly_reports: [
      { id: R_A_OK, customer_id: A, month: "2026-11", status: "approved", client_visible: true, storage_path: `${A}/2026-11.pdf` },
      { id: R_A_DRAFT, customer_id: A, month: "2026-10", status: "draft", client_visible: false, storage_path: `${A}/2026-10.pdf` },
      { id: R_B_OK, customer_id: B, month: "2026-11", status: "approved", client_visible: true, storage_path: `${B}/2026-11.pdf` },
    ],
  };
});

describe("monthly reports API: who may do what", () => {
  it("anonymous: refused", async () => {
    const { GET, POST } = await import("@/app/api/reports/monthly/route");
    expect((await GET(req("/api/reports/monthly"))).status).toBe(401);
    expect((await POST(req("/api/reports/monthly", json({ customer_id: A, month: "2026-11" }, "POST")))).status).toBe(401);
  });

  it("employees: no access at all", async () => {
    const { GET, POST, PATCH } = await import("@/app/api/reports/monthly/route");
    auth.user = { id: "e1", role: "employee" };
    expect((await GET(req("/api/reports/monthly"))).status).toBe(403);
    expect((await GET(req(`/api/reports/monthly?id=${R_A_OK}`))).status).toBe(403);
    expect((await POST(req("/api/reports/monthly", json({ customer_id: A, month: "2026-11" }, "POST")))).status).toBe(403);
    expect((await PATCH(req("/api/reports/monthly", json({ id: R_A_OK, client_visible: false }, "PATCH")))).status).toBe(403);
    expect(db.writes).toBe(0);
  });

  it("clients: cannot generate, approve or share", async () => {
    const { POST, PATCH } = await import("@/app/api/reports/monthly/route");
    auth.user = { id: "client-a", role: "client" };
    expect((await POST(req("/api/reports/monthly", json({ customer_id: A, month: "2026-11" }, "POST")))).status).toBe(403);
    expect((await PATCH(req("/api/reports/monthly", json({ id: R_A_DRAFT, status: "approved" }, "PATCH")))).status).toBe(403);
    expect(db.writes).toBe(0);
  });

  it("clients: see only their own approved and shared reports", async () => {
    const { GET } = await import("@/app/api/reports/monthly/route");
    auth.user = { id: "client-a", role: "client" };
    const list = await (await GET(req("/api/reports/monthly"))).json();
    expect(list.data.map((r: Row) => r.id)).toEqual([R_A_OK]);

    expect((await GET(req(`/api/reports/monthly?id=${R_A_OK}`))).status).toBe(200);
    expect((await GET(req(`/api/reports/monthly?id=${R_A_DRAFT}`))).status).toBe(404);  // a draft
    expect((await GET(req(`/api/reports/monthly?id=${R_B_OK}`))).status).toBe(404);     // someone else's
    expect(db.signed).toEqual([`${A}/2026-11.pdf`]);
  });

  it("rejects bad input before touching data", async () => {
    const { GET, POST, PATCH } = await import("@/app/api/reports/monthly/route");
    auth.user = { id: "admin", role: "admin" };
    expect((await GET(req("/api/reports/monthly?id=../../etc"))).status).toBe(400);
    expect((await GET(req("/api/reports/monthly?month=2026-13"))).status).toBe(400);
    expect((await POST(req("/api/reports/monthly", json({ customer_id: "x", month: "2026-11" }, "POST")))).status).toBe(400);
    expect((await POST(req("/api/reports/monthly", json({ customer_id: A, month: "2099-01" }, "POST")))).status).toBe(400);
    expect((await PATCH(req("/api/reports/monthly", json({ id: R_A_OK, status: "published" }, "PATCH")))).status).toBe(400);
    expect((await PATCH(req("/api/reports/monthly", json({ id: R_A_DRAFT, client_visible: true }, "PATCH")))).status).toBe(400); // not approved yet
  });
});

describe("monthly report contents", () => {
  it("uses the same date range as the reports screen", () => {
    expect(monthBounds("2027-02")).toEqual({ from: "2027-02-01", to: "2027-02-28" });
    expect(monthBounds("2028-02").to).toBe("2028-02-29");
    expect(monthRangeISO("2026-11")).toEqual({ fromISO: israelDayStartISO("2026-11-01"), toISO: israelDayEndISO("2026-11-30") });
    expect(previousMonth("2027-01-01")).toBe("2026-12");
    expect(isMonthString("2026-12")).toBe(true);
    expect(isMonthString("2026-1")).toBe(false);
  });

  it("total is the plain sum of the entries, as on screen", () => {
    expect(totalSeconds([{ duration: 3600 }, { duration: null }, { duration: 125 }] as never)).toBe(3725);
  });

  it("builds a real PDF with the Hebrew font embedded", () => {
    const pdf = buildMonthlyPdf({
      businessName: "עסק", customerName: "לקוח", month: "2026-11", generatedAt: new Date("2026-12-01T00:00:00Z"),
      entries: [{ start_time: "2026-11-03T08:00:00Z", duration: 5400, notes: null, task_title: "משימה Google Ads 2027", user_name: "רחל" }],
    });
    const text = Buffer.from(pdf).toString("latin1");
    expect(text.startsWith("%PDF-")).toBe(true);
    expect(text).toContain("Heebo");
    if (process.env.SAVE_SAMPLE_PDF) fs.writeFileSync(process.env.SAVE_SAMPLE_PDF, pdf);
  });

  it("puts mixed Hebrew / English / numbers in display order", () => {
    expect(toVisual("שלום")).toBe("םולש");
    expect(toVisual("קמפיין Google Ads")).toBe("Google Ads ןייפמק");
    expect(toVisual("שעה 12:30")).toBe("12:30 העש");
    expect(toVisual("(גרסה 2.1)")).toBe("(2.1 הסרג)");
    expect(toVisual("12:30")).toBe("12:30");
  });
});
