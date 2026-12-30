/**
 * Streamable HTTP mode (stateless, JSON responses) for hosted use:
 * cloud routines, claude.ai / ChatGPT custom connectors, or any remote client.
 *
 * Protection: set MFL_MCP_SECRET. The endpoint then becomes
 *   https://your-host/mcp/<secret>
 * (works in clients that only accept a URL), and
 *   https://your-host/mcp  with header  Authorization: Bearer <secret>
 * also works for clients that support custom headers.
 */
import crypto from "node:crypto";
import type { Request, Response } from "express";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SERVER_NAME, SERVER_VERSION } from "./constants.js";
import { buildServer } from "./server.js";
import type { ToolContext } from "./tools/common.js";

export interface HttpOptions {
  host: string;
  port: number;
  secret?: string;
  allowNoAuth: boolean;
}

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export async function runHttp(ctx: ToolContext, opts: HttpOptions): Promise<void> {
  const exposed = !["127.0.0.1", "localhost", "::1"].includes(opts.host);
  if (exposed && !opts.secret && !opts.allowNoAuth) {
    console.error(
      "Refusing to start: the server would be reachable from other machines without protection.\n" +
        "Set MFL_MCP_SECRET to a long random string (e.g. `openssl rand -hex 24`),\n" +
        "or set MFL_MCP_ALLOW_NO_AUTH=true if something else (a gateway, VPN) protects it.",
    );
    process.exit(1);
  }

  const app = createMcpExpressApp({ host: opts.host });

  app.get("/healthz", (_req: Request, res: Response) => {
    res.json({ ok: true, name: SERVER_NAME, version: SERVER_VERSION, leagues: ctx.cfg.leagues.length });
  });

  const authorized = (req: Request): boolean => {
    if (!opts.secret) return true;
    const fromPath = typeof req.params.secret === "string" ? req.params.secret : undefined;
    const bearer = /^Bearer\s+(.+)$/i.exec(req.header("authorization") ?? "")?.[1];
    const presented = fromPath ?? bearer;
    return presented !== undefined && safeEqual(presented, opts.secret);
  };

  const handle = async (req: Request, res: Response) => {
    if (!authorized(req)) {
      res.status(401).json({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" }, id: null });
      return;
    }
    // Stateless: a fresh server + transport per request avoids cross-request ID collisions.
    const server = buildServer(ctx);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("Request failed:", err);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
      }
    }
  };

  const notAllowed = (_req: Request, res: Response) => {
    res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
  };

  app.post("/mcp", handle);
  app.post("/mcp/:secret", handle);
  app.get("/mcp", notAllowed);
  app.get("/mcp/:secret", notAllowed);
  app.delete("/mcp", notAllowed);
  app.delete("/mcp/:secret", notAllowed);

  await new Promise<void>((resolve) => {
    app.listen(opts.port, opts.host, () => resolve());
  });
  const shown = opts.host === "0.0.0.0" ? "localhost" : opts.host;
  console.error(`${SERVER_NAME} ${SERVER_VERSION} listening on http://${shown}:${opts.port}/mcp${opts.secret ? "/<secret>" : ""}`);
}
