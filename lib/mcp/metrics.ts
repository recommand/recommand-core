import { Histogram, registry } from "@core/lib/metrics";
import type { CallToolResult } from "@modelcontextprotocol/server";
import {
  DEFAULT_NEGOTIATED_PROTOCOL_VERSION,
  ProtocolError,
  ProtocolErrorCode,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "@modelcontextprotocol/server";

/**
 * How long tool calls take, as OpenTelemetry's `mcp.server.operation.duration`: its name, bucket boundaries,
 * its required and conditionally required attributes, and of the recommended ones `gen_ai_operation_name`,
 * `mcp_protocol_version` and `network_transport`. `error_type` follows the conventions: empty on success,
 * `tool_error` for a result the tool failed with, or the JSON-RPC error code for a call that failed outright,
 * such as `-32603` when the database is down, which `rpc_status_code` then carries too. `error_code`, a label
 * outside the conventions, says which error a failed result ended with.
 *
 * @see https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/mcp.md#metric-mcpserveroperationduration
 */
const operationDuration = registry.register(
  new Histogram(
    "mcp_server_operation_duration_seconds",
    "MCP tool calls, by tool and how they ended: error_type is empty on success, tool_error for a failed result, or the JSON-RPC error code.",
    [
      "error_code",
      "error_type",
      "gen_ai_operation_name",
      "gen_ai_tool_name",
      "mcp_method_name",
      "mcp_protocol_version",
      "network_transport",
      "rpc_status_code",
    ],
    [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 30, 60, 120, 300]
  )
);

type CallErrors = { error_code: string; error_type: string; rpc_status_code: string };

type MeasuredCall = { envelopeVersion: unknown; headerVersion: string | undefined; tool: string };

const resultErrors = (result: CallToolResult) => {
  if (!result.isError) {
    return { error_code: "", error_type: "", rpc_status_code: "" };
  }

  const code = (result.structuredContent as { code?: unknown } | undefined)?.code;

  return { error_code: typeof code === "string" ? code : "", error_type: "tool_error", rpc_status_code: "" };
};

/**
 * The protocol version a call came in: the one a 2026-07-28 request names in its envelope, or for an earlier
 * one its `MCP-Protocol-Version` header, or the version the SDK assumes without one. The SDK refused any
 * version it doesn't support before the call got here, so the label stays bounded.
 */
const protocolVersion = ({ envelopeVersion, headerVersion }: Pick<MeasuredCall, "envelopeVersion" | "headerVersion">) => {
  if (typeof envelopeVersion === "string") {
    return envelopeVersion;
  }

  return headerVersion && SUPPORTED_PROTOCOL_VERSIONS.includes(headerVersion) ? headerVersion : DEFAULT_NEGOTIATED_PROTOCOL_VERSION;
};

/** Records how long a tool call took and how it ended, also when it throws, which is answered as a JSON-RPC error. */
export const measureToolCall = async (
  call: MeasuredCall,
  run: () => Promise<CallToolResult>
): Promise<CallToolResult> => {
  const start = performance.now();
  const observe = (errors: CallErrors) => {
    operationDuration.observe(
      {
        ...errors,
        gen_ai_operation_name: "execute_tool",
        gen_ai_tool_name: call.tool,
        mcp_method_name: "tools/call",
        mcp_protocol_version: protocolVersion(call),
        // Streamable HTTP, over TCP
        network_transport: "tcp",
      },
      (performance.now() - start) / 1_000
    );
  };

  try {
    const result = await run();
    observe(resultErrors(result));

    return result;
  } catch (error) {
    const code = String(error instanceof ProtocolError ? error.code : ProtocolErrorCode.InternalError);
    observe({ error_code: "", error_type: code, rpc_status_code: code });

    throw error;
  }
};
