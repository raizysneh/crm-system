import { describe, expect, it } from "vitest";
import { errorFingerprint, friendlyMessage, GENERIC_ERROR, logMessage, safeContext, scrubSecrets, userMessage } from "@/lib/errorText";

describe("friendlyMessage: the user never sees technical text", () => {
  it("maps database error codes to Hebrew", () => {
    expect(friendlyMessage({ code: "23505", message: "duplicate key value violates unique constraint" })).toBe("הפריט הזה כבר קיים במערכת.");
    expect(friendlyMessage({ code: "42501", message: "new row violates row-level security policy" })).toBe("אין לך הרשאה לבצע את הפעולה הזו.");
    expect(friendlyMessage({ code: "22P02", message: "invalid input syntax for type uuid" })).toContain("לא תקינים");
  });
  it("falls back to a generic Hebrew message and never echoes the raw text", () => {
    const msg = friendlyMessage(new Error('relation "public.foo" does not exist at character 15'));
    expect(msg).toBe(GENERIC_ERROR);
    expect(msg).not.toMatch(/relation|foo/);
  });
  it("userMessage keeps our own Hebrew messages and replaces English ones", () => {
    expect(userMessage(new Error("הפרויקט לא נמצא"))).toBe("הפרויקט לא נמצא");
    expect(userMessage(new Error("Failed to fetch"))).toBe("אין כרגע חיבור לשרת. נסו שוב בעוד רגע.");
    expect(userMessage("some internal thing", "השמירה נכשלה")).toBe(`השמירה נכשלה. ${GENERIC_ERROR}`);
  });
});

describe("nothing secret reaches the log", () => {
  it("scrubs keys, tokens and passwords", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrstuv";
    const out = scrubSecrets(`token ${jwt} key sb_secret_AbC123xyz password=hunter2 Authorization: Bearer abc.def`);
    expect(out).not.toContain(jwt);
    expect(out).not.toContain("sb_secret_AbC123xyz");
    expect(out).not.toContain("hunter2");
    expect(out).not.toContain("abc.def");
  });
  it("drops sensitive context keys and long values", () => {
    const ctx = safeContext({ task_id: "t1", password: "x", api_key: "k", file_content: "AAAA", count: 3, note: "a".repeat(500), obj: { a: 1 } });
    expect(ctx).toEqual({ task_id: "t1", count: 3, note: "a".repeat(200) });
  });
  it("caps the logged message", () => {
    expect(logMessage(new Error("x".repeat(5000))).length).toBeLessThanOrEqual(1000);
  });
});

describe("errorFingerprint groups repeats of the same error", () => {
  it("ignores ids and numbers", () => {
    const a = errorFingerprint("api/tasks", "task 1b4e28ba-2fa1-11d2-883f-0016d3cca427 failed after 3 tries");
    const b = errorFingerprint("api/tasks", "task 9c4e28ba-2fa1-11d2-883f-0016d3cca999 failed after 5 tries");
    expect(a).toBe(b);
  });
  it("separates different errors and sources", () => {
    expect(errorFingerprint("api/tasks", "timeout")).not.toBe(errorFingerprint("api/tasks", "permission denied"));
    expect(errorFingerprint("api/tasks", "timeout")).not.toBe(errorFingerprint("mail", "timeout"));
  });
});
