// Type boundary for the ES module shared with the Worker build.
declare module "*/worker/analysis.mjs" {
  export function analyses(
    server: import("@modelcontextprotocol/sdk/server/mcp.js").McpServer,
    ctx: import("./tools/common.js").ToolContext
  ): void;
}
