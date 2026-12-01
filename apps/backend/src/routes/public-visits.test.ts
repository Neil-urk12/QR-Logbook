import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../app";
import { createDb, destinations, gateCodes, visitDestinations, visits } from "../db";
import { createTestDbContext, seedEntranceCode, seedGateCode, type TestContext } from "../test/db-harness";
import type { AppBindings } from "../types";

describe("public visitor registration API", () => {
  let ctx: TestContext;
  const activeEntranceCode = "test-entrance-active";

  beforeEach(async () => {
    ctx = await createTestDbContext();
    await seedEntranceCode(ctx.env, activeEntranceCode, true);
  });

  afterEach(async () => {
    await ctx.dispose();
  });

  async function requestJson<T>(path: string, init?: RequestInit, envOverride?: AppBindings) {
    const res = await app.request(path, init, envOverride ?? ctx.env);
    const body = (await res.json()) as T;
    return { status: res.status, body };
  }

  it("rejects missing, unknown, and inactive entrance codes on GET /api/public/entrance", async () => {
    await seedEntranceCode(ctx.env, "old-entrance-code", false);

    const missing = await requestJson<{ code: string }>("/api/public/entrance");
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe("INVALID_ENTRANCE_CODE");

    const unknown = await requestJson<{ code: string }>("/api/public/entrance?code=nope");
    expect(unknown.status).toBe(404);

    const rotated = await requestJson<{ code: string }>(
      "/api/public/entrance?code=old-entrance-code",
    );
    expect(rotated.status).toBe(404);
  });

  it("returns purposes and active destinations with Other last", async () => {
    const db = createDb(ctx.env);
    await db.insert(destinations).values({ name: "Inactive Office", isActive: false });

    const { status, body } = await requestJson<{
      purposes: Array<{ value: string; label: string }>;
      destinations: Array<{ id: number; name: string; isOther: boolean }>;
    }>(`/api/public/entrance?code=${activeEntranceCode}`);

    expect(status).toBe(200);
    expect(body.purposes.length).toBe(6);
    expect(body.destinations.some((d) => d.name === "Registrar")).toBe(true);
    expect(body.destinations.some((d) => d.name === "Inactive Office")).toBe(false);
    const last = body.destinations[body.destinations.length - 1];
    expect(last?.name).toBe("Other");
    expect(last?.isOther).toBe(true);
  });

  it("rejects missing required fields, bad contact numbers, and missing Other descriptions", async () => {
    const { body: meta } = await requestJson<{
      destinations: Array<{ id: number; name: string; isOther: boolean }>;
    }>(`/api/public/entrance?code=${activeEntranceCode}`);
    const otherDest = meta.destinations.find((d) => d.isOther)!;

    const bad = await requestJson<{ code: string; fieldErrors: Record<string, string> }>(
      "/api/public/visits",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entranceCode: activeEntranceCode,
          fullName: " ",
          contactNumber: "123",
          purpose: "other",
          purposeOther: "",
          destinations: [],
        }),
      },
    );

    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("VALIDATION_ERROR");
    expect(bad.body.fieldErrors.fullName).toBeTruthy();
    expect(bad.body.fieldErrors.contactNumber).toBeTruthy();
    expect(bad.body.fieldErrors.purposeOther).toBeTruthy();
    expect(bad.body.fieldErrors.destinations).toBeTruthy();

    const missingOtherDestText = await requestJson<{ fieldErrors: Record<string, string> }>(
      "/api/public/visits",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entranceCode: activeEntranceCode,
          fullName: "Maria Santos",
          contactNumber: "+63 917 123 4567",
          purpose: "payment",
          destinations: [{ destinationId: otherDest.id, otherText: " " }],
        }),
      },
    );

    expect(missingOtherDestText.status).toBe(400);
    expect(missingOtherDestText.body.fieldErrors.otherDestinationText).toBeTruthy();
  });

  it("rejects submissions using a rotated entrance code", async () => {
    const db = createDb(ctx.env);
    const [registrar] = await db
      .select()
      .from(destinations)
      .where(eq(destinations.name, "Registrar"));

    await db
      .update(gateCodes)
      .set({ isActive: false })
      .where(eq(gateCodes.token, activeEntranceCode));

    const res = await requestJson<{ code: string }>("/api/public/visits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        entranceCode: activeEntranceCode,
        fullName: "Juan Dela Cruz",
        contactNumber: "09171234567",
        purpose: "document_request",
        destinations: [{ destinationId: registrar!.id }],
      }),
    });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("INVALID_ENTRANCE_CODE");
  });

  it("creates a QR visit with server check-in time, multiple destinations, and a unique checkout token", async () => {
    const db = createDb(ctx.env);
    const [registrar] = await db
      .select()
      .from(destinations)
      .where(eq(destinations.name, "Registrar"));
    const [other] = await db.select().from(destinations).where(eq(destinations.name, "Other"));

    const beforeSec = Math.floor(Date.now() / 1000);
    const first = await requestJson<{
      visit: {
        id: number;
        checkoutToken: string;
        fullName: string;
        purposeLabel: string;
        destinations: Array<{ id: number; name: string; otherText: string | null }>;
        personVisited: string | null;
        checkedInAt: string;
      };
    }>("/api/public/visits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        entranceCode: activeEntranceCode,
        fullName: "Maria Santos",
        contactNumber: "(02) 8123-4567",
        purpose: "document_request",
        destinations: [
          { destinationId: registrar!.id },
          { destinationId: other!.id, otherText: "Science Lab" },
        ],
        personVisited: "Ms. Reyes",
      }),
    });
    const afterSec = Math.floor(Date.now() / 1000);

    expect(first.status).toBe(201);
    expect(first.body.visit.fullName).toBe("Maria Santos");
    expect(first.body.visit.purposeLabel).toBe("Document request");
    expect(first.body.visit.destinations).toHaveLength(2);
    expect(first.body.visit.personVisited).toBe("Ms. Reyes");
    expect(first.body.visit.checkoutToken.length).toBeGreaterThanOrEqual(32);

    const serverCheckInSec = Math.floor(Date.parse(first.body.visit.checkedInAt) / 1000);
    expect(serverCheckInSec).toBeGreaterThanOrEqual(beforeSec);
    expect(serverCheckInSec).toBeLessThanOrEqual(afterSec);

    const [storedVisit] = await db.select().from(visits).where(eq(visits.id, first.body.visit.id));
    expect(storedVisit?.entryMethod).toBe("qr");
    expect(storedVisit?.registeredBy).toBeNull();
    expect(storedVisit?.contactNumber).toBe("(02) 8123-4567");

    const storedLinks = await db
      .select()
      .from(visitDestinations)
      .where(eq(visitDestinations.visitId, first.body.visit.id));
    expect(storedLinks).toHaveLength(2);

    // Second registration on the same phone gets a separate checkout token.
    const second = await requestJson<{ visit: { checkoutToken: string } }>("/api/public/visits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        entranceCode: activeEntranceCode,
        fullName: "Pedro Santos",
        contactNumber: "09171234567",
        purpose: "payment",
        destinations: [{ destinationId: registrar!.id }],
      }),
    });
    expect(second.status).toBe(201);
    expect(second.body.visit.checkoutToken).not.toBe(first.body.visit.checkoutToken);
  });

  it("lists remembered active visits and checks out linked children without allowing double check-out", async () => {
    const db = createDb(ctx.env);
    const [registrar] = await db
      .select()
      .from(destinations)
      .where(eq(destinations.name, "Registrar"));

    const parentRes = await requestJson<{
      visit: { id: number; checkoutToken: string };
    }>("/api/public/visits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        entranceCode: activeEntranceCode,
        fullName: "Elena Cruz",
        contactNumber: "09175550123",
        purpose: "enrollment",
        destinations: [{ destinationId: registrar!.id }],
      }),
    });

    // Seed a child visit accompanied by the parent visit (simulating FR-10/FR-13).
    const [childVisit] = await db
      .insert(visits)
      .values({
        checkoutToken: "child-token-1",
        fullName: "Nico Cruz",
        contactNumber: "09175550123",
        purpose: "enrollment",
        accompaniedByVisitId: parentRes.body.visit.id,
        entryMethod: "manual",
      })
      .returning();

    const remembered = await requestJson<{
      activeVisits: Array<{ checkoutToken: string; fullName: string }>;
    }>("/api/public/remembered-visits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        entranceCode: activeEntranceCode,
        checkoutTokens: [parentRes.body.visit.checkoutToken, "unknown-token"],
      }),
    });

    expect(remembered.status).toBe(200);
    expect(remembered.body.activeVisits).toHaveLength(1);
    expect(remembered.body.activeVisits[0]?.fullName).toBe("Elena Cruz");

    const checkout = await requestJson<{ visitId: number; checkedOutAt: string }>(
      "/api/public/remembered-visits/checkout",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entranceCode: activeEntranceCode,
          checkoutToken: parentRes.body.visit.checkoutToken,
        }),
      },
    );
    expect(checkout.status).toBe(200);
    expect(checkout.body.visitId).toBe(parentRes.body.visit.id);

    const [updatedChild] = await db
      .select()
      .from(visits)
      .where(eq(visits.id, childVisit!.id));
    expect(updatedChild?.checkedOutAt).not.toBeNull();

    // Second check-out attempt is rejected (FR-16).
    const secondCheckout = await requestJson<{ error: string }>(
      "/api/public/remembered-visits/checkout",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entranceCode: activeEntranceCode,
          checkoutToken: parentRes.body.visit.checkoutToken,
        }),
      },
    );
    expect(secondCheckout.status).toBe(409);

    // Remembered visits now returns empty.
    const afterRemembered = await requestJson<{
      activeVisits: Array<{ checkoutToken: string }>;
    }>("/api/public/remembered-visits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        entranceCode: activeEntranceCode,
        checkoutTokens: [parentRes.body.visit.checkoutToken],
      }),
    });
    expect(afterRemembered.body.activeVisits).toHaveLength(0);
  });

  it("rate limits public check-in requests when the rate limiter denies", async () => {
    const throttledEnv: AppBindings = {
      ...ctx.env,
      PUBLIC_RATE_LIMITER: {
        limit: async () => ({ success: false }),
      },
    };

    const res = await requestJson<{ code: string }>(
      "/api/public/visits",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
      throttledEnv,
    );

    expect(res.status).toBe(429);
    expect(res.body.code).toBe("RATE_LIMITED");
  });

  it("validates exit codes, previews remembered active visits, and checks out selected visits with children (FR-12 to FR-16)", async () => {
    const activeExitCode = "test-exit-active";
    await seedGateCode(ctx.env, "exit", activeExitCode, true);
    await seedGateCode(ctx.env, "exit", "old-exit-code", false);

    const invalidPreview = await requestJson<{ code: string }>("/api/public/exit/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ exitCode: "old-exit-code", checkoutTokens: [] }),
    });
    expect(invalidPreview.status).toBe(404);
    expect(invalidPreview.body.code).toBe("INVALID_EXIT_CODE");

    const db = createDb(ctx.env);
    const [registrar] = await db
      .select()
      .from(destinations)
      .where(eq(destinations.name, "Registrar"));

    const visit1 = await requestJson<{ visit: { id: number; checkoutToken: string } }>(
      "/api/public/visits",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entranceCode: activeEntranceCode,
          fullName: "Parent One",
          contactNumber: "09171002000",
          purpose: "payment",
          destinations: [{ destinationId: registrar!.id }],
        }),
      },
    );
    const visit2 = await requestJson<{ visit: { id: number; checkoutToken: string } }>(
      "/api/public/visits",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entranceCode: activeEntranceCode,
          fullName: "Companion Two",
          contactNumber: "09171002001",
          purpose: "payment",
          destinations: [{ destinationId: registrar!.id }],
        }),
      },
    );

    const [child] = await db
      .insert(visits)
      .values({
        checkoutToken: "child-exit-test",
        fullName: "Child One",
        contactNumber: "09171002000",
        purpose: "payment",
        accompaniedByVisitId: visit1.body.visit.id,
        entryMethod: "manual",
      })
      .returning();

    const preview = await requestJson<{
      activeVisits: Array<{ checkoutToken: string; fullName: string }>;
    }>("/api/public/exit/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        exitCode: activeExitCode,
        checkoutTokens: [visit1.body.visit.checkoutToken, visit2.body.visit.checkoutToken],
      }),
    });
    expect(preview.status).toBe(200);
    expect(preview.body.activeVisits).toHaveLength(2);

    // Confirm check-out for visit1 only -> leaves visit2 active, closes visit1 + child.
    const checkout = await requestJson<{
      checkedOutTokens: string[];
      checkedOutChildCount: number;
    }>("/api/public/exit/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        exitCode: activeExitCode,
        checkoutTokens: [visit1.body.visit.checkoutToken],
      }),
    });
    expect(checkout.status).toBe(200);
    expect(checkout.body.checkedOutTokens).toEqual([visit1.body.visit.checkoutToken]);
    expect(checkout.body.checkedOutChildCount).toBe(1);

    const [closedChild] = await db.select().from(visits).where(eq(visits.id, child!.id));
    expect(closedChild?.checkedOutAt).not.toBeNull();

    // Re-checking out visit1 is rejected (FR-16).
    const doubleCheckout = await requestJson<{ code: string }>("/api/public/exit/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        exitCode: activeExitCode,
        checkoutTokens: [visit1.body.visit.checkoutToken],
      }),
    });
    expect(doubleCheckout.status).toBe(409);
    expect(doubleCheckout.body.code).toBe("ALREADY_CHECKED_OUT");

    // Preview still shows visit2 as active.
    const remainingPreview = await requestJson<{
      activeVisits: Array<{ checkoutToken: string }>;
    }>("/api/public/exit/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        exitCode: activeExitCode,
        checkoutTokens: [visit1.body.visit.checkoutToken, visit2.body.visit.checkoutToken],
      }),
    });
    expect(remainingPreview.body.activeVisits.map((v) => v.checkoutToken)).toEqual([
      visit2.body.visit.checkoutToken,
    ]);
  });
});
