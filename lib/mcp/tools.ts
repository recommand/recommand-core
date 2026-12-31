import type { Team } from "@core/data/teams";
import type { AuthenticatedUserContext } from "@core/lib/auth-middleware";
import { LIST_TEAMS_TOOL } from "@core/lib/mcp/definitions";
import type { ResourceScope } from "@core/lib/permissions";
import type { Context } from "hono";
import type { z } from "zod";

/**
 * What a tool does, as clients show it and decide whether to ask before calling it.
 * Every tool states it: a client assumes the worst of a tool that doesn't, so one
 * left out would be treated as destructive.
 *
 * @see https://modelcontextprotocol.io/specification/2026-07-28/schema#toolannotations
 */
export type McpToolAnnotations =
  | { openWorldHint: boolean; readOnlyHint: true }
  | { destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean; readOnlyHint: false };

/**
 * The team a tool call acts in, and the request to the MCP server it came with, for a tool that
 * acts as that request's credential, such as one that sends a document and audits it.
 */
export type McpToolContext = {
  request: Context<AuthenticatedUserContext>;
  /**
   * The resources each of the tool's permissions reaches for the call's credential, by permission id.
   * The whole team for every one of them, unless the tool sets `resourceScoped`.
   */
  resourceScopes: Record<string, ResourceScope>;
  team: Team;
};

export type McpTool<Input extends z.AnyZodObject = z.AnyZodObject> = {
  annotations: McpToolAnnotations;
  /** What the tool is for and when to use it, as the model reads it to choose a tool. */
  description: string;
  /** Returns what the model reads; throw `McpToolError` for a failure the model can act on. */
  handler: (context: McpToolContext, input: z.infer<Input>) => Promise<unknown>;
  /** What the tool takes. The team it acts in is added to it, so it doesn't name one. */
  input: Input;
  /** Unique across packages, and named after what it does for the user, such as `search_documents`. */
  name: string;
  /**
   * The team permissions a call needs, all of them: the ones the API routes doing the same work require.
   * The tool is only listed for a connection that holds them all in one of its teams. An empty list for a
   * tool that needs none, such as one searching the Peppol directory, which every member reaches.
   */
  permissions: string[];
  /**
   * Set by a tool that narrows what it reads or changes to `resourceScopes` itself, as it has to for a
   * credential that holds a permission for some of the team's resources only.
   * Without it, a call needs each permission for the whole team, so a tool that was never taught about
   * resource scopes can't reach past one.
   */
  resourceScoped?: boolean;
  /** A short, human-readable name. */
  title: string;
};

/** A failure the model can act on, such as a document that doesn't exist; its message is shown as it is. */
export class McpToolError extends Error {
  constructor(
    message: string,
    readonly code?: string
  ) {
    super(message);
    this.name = "McpToolError";
  }
}

const registeredTools = new Map<string, McpTool>();

export const getRegisteredTools = (): McpTool[] => [...registeredTools.values()];

/** Makes a tool available on the MCP server, as a package does in its `init`. */
export const registerTool = <Input extends z.AnyZodObject>(tool: McpTool<Input>) => {
  if (tool.name === LIST_TEAMS_TOOL || registeredTools.has(tool.name)) {
    throw new Error(`An MCP tool named ${tool.name} is already registered`);
  }

  // A tool that needs no permission says so with an empty list, so none is ever left out by mistake
  if (!Array.isArray(tool.permissions)) {
    throw new Error(`MCP tool ${tool.name} doesn't list the permissions it needs`);
  }

  registeredTools.set(tool.name, tool as unknown as McpTool);
};
