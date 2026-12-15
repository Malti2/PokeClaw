import Foundation

/// Stateless MCP (Model Context Protocol) JSON-RPC 2.0 HTTP handler.
/// Served directly over Yamux streams opened by Poke's reverse tunnel.
final class MobileMCPServer: @unchecked Sendable {
    typealias ToolCallHandler = @Sendable (String, [String: Any]) async -> ToolResult

    private let listTools: @Sendable () -> [ToolDefinition]
    private let onCallTool: ToolCallHandler

    init(
        listTools: @escaping @Sendable () -> [ToolDefinition],
        onCallTool: @escaping ToolCallHandler
    ) {
        self.listTools = listTools
        self.onCallTool = onCallTool
    }

    func handleHTTPRequest(_ request: HTTPStreamRequest) async -> Data {
        if request.method.uppercased() == "GET" {
            let ok = Data("{\"name\":\"pokeclaw-mobile\",\"status\":\"ok\"}".utf8)
            return HTTPStreamCodec.encodeResponse(
                status: 200,
                statusText: "OK",
                headers: ["Content-Type": "application/json"],
                body: ok
            )
        }

        if request.method.uppercased() == "DELETE" {
            return HTTPStreamCodec.encodeResponse(status: 204, statusText: "No Content", body: Data())
        }

        guard let json = try? JSONSerialization.jsonObject(with: request.body) as? [String: Any] else {
            return jsonRPCError(id: nil, code: -32700, message: "Parse error")
        }

        let id = json["id"]
        let method = json["method"] as? String ?? ""
        let params = json["params"] as? [String: Any] ?? [:]

        switch method {
        case "initialize":
            let result: [String: Any] = [
                "protocolVersion": (params["protocolVersion"] as? String) ?? "2025-03-26",
                "capabilities": ["tools": [String: Any]()],
                "serverInfo": [
                    "name": "pokeclaw-mobile",
                    "version": "1.0.0",
                ],
            ]
            return jsonRPCResult(id: id, result: result)

        case "notifications/initialized", "notifications/cancelled":
            return HTTPStreamCodec.encodeResponse(status: 202, statusText: "Accepted", body: Data())

        case "ping":
            return jsonRPCResult(id: id, result: [String: Any]())

        case "tools/list":
            let defs = listTools().map { tool -> [String: Any] in
                [
                    "name": tool.name,
                    "description": tool.description,
                    "inputSchema": tool.inputSchema,
                ]
            }
            return jsonRPCResult(id: id, result: ["tools": defs])

        case "tools/call":
            guard let name = params["name"] as? String, !name.isEmpty else {
                return jsonRPCError(id: id, code: -32602, message: "Missing tool name")
            }
            let args = params["arguments"] as? [String: Any] ?? [:]
            let toolResult = await onCallTool(name, args)

            var content: [[String: Any]] = [
                ["type": "text", "text": toolResult.output],
            ]
            for img in toolResult.images {
                content.append([
                    "type": "image",
                    "data": img.base64Data,
                    "mimeType": img.mimeType,
                ])
            }
            return jsonRPCResult(id: id, result: [
                "content": content,
                "isError": toolResult.isError,
            ])

        default:
            return jsonRPCError(id: id, code: -32601, message: "Method not found: \(method)")
        }
    }

    private func jsonRPCResult(id: Any?, result: Any) -> Data {
        var payload: [String: Any] = [
            "jsonrpc": "2.0",
            "result": result,
        ]
        if let id { payload["id"] = id }
        let body = (try? JSONSerialization.data(withJSONObject: payload)) ?? Data("{}".utf8)
        return HTTPStreamCodec.encodeResponse(
            status: 200,
            statusText: "OK",
            headers: ["Content-Type": "application/json"],
            body: body
        )
    }

    private func jsonRPCError(id: Any?, code: Int, message: String) -> Data {
        var payload: [String: Any] = [
            "jsonrpc": "2.0",
            "error": ["code": code, "message": message],
        ]
        if let id { payload["id"] = id }
        let body = (try? JSONSerialization.data(withJSONObject: payload)) ?? Data("{}".utf8)
        return HTTPStreamCodec.encodeResponse(
            status: 200,
            statusText: "OK",
            headers: ["Content-Type": "application/json"],
            body: body
        )
    }
}
