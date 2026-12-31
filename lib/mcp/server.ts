import { getPrincipalResourceScope, listPrincipalTeamPermissionGrants } from "@core/data/principal-permissions";
import { getTeam } from "@core/data/teams";
import { audit } from "@core/lib/audit";
import type { AuthenticatedUserContext, TeamAccess } from "@core/lib/auth-middleware";
import { checkTeamAccess, listCredentialTeamAccess, listReachableTeamIds } from "@core/lib/auth-middleware";
import { LIST_TEAMS_TOOL, listTeamsTool, teamIdInput, toToolDefinition } from "@core/lib/mcp/definitions";
import { measureToolCall } from "@core/lib/mcp/metrics";
import type { McpTool } from "@core/lib/mcp/tools";
import { getRegisteredTools, McpToolError } from "@core/lib/mcp/tools";
import { requestPrincipal } from "@core/lib/permissions/permission-middleware";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { PROTOCOL_VERSION_META_KEY, ProtocolError, ProtocolErrorCode, Server } from "@modelcontextprotocol/server";
import type { Context } from "hono";
import { z } from "zod";

/**
 * The most a tool hands back, in characters of JSON: about 12_500 tokens. A bigger
 * result fills the model's context, so the model is asked to narrow it instead.
 */
export const MAX_RESULT_LENGTH = 50_000;

type RequestContext = Context<AuthenticatedUserContext>;

const INSTRUCTIONS = `Every tool acts in one team. Call ${LIST_TEAMS_TOOL} to see the teams this connection reaches, and pass a team's \`id\` as \`teamId\` when there's more than one.`;

const failure = (message: string, details: Record<string, unknown> = {}): CallToolResult => {
  const error = { message, ...details };

  return { content: [{ text: JSON.stringify(error), type: "text" }], isError: true, structuredContent: error };
};

/** A result, as compact JSON. */
const success = (value: unknown, text = JSON.stringify(value ?? { done: true })): CallToolResult => {
  const structured = !!value && typeof value === "object" && !Array.isArray(value);

  return {
    content: [{ text, type: "text" }],
    ...(structured ? { structuredContent: value as Record<string, unknown> } : {}),
  };
};

/**
 * What a tool returned, unless it's too large to hand back. A tool that only reads
 * asks the model to narrow it down. A tool that changes something has already done
 * so by then, so the model is told it's done rather than that it failed, which it
 * could take as a reason to do it again.
 */
const toolResult = (tool: McpTool, value: unknown): CallToolResult => {
  const text = JSON.stringify(value ?? { done: true });
  if (text.length <= MAX_RESULT_LENGTH) {
    return success(value, text);
  }

  console.warn(`MCP tool ${tool.name} returned ${text.length} characters, more than the ${MAX_RESULT_LENGTH} a tool hands back`);

  return tool.annotations.readOnlyHint
    ? failure(
        `The result is ${text.length} characters, more than the ${MAX_RESULT_LENGTH} a tool hands back. Narrow it down, such as with a smaller \`limit\` or more filters.`,
        { code: "result_too_large" }
      )
    : success({
        done: true,
        message: `Done. The result is ${text.length} characters, more than the ${MAX_RESULT_LENGTH} a tool hands back, so it isn't shown.`,
      });
};

/**
 * Models often send an empty string for an optional field rather than leaving it
 * out. It's dropped, so it counts as not given rather than as an invalid value.
 */
export const withoutEmptyStrings = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(withoutEmptyStrings);
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== "")
        .map(([key, entry]) => [key, withoutEmptyStrings(entry)])
    );
  }

  return value;
};

/**
 * Answers a request, or a generic internal error when it fails unexpectedly, such
 * as a database error in the access checks: its message isn't the client's to read.
 */
const answer = async <Result>(method: string, handle: () => Promise<Result>): Promise<Result> => {
  try {
    return await handle();
  } catch (error) {
    if (error instanceof ProtocolError) {
      throw error;
    }

    console.error(`MCP ${method} failed`, error);
    throw new ProtocolError(ProtocolErrorCode.InternalError, "Internal error");
  }
};

const withoutWrappers = (schema: z.ZodTypeAny): z.ZodTypeAny =>
  schema instanceof z.ZodOptional || schema instanceof z.ZodNullable
    ? withoutWrappers(schema.unwrap())
    : schema instanceof z.ZodDefault
      ? withoutWrappers(schema.removeDefault())
      : schema;

/**
 * Models often send a number or a boolean as a string, such as `"5"` for a
 * `limit` or `"true"` for a flag. Where the input takes a number or a boolean, a
 * string holding one counts as that value; the input schema tools advertise
 * still says it's a number or a boolean.
 */
export const withScalarsFromStrings = (schema: z.ZodTypeAny, value: unknown): unknown => {
  const inner = withoutWrappers(schema);
  if (inner instanceof z.ZodNumber && typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }

  if (inner instanceof z.ZodBoolean && (value === "true" || value === "false")) {
    return value === "true";
  }

  if (inner instanceof z.ZodArray && Array.isArray(value)) {
    return value.map((item) => withScalarsFromStrings(inner.element, item));
  }

  if (inner instanceof z.ZodObject && value && typeof value === "object" && !Array.isArray(value)) {
    const shape: z.ZodRawShape = inner.shape;

    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, shape[key] ? withScalarsFromStrings(shape[key], entry) : entry])
    );
  }

  return value;
};

/** What each of the permissions given reaches for the request's credential in the team, or `null` for one it lacks. */
const listResourceScopes = async (c: RequestContext, teamId: string, permissionIds: string[]) => {
  const user: { id: string; isAdmin: boolean } | undefined = c.get("user");

  return Promise.all(
    permissionIds.map(async (permissionId) => (user ? getPrincipalResourceScope(requestPrincipal(c, user, teamId), teamId, permissionId) : null))
  );
};

const permissionList = new Intl.ListFormat("en", { type: "conjunction" });

type CredentialTeam = { access: TeamAccess; teamId: string };

const requiresTwoFactor = ({ access }: CredentialTeam) => !access.allowed && access.reason === "two_factor_required";

const refuseMissingTwoFactor = (teamIds: string[]) =>
  failure(
    `${teamIds.length > 1 ? "Teams" : "Team"} ${permissionList.format(teamIds)} ${teamIds.length > 1 ? "require" : "requires"} two-factor authentication, which the user who connected this app hasn't set up in their account yet.`,
    { code: "two_factor_required" }
  );

const denied = async (c: RequestContext, tool: McpTool, reasonCode: string, teamId: string, teamReached: boolean) => {
  await audit(c, {
    action: "authorize",
    metadata: { requestedTeamId: teamId },
    objectId: tool.name,
    objectType: "core.mcp_tool",
    outcome: "denied",
    reasonCode,
    subsystem: "core.mcp",
    // Only a team the credential reaches, so a call can't write into another team's audit log
    ...(teamReached ? { teamId } : {}),
  });
};

const callTool = async (c: RequestContext, tool: McpTool, teams: CredentialTeam[], args: unknown): Promise<CallToolResult> => {
  const schema = tool.input.merge(teamIdInput);
  const parsed = schema.safeParse(withScalarsFromStrings(schema, withoutEmptyStrings(args ?? {})));
  if (!parsed.success) {
    return failure("The input doesn't match the tool's input schema.", {
      code: "invalid_input",
      issues: parsed.error.issues.map(({ message, path }) => ({ message, path: path.join(".") })),
    });
  }

  const { teamId: requestedTeamId, ...input } = parsed.data as { teamId?: string } & Record<string, unknown>;

  const teamIds = teams.filter(({ access }) => access.allowed).map(({ teamId }) => teamId);
  const teamId = requestedTeamId ?? (teamIds.length === 1 ? teamIds[0] : undefined);
  if (!teamId) {
    // Setting up two-factor authentication is then what lets the connection act at all
    const twoFactorTeamIds = teams.filter(requiresTwoFactor).map(({ teamId }) => teamId);
    if (teamIds.length === 0 && twoFactorTeamIds.length > 0) {
      return refuseMissingTwoFactor(twoFactorTeamIds);
    }

    return teamIds.length === 0
      ? failure("This connection doesn't reach any team, so there's none to act in.", { code: "team_not_reachable" })
      : failure(`This connection reaches several teams, so the call has to name one as \`teamId\`. ${LIST_TEAMS_TOOL} lists them.`, {
          code: "team_required",
        });
  }

  const access = await checkTeamAccess(c, teamId);
  if (!access.allowed) {
    await denied(c, tool, access.reason, teamId, false);
    if (access.reason === "two_factor_required") {
      return refuseMissingTwoFactor([teamId]);
    }

    return failure(`This connection can't act in team ${teamId}. ${LIST_TEAMS_TOOL} lists the teams it can.`, { code: "team_not_reachable" });
  }

  const resourceScopes = await listResourceScopes(c, teamId, tool.permissions);
  const missing = tool.permissions.filter((_, index) => !resourceScopes[index]);
  if (missing.length > 0) {
    await denied(c, tool, "missing_permission", teamId, true);

    return failure(
      `This connection lacks the ${permissionList.format(missing)} permission${missing.length > 1 ? "s" : ""} in team ${teamId}.`,
      { code: "insufficient_permission" }
    );
  }

  // A tool that doesn't narrow itself to what a permission reaches needs it for the whole team
  const limited = tool.permissions.filter((_, index) => resourceScopes[index]?.access === "selected");
  if (limited.length > 0 && !tool.resourceScoped) {
    await denied(c, tool, "outside_resource_scope", teamId, true);

    return failure(
      `This connection holds the ${permissionList.format(limited)} permission${limited.length > 1 ? "s" : ""} for some of team ${teamId}'s resources only, and ${tool.name} needs ${limited.length > 1 ? "them" : "it"} for the whole team.`,
      { code: "outside_resource_scope" }
    );
  }

  const team = await getTeam(teamId);
  if (!team) {
    return failure(`Team ${teamId} doesn't exist.`, { code: "team_not_found" });
  }

  try {
    return toolResult(
      tool,
      await tool.handler(
        {
          request: c,
          resourceScopes: Object.fromEntries(tool.permissions.map((permissionId, index) => [permissionId, resourceScopes[index]!])),
          team,
        },
        input
      )
    );
  } catch (error) {
    if (error instanceof McpToolError) {
      return failure(error.message, error.code ? { code: error.code } : {});
    }

    console.error(`MCP tool ${tool.name} failed`, error);

    return failure(`${tool.name} failed unexpectedly. Try again later.`, { code: "internal_error" });
  }
};

/**
 * An MCP server for one request, made for its credential: it lists the tools
 * whose permissions the credential holds in one of its teams, and checks the
 * team and the permissions again on every call.
 */
export const createRequestServer = (c: RequestContext) => {
  const server = new Server(
    { name: "Recommand", version: "1.0.0" },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS }
  );

  server.onerror = (error) => {
    console.error("MCP server error", error);
  };

  server.setRequestHandler("tools/list", () =>
    answer("tools/list", async () => {
      const teamIds = await listReachableTeamIds(c);
      const user: { id: string; isAdmin: boolean } | undefined = c.get("user");
      // Each team's permissions are loaded once, rather than once for every tool
      const permissionGrants = user
        ? await Promise.all(teamIds.map((teamId) => listPrincipalTeamPermissionGrants(requestPrincipal(c, user, teamId), teamId)))
        : [];
      const heldByTeam = teamIds.map((_, index) => new Map(permissionGrants[index]!.map((grant) => [grant.permissionId, grant.resourceScope])));
      // A tool needing several permissions is only of use in a team that holds them all, and for the whole
      // team unless the tool narrows itself to what each reaches
      const listed = getRegisteredTools().filter((tool) =>
        heldByTeam.some((held) =>
          tool.permissions.every((permissionId) => {
            const resourceScope = held.get(permissionId);

            return !!resourceScope && (resourceScope.access === "all" || tool.resourceScoped === true);
          })
        )
      );

      return { tools: [listTeamsTool, ...listed.map(toToolDefinition)] };
    })
  );

  server.setRequestHandler("tools/call", (request, context) =>
    answer("tools/call", async () => {
      const { arguments: args, name } = request.params;
      const tool = name === LIST_TEAMS_TOOL ? null : getRegisteredTools().find((registered) => registered.name === name);
      if (tool === undefined) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown tool: ${name}`);
      }

      const call = {
        envelopeVersion: (context.mcpReq.envelope as Record<string, unknown> | undefined)?.[PROTOCOL_VERSION_META_KEY],
        headerVersion: c.req.header("MCP-Protocol-Version"),
        tool: name,
      };

      // Measured once the tool is known, so a name no tool has never becomes a label
      return measureToolCall(call, async () => {
        const teams = await listCredentialTeamAccess(c);
        if (!tool) {
          // A team that requires two-factor authentication is listed too, so the model can say why it can't act there
          const listed = await Promise.all(
            teams
              .filter((team) => team.access.allowed || requiresTwoFactor(team))
              .map(async (team) => ({ team: await getTeam(team.teamId), twoFactorRequired: !team.access.allowed }))
          );

          return success({
            teams: listed.flatMap(({ team, twoFactorRequired }) => (team ? [{ id: team.id, name: team.name, twoFactorRequired }] : [])),
          });
        }

        return callTool(c, tool, teams, args);
      });
    })
  );

  return server;
};
