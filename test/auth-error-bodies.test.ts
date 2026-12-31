import { describe, expect, it, mock } from "bun:test";
import { Hono } from "hono";
import { generateSpecs } from "hono-openapi";

// Describing the routes doesn't touch the database or sign tokens, which the middlewares' modules load
mock.module("@recommand/db", () => ({ db: {} }));
process.env.JWT_SECRET ??= "test-only-signing-key-not-for-deployment";
const { requireTeamAccess } = await import("../lib/auth-middleware");
const { requirePermission } = await import("../lib/permissions/permission-middleware");
const { registerPermission, registerResourceScopeType } = await import("../lib/permissions");
const { describeErrorResponse } = await import("../lib/api-docs");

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

    // Only one of them can be held for some resources only
    registerResourceScopeType({ id: "test.toy", listResources: async () => [], name: "Toys", readPermissionId: "toys.read" });
    registerPermission({ delegation: "all", id: "toys.read", name: "Read toys", prerequisiteActorPermissionIds: [], resourceScopeType: "test.toy" });
    const limited = await generateSpecs(new Hono().get("/toys", requirePermission(["toys.read", "toys.manage"]), (c) => c.json({ success: true })));
    expect(limited.paths["/toys"]?.get?.responses?.[403]?.description).toBe(
      "The credential holds none of the permissions that allow this operation (`toys.read`, `toys.manage`), holds one for some toys only and this request needs more than those, or the team can't use this operation."
    );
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
      "The team requires two-factor authentication, which the user hasn't set up, or the team isn't part of the OAuth access token's grant.\n\nThe credential lacks the `notes.read` permission, or the team can't use this operation."
    );
  });

  it("documents the answer for a resource it can't find, beside its `403`", async () => {
    const document = await generateSpecs(
      new Hono().get(
        "/notes/:noteId",
        requirePermission("notes.read", {
          notFound: (c) => c.json({ success: false }, 404),
          notFoundResponse: describeErrorResponse(404, "Note not found"),
          resource: (c) => ({ id: c.req.param("noteId") ?? "", type: "test.note" }),
        }),
        (c) => c.json({ success: true })
      )
    );

    expect(Object.keys(document.paths["/notes/{noteId}"]?.get?.responses ?? {})).toEqual(["403", "404"]);
    expect(document.paths["/notes/{noteId}"]?.get?.responses?.[404]).toMatchObject({ description: "Note not found" });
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
