import XCTest
@testable import PokeClawMobile

final class PokeClawMobileTests: XCTestCase {
    func testYamuxHeaderRoundTrip() {
        let original = YamuxHeader(
            version: 0,
            type: .data,
            flags: [.syn, .ack],
            streamID: 42,
            length: 1024
        )
        let encoded = original.encode()
        XCTAssertEqual(encoded.count, YamuxHeader.size)
        let decoded = YamuxHeader.decode(from: encoded)
        XCTAssertEqual(decoded, original)
    }

    func testHTTPHeaderParsingAndResponseEncoding() throws {
        let raw = Data("POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 2".utf8)
        let parsed = try HTTPStreamCodec.parseHeaderBlock(raw)
        XCTAssertEqual(parsed.method, "POST")
        XCTAssertEqual(parsed.path, "/mcp")
        XCTAssertEqual(parsed.headers["content-type"], "application/json")
        XCTAssertEqual(parsed.headers["content-length"], "2")

        let resp = HTTPStreamCodec.encodeResponse(
            status: 200,
            statusText: "OK",
            headers: ["Content-Type": "application/json"],
            body: Data("{\"ok\":true}".utf8)
        )
        let respText = String(data: resp, encoding: .utf8) ?? ""
        XCTAssertTrue(respText.hasPrefix("HTTP/1.1 200 OK\r\n"))
        XCTAssertTrue(respText.contains("Content-Length: 11\r\n"))
        XCTAssertTrue(respText.hasSuffix("\r\n\r\n{\"ok\":true}"))
    }

    func testMCPServerInitializeListAndCall() async throws {
        let tool = ToolDefinition(
            name: "echo_test",
            category: .core,
            description: "Echoes text",
            permission: .read,
            inputSchema: ["type": "object", "properties": ["text": ["type": "string"]]],
            handler: { args in
                .ok("echo:\(args["text"] as? String ?? "")")
            }
        )
        let server = MobileMCPServer(
            listTools: { [tool] },
            onCallTool: { name, args in
                if name == "echo_test" { return await tool.handler(args) }
                return .error("unknown")
            }
        )

        // tools/list
        let listReq = HTTPStreamRequest(
            method: "POST",
            path: "/mcp",
            headers: ["content-type": "application/json"],
            body: Data("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}".utf8)
        )
        let listResp = await server.handleHTTPRequest(listReq)
        let listStr = String(data: listResp, encoding: .utf8) ?? ""
        XCTAssertTrue(listStr.contains("echo_test"))

        // tools/call
        let callReq = HTTPStreamRequest(
            method: "POST",
            path: "/mcp",
            headers: ["content-type": "application/json"],
            body: Data("{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"echo_test\",\"arguments\":{\"text\":\"hello\"}}}".utf8)
        )
        let callResp = await server.handleHTTPRequest(callReq)
        let callStr = String(data: callResp, encoding: .utf8) ?? ""
        XCTAssertTrue(callStr.contains("echo:hello"))
    }

    func testMobileWorkspaceSeedsAndBlocksTraversalAndSymlinks() throws {
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("pokeclaw-ws-\(UUID().uuidString)")
        let outside = FileManager.default.temporaryDirectory.appendingPathComponent("pokeclaw-outside-\(UUID().uuidString).txt")
        defer {
            try? FileManager.default.removeItem(at: tmp)
            try? FileManager.default.removeItem(at: outside)
        }
        try "secret".write(to: outside, atomically: true, encoding: .utf8)

        let ws = MobileWorkspace(rootURL: tmp)
        let files = ws.listFiles()
        XCTAssertTrue(files.contains("MACHINE.md"))
        XCTAssertTrue(files.contains("POKECLAW.md"))
        XCTAssertTrue(files.contains("MEMORY.md"))

        // Traversal blocked
        XCTAssertNil(ws.resolveSafePath("../etc/passwd"))
        XCTAssertNil(ws.resolveSafePath("memory/../../outside.md"))

        // Symlink escape blocked
        let linkURL = tmp.appendingPathComponent("memory/escape.md")
        try FileManager.default.createSymbolicLink(at: linkURL, withDestinationURL: outside)
        XCTAssertNil(ws.resolveSafePath("memory/escape.md"))
        XCTAssertFalse(ws.listFiles().contains("memory/escape.md"))

        // Write + search round-trip
        XCTAssertTrue(ws.writeFile("memory/shortcuts.md", content: "- Morning Routine\n"))
        let hits = ws.search("Morning Routine")
        XCTAssertEqual(hits.count, 1)
        XCTAssertEqual(hits.first?.file, "memory/shortcuts.md")
    }

    func testPokeClientBuildsMobileMessageWithWorkspaceContext() {
        let msg = PokeClient.buildMobileAgentMessage(
            prompt: "Turn on living room lights",
            workspaceNote: "[MACHINE.md]\nDevice: iPhone",
            attachmentContext: "[OCR]\nReceipt"
        )
        XCTAssertTrue(msg.contains("reply_to_mobile"))
        XCTAssertTrue(msg.contains("[MACHINE.md]"))
        XCTAssertTrue(msg.contains("[OCR]"))
        XCTAssertTrue(msg.hasSuffix("Turn on living room lights"))
    }

    func testToolRegistryCategoryToggle() {
        let suiteName = "pokeclaw.test.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let reg = ToolRegistry(defaults: defaults)
        reg.register(ToolDefinition(
            name: "reply_to_mobile",
            category: .core,
            description: "reply",
            permission: .read,
            inputSchema: [:],
            handler: { _ in .ok("ok") }
        ))
        reg.register(ToolDefinition(
            name: "ios_home_control",
            category: .homeBluetooth,
            description: "home",
            permission: .write,
            inputSchema: [:],
            handler: { _ in .ok("ok") }
        ))
        XCTAssertEqual(reg.enabledTools().count, 2)
        reg.setCategoryEnabled(.homeBluetooth, enabled: false)
        XCTAssertEqual(reg.enabledTools().count, 1)
        XCTAssertNil(reg.tool(named: "ios_home_control"))
        // Core category cannot be disabled
        reg.setCategoryEnabled(.core, enabled: false)
        XCTAssertNotNil(reg.tool(named: "reply_to_mobile"))

        // Disabled categories persist across restarts
        let restored = ToolRegistry(defaults: defaults)
        XCTAssertFalse(restored.isCategoryEnabled(.homeBluetooth))
        XCTAssertTrue(restored.isCategoryEnabled(.core))
    }
}
