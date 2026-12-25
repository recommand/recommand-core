import { describe, expect, it, mock } from "bun:test";
import { Hono } from "hono";
import { generateSpecs } from "hono-openapi";

// Describing the routes doesn't touch the database or sign tokens, which the middlewares' modules load
mock.module("@recommand/db", () => ({ db: {} }));
process.env.JWT_SECRET ??= "test-only-signing-key-not-for-deployment";
const { requireTeamAccess } = await import("../lib/auth-middleware");
const { requirePermission } = await import("../lib/permissions/permission-middleware");
const { registerPermission, registerResourceScopeType } = await import("../lib/permissions");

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

  it("says in the `403` that the credential may hold the permission for some resources only, once that's registered", async () => {
    const app = new Hono().get("/pets", requirePermission("pets.read"), (c) => c.json({ pets: [], success: true }));
    // After the route, as a package can register its permissions after the routes that check them
    registerResourceScopeType({ id: "test.pet", listResources: async () => [], name: "Pets", readPermissionId: "pets.read" });
    registerPermission({ delegation: "all", id: "pets.read", name: "Read pets", prerequisiteActorPermissionIds: [], resourceScopeType: "test.pet" });

    expect((await generateSpecs(app)).paths["/pets"]?.get?.responses?.[403]?.description).toBe(
      "The credential lacks the `pets.read` permission, holds it for some pets only and this request needs more than those, or the team can't use this operation."
    );
    expect((await generateNotesDocument()).paths["/notes"]?.get?.responses?.[403]?.description).toBe(
      "The credential lacks the `notes.read` permission, or the team can't use this operation."
    );
  });
});
