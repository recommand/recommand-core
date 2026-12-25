import { describe, expect, it, mock } from "bun:test";
import { Hono } from "hono";
import { generateSpecs } from "hono-openapi";

// Describing the routes doesn't touch the database or sign tokens, which the middlewares' modules load
mock.module("@recommand/db", () => ({ db: {} }));
process.env.JWT_SECRET ??= "test-only-signing-key-not-for-deployment";
const { requireTeamAccess } = await import("../lib/auth-middleware");
const { requirePermission } = await import("../lib/permissions/permission-middleware");

const generateNotesDocument = () =>
  generateSpecs(
    new Hono().get(
      "/notes",
      requireTeamAccess({ documentTeamHeader: true }),
      requirePermission("notes.read"),
      (c) => c.json({ notes: [], success: true })
    )
  );

describe("requireTeamAccess", () => {
  it("names the body of the `400` it documents as a component", async () => {
    const document = await generateNotesDocument();

    expect(document.paths["/notes"]?.get?.responses?.[400]).toMatchObject({
      content: { "application/json": { schema: { $ref: "#/components/schemas/TeamSelectionErrorResponse" } } },
    });
    expect(document.components?.schemas?.TeamSelectionErrorResponse).toMatchObject({
      properties: { code: { anyOf: [{ $ref: "#/components/schemas/TeamSelectionErrorCode" }, { type: "string" }] } },
    });
  });
});

describe("requirePermission", () => {
  it("names the body of the `403` it documents as a component", async () => {
    const document = await generateNotesDocument();

    expect(document.paths["/notes"]?.get?.responses?.[403]).toMatchObject({
      content: { "application/json": { schema: { $ref: "#/components/schemas/InsufficientPermissionErrorResponse" } } },
    });
    expect(document.components?.schemas?.InsufficientPermissionErrorResponse).toMatchObject({
      properties: { code: { anyOf: [{ enum: ["insufficient_permission", "outside_resource_scope", "two_factor_required"] }, { type: "string" }] } },
    });
  });
});

describe("POST /auth/login", () => {
  it("documents the second factor a user with two-factor authentication is asked for", async () => {
    const { default: auth } = await import("../api/auth");
    const document = await generateSpecs(auth, { includeHiddenRoutes: true });
    const responses = document.paths["/auth/login"]?.post?.responses;

    expect(responses).toMatchObject({
      401: { content: { "application/json": { schema: { $ref: "#/components/schemas/LoginSecondFactorErrorResponse" } } } },
      429: { description: "Too many attempts for this account or from this address" },
    });
    expect(document.components?.schemas?.LoginSecondFactorErrorResponse).toMatchObject({
      properties: {
        code: { const: "second_factor_required" },
        twoFactor: { $ref: "#/components/schemas/LoginSecondFactorStep" },
      },
    });
    expect(document.components?.schemas?.LoginSecondFactorStep).toMatchObject({
      properties: { challenge: { type: "string" }, methods: { type: "array" }, passkeyOptions: {} },
    });
  });
});
