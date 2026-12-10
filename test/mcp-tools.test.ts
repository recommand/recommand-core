import { expect, test } from "bun:test";
import { z } from "zod";
import { toToolDefinition } from "../lib/mcp/definitions";
import type { McpTool } from "../lib/mcp/tools";
import { getRegisteredTools, registerTool } from "../lib/mcp/tools";

const notes = {
  annotations: { openWorldHint: false, readOnlyHint: true as const },
  description: "List the team's notes.",
  handler: async () => [],
  input: z.object({
    limit: z.number().int().optional().openapi({
      description: "How many notes to list.",
    }),
  }),
  permissions: ["notes.read"],
  title: "List notes",
};

test("registers a tool once, and refuses a name that's taken, including by a built-in tool", () => {
  registerTool({ ...notes, name: "list_notes" });

  expect(getRegisteredTools().map((tool) => tool.name)).toContain("list_notes");
  expect(() => registerTool({ ...notes, name: "list_notes" })).toThrow("An MCP tool named list_notes is already registered");
  expect(() => registerTool({ ...notes, name: "list_teams" })).toThrow("An MCP tool named list_teams is already registered");
});

test("refuses a tool that doesn't list the permissions it needs, and takes an empty list for one that needs none", () => {
  const { permissions: _, ...withoutPermissions } = notes;
  expect(() => registerTool({ ...withoutPermissions, name: "unlisted_notes" } as unknown as McpTool)).toThrow(
    "MCP tool unlisted_notes doesn't list the permissions it needs"
  );
  expect(getRegisteredTools().map((tool) => tool.name)).not.toContain("unlisted_notes");

  registerTool({ ...notes, name: "public_notes", permissions: [] });
  expect(getRegisteredTools().find((tool) => tool.name === "public_notes")?.permissions).toEqual([]);
});

test("describes a tool with its annotations, and the `teamId` every tool takes", () => {
  const definition = toToolDefinition({ ...notes, name: "describe_notes" });

  expect(definition).toMatchObject({ annotations: notes.annotations, name: "describe_notes", title: "List notes" });
  expect(Object.keys(definition.inputSchema.properties ?? {})).toEqual(["limit", "teamId"]);
});
