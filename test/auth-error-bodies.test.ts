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

  it("documents each of the permissions it takes as enough", async () => {
    const document = await generateSpecs(
      new Hono().get("/notes", requireTeamAccess({ documentTeamHeader: true }), requirePermission(["notes.read", "notes.manage"]), (c) =>
        c.json({ notes: [], success: true })
      )
    );
    const operation = document.paths["/notes"]?.get;

    expect(operation?.security).toEqual([
      { httpBasic: ["notes.read"] },
      { jwt: ["notes.read"] },
      { httpBasic: ["notes.manage"] },
      { jwt: ["notes.manage"] },
    ]);
    expect(operation?.responses?.[403]).toMatchObject({ description: expect.stringContaining("(`notes.read`, `notes.manage`)") });
  });
});
