import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import * as http from "node:http";
import type { AddressInfo } from "node:net";

import type { ImageContent, JsonObject, TextContent, Tool, ToolResultMessage } from "@earendil-works/pi-ai";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
	CallToolRequestSchema,
	ErrorCode,
	ListToolsRequestSchema,
	McpError,
	type CallToolResult,
	type RequestId,
	type Tool as McpTool,
} from "@modelcontextprotocol/sdk/types.js";

export const BRIDGE_SERVER_NAME = "learnharness";

export const MCP_TOOL_PREFIX = `mcp__${BRIDGE_SERVER_NAME}__`;
const LOOPBACK_HOST = "127.0.0.1";
const TOKEN_BYTES = 32;

export type PendingToolCall = { id: string; name: string; arguments: JsonObject };

type BridgeCallbacks = { onCall(): void; onError(error: Error): void; onCancel?(call: PendingToolCall): void; canUseTool?(): boolean };
type CallIdentity = "claude-code" | "bridge";

export const MCP_IDENTITY_ERROR = "claude CLI compatibility error: MCP calls must include a unique claudecode/toolUseId";

export type ToolBridge = {
	mcpConfig: string;
	allowedTools: string[];
	waitForToolCalls(count: number): Promise<PendingToolCall[]>;
	resolveToolCall(call: PendingToolCall, result: ToolResultMessage): boolean;
	getPendingToolCalls(): PendingToolCall[];
	setAcceptingCalls(accepting: boolean, rejectionMessage?: string): void;
	close(): Promise<void>;
};

type ToolCallWaiter = {
	count: number;
	resolve: (calls: PendingToolCall[]) => void;
	reject: (error: Error) => void;
};

export function toolNameToMcp(name: string): string {
	return `${MCP_TOOL_PREFIX}${name}`;
}

export function toolNameFromMcp(name: string): string {
	return name.startsWith(MCP_TOOL_PREFIX) ? name.slice(MCP_TOOL_PREFIX.length) : name;
}

function toMcpContent(block: TextContent | ImageContent): CallToolResult["content"][number] {
	switch (block.type) {
		case "text":
			return { type: "text", text: block.text };

		case "image":
			return { type: "image", data: block.data, mimeType: block.mimeType };
	}
}

function toCallToolResult(result: ToolResultMessage): CallToolResult {
	return { content: result.content.map(toMcpContent), isError: result.isError };
}

function toMcpTool(tool: Tool): McpTool {
	return { name: tool.name, description: tool.description, inputSchema: tool.parameters as McpTool["inputSchema"] };
}

class ToolCallQueue {
	private readonly results = new Map<PendingToolCall, (result: CallToolResult) => void>();
	private waiters: ToolCallWaiter[] = [];

	add(call: PendingToolCall, signal: AbortSignal, onCancel?: (call: PendingToolCall) => void): Promise<CallToolResult> {
		const result = new Promise<CallToolResult>((resolve) => {
			const cancel = () => {
				const settle = this.results.get(call);
				if (!settle) return;
				settle({ content: [{ type: "text", text: "MCP request cancelled" }], isError: true });
				onCancel?.(call);
			};
			this.results.set(call, (result) => {
				this.results.delete(call);
				signal.removeEventListener("abort", cancel);
				resolve(result);
			});
			signal.addEventListener("abort", cancel, { once: true });
			if (signal.aborted) cancel();
		});

		this.wakeWaiters();

		return result;
	}

	waitFor(count: number): Promise<PendingToolCall[]> {
		return new Promise((resolve, reject) => {
			this.waiters.push({ count, resolve, reject });
			this.wakeWaiters();
		});
	}

	resolve(call: PendingToolCall, result: ToolResultMessage): boolean {
		const settle = this.results.get(call);
		if (!settle) return false;
		settle(toCallToolResult(result));
		return true;
	}

	list(): PendingToolCall[] {
		return [...this.results.keys()];
	}

	clear(): void {
		for (const settle of this.results.values()) {
			settle({ content: [{ type: "text", text: "MCP bridge closed" }], isError: true });
		}

		for (const waiter of this.waiters) waiter.reject(new Error("claude-code tool bridge closed"));
		this.waiters = [];
	}

	private wakeWaiters(): void {
		const calls = this.list();

		const ready = this.waiters.filter((waiter) => calls.length >= waiter.count);
		this.waiters = this.waiters.filter((waiter) => calls.length < waiter.count);

		for (const waiter of ready) waiter.resolve(calls);
	}
}

// Low-level Server on purpose: McpServer.registerTool only takes zod schemas, and pi tools carry
// JSON Schema that must reach the CLI unchanged.
function createMcpServer(
	tools: Tool[],
	queue: ToolCallQueue,
	seenIds: Set<string>,
	identity: CallIdentity,
	callGate: () => { accepting: boolean; rejectionMessage: string },
	callbacks?: BridgeCallbacks,
	toolRequests?: Set<RequestId>,
): Server {
	const server = new Server({ name: BRIDGE_SERVER_NAME, version: "1.0.0" }, { capabilities: { tools: {} } });

	server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: tools.map(toMcpTool) }));

	server.setRequestHandler(CallToolRequestSchema, (request, extra) => {
		toolRequests?.add(extra.requestId);
		if (callbacks?.canUseTool?.() === false) throw new McpError(ErrorCode.InvalidRequest, "Tool request cancelled");
		const gate = callGate();
		if (!gate.accepting) {
			return { content: [{ type: "text", text: gate.rejectionMessage }], isError: true };
		}
		const id = identity === "bridge" ? randomUUID() : request.params._meta?.["claudecode/toolUseId"];
		if (typeof id !== "string" || !id.trim() || seenIds.has(id)) {
			const error = new McpError(ErrorCode.InvalidParams, MCP_IDENTITY_ERROR);
			callbacks?.onError(error);
			throw error;
		}
		if (!tools.some((tool) => tool.name === request.params.name)) {
			const client = identity === "claude-code" ? "claude CLI" : "The MCP client";
			const error = new McpError(ErrorCode.InvalidParams, `${client} requested an undeclared harness tool`);
			callbacks?.onError(error);
			throw error;
		}
		seenIds.add(id);
		const result = queue.add({ id, name: request.params.name, arguments: (request.params.arguments ?? {}) as JsonObject }, extra.signal, callbacks?.onCancel);
		callbacks?.onCall();
		return result;
	});

	return server;
}

function isAuthorized(header: string | undefined, expected: Buffer): boolean {
	if (header === undefined) return false;

	const actual = Buffer.from(header);
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

type SessionEntry = { server: Server; transport: StreamableHTTPServerTransport };

function createHttpServer(
	authorization: string,
	createSession: (toolRequests?: Set<RequestId>) => Server,
	sessions: Map<string, SessionEntry>,
	inFlight: Set<Server>,
	isClosed: () => boolean,
	canUseTool?: () => boolean,
): http.Server {
	const expected = Buffer.from(authorization);

	const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
		if (!isAuthorized(req.headers.authorization, expected)) {
			res.writeHead(401).end();
			return;
		}
		if (isClosed()) {
			res.writeHead(503).end();
			return;
		}
		const rawSessionId = req.headers["mcp-session-id"];
		const sessionId = typeof rawSessionId === "string" ? rawSessionId : undefined;
		if (sessionId) {
			const existing = sessions.get(sessionId);
			if (!existing) {
				res.writeHead(404, { "Content-Type": "application/json" }).end(JSON.stringify({
					jsonrpc: "2.0",
					error: { code: -32001, message: "Session not found" },
					id: null,
				}));
				return;
			}
			await existing.transport.handleRequest(req, res);
			return;
		}
		if (req.method !== "POST") {
			res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({
				jsonrpc: "2.0",
				error: { code: -32000, message: "Bad Request: missing mcp-session-id" },
				id: null,
			}));
			return;
		}
		// JSON-RPC request ids are local to each transport, unlike tool-use ids.
		const toolRequests = canUseTool ? new Set<RequestId>() : undefined;
		const server = createSession(toolRequests);
		inFlight.add(server);
		let registeredId: string | undefined;
		const transport = new StreamableHTTPServerTransport({
			sessionIdGenerator: () => randomUUID(),
			onsessioninitialized: (id) => {
				if (isClosed()) return;
				registeredId = id;
				sessions.set(id, entry);
			},
		});
		if (canUseTool) {
			const send = transport.send.bind(transport);
			// MCP awaits the tool promise before sending its response. Guard that
			// response too, since delivering it lets the live CLI resume inference.
			transport.send = async (message, options) => {
				if ("id" in message && message.id !== undefined && !("method" in message) && toolRequests?.delete(message.id) && !canUseTool()) return;
				return send(message, options);
			};
		}
		const entry: SessionEntry = { server, transport };
		transport.onclose = () => {
			if (registeredId && sessions.get(registeredId) === entry) sessions.delete(registeredId);
			void server.close().catch(() => {});
		};
		try {
			await server.connect(transport);
			if (isClosed()) {
				res.writeHead(503).end();
				return;
			}
			await transport.handleRequest(req, res);
		} finally {
			inFlight.delete(server);
			if (!registeredId || isClosed()) {
				if (registeredId && sessions.get(registeredId) === entry) sessions.delete(registeredId);
				await server.close().catch(() => {});
			}
		}
	};

	const server = http.createServer((req, res) => {
		handle(req, res).catch((error: unknown) => {
			if (canUseTool?.() !== false) console.error("claude-code tool bridge request failed", error);

			if (!res.headersSent) res.writeHead(500);
			res.end();
		});
	});
	// Held learner-question MCP calls stay open well past Node's default 5-minute requestTimeout.
	server.requestTimeout = 0;
	server.timeout = 0;
	return server;
}

function listen(server: http.Server): Promise<AddressInfo> {
	return new Promise((resolve, reject) => {
		server.once("error", reject);

		server.listen(0, LOOPBACK_HOST, () => resolve(server.address() as AddressInfo));
	});
}

function closeHttpServer(server: http.Server): Promise<void> {
	server.closeAllConnections();

	return new Promise((resolve, reject) => {
		server.close((error) => {
			if (error) reject(error);
			else resolve();
		});
	});
}

function toMcpConfig(port: number, authorization: string): string {
	const server = { type: "http", url: `http://${LOOPBACK_HOST}:${port}/mcp`, headers: { Authorization: authorization } };

	return JSON.stringify({ mcpServers: { [BRIDGE_SERVER_NAME]: server } });
}

const DEFAULT_REJECTION_MESSAGE = "Tool calls are currently disabled.";

export async function createToolBridge(tools: Tool[], callbacks?: BridgeCallbacks, identity: CallIdentity = "claude-code"): Promise<ToolBridge> {
	const authorization = `Bearer ${randomBytes(TOKEN_BYTES).toString("hex")}`;

	let acceptingCalls = true;
	let rejectionMessage = DEFAULT_REJECTION_MESSAGE;
	let closed = false;
	const queue = new ToolCallQueue();
	const seenIds = new Set<string>();
	const sessions = new Map<string, SessionEntry>();
	const inFlight = new Set<Server>();
	const httpServer = createHttpServer(
		authorization,
		(toolRequests) => createMcpServer(tools, queue, seenIds, identity, () => ({ accepting: acceptingCalls, rejectionMessage }), callbacks, toolRequests),
		sessions,
		inFlight,
		() => closed,
		callbacks?.canUseTool,
	);
	const { port } = await listen(httpServer);

	return {
		mcpConfig: toMcpConfig(port, authorization),
		allowedTools: tools.map((tool) => toolNameToMcp(tool.name)),
		waitForToolCalls: (count) => queue.waitFor(count),
		resolveToolCall: (call, result) => queue.resolve(call, result),
		getPendingToolCalls: () => queue.list(),
		setAcceptingCalls: (accepting, message = DEFAULT_REJECTION_MESSAGE) => {
			acceptingCalls = accepting;
			rejectionMessage = message;
		},
		close: async () => {
			closed = true;
			queue.clear();
			const active = new Set<Server>([...inFlight, ...Array.from(sessions.values(), ({ server }) => server)]);
			sessions.clear();
			inFlight.clear();
			try { await Promise.allSettled([...active].map((server) => server.close())); }
			finally { await closeHttpServer(httpServer); }
		},
	};
}
