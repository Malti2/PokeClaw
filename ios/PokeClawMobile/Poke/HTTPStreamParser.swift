import Foundation

struct HTTPStreamRequest: Equatable, Sendable {
    let method: String
    let path: String
    let headers: [String: String]
    let body: Data
}

enum HTTPStreamCodec {
    private static let headerTerminator = Data("\r\n\r\n".utf8)
    private static let crlf = Data("\r\n".utf8)
    private static let maxHeaderBytes = 64 * 1024
    private static let maxBodyBytes = 16 * 1024 * 1024

    static func readRequest(from stream: YamuxStream) async throws -> HTTPStreamRequest {
        var buffer = Data()
        var headerRange: Range<Data.Index>?

        while headerRange == nil {
            let chunk = await stream.read()
            if chunk.isEmpty { break }
            buffer.append(chunk)
            if buffer.count > maxHeaderBytes {
                throw NSError(domain: "HTTPStreamCodec", code: 431, userInfo: [NSLocalizedDescriptionKey: "HTTP headers too large"])
            }
            headerRange = buffer.range(of: headerTerminator)
        }

        guard let range = headerRange else {
            throw NSError(domain: "HTTPStreamCodec", code: 400, userInfo: [NSLocalizedDescriptionKey: "Incomplete HTTP request"])
        }

        let headerData = buffer.subdata(in: 0..<range.lowerBound)
        var remainder = buffer.subdata(in: range.upperBound..<buffer.count)

        let parsed = try parseHeaderBlock(headerData)

        let body: Data
        if let clStr = parsed.headers["content-length"], let contentLength = Int(clStr), contentLength > 0 {
            guard contentLength <= maxBodyBytes else {
                throw NSError(domain: "HTTPStreamCodec", code: 413, userInfo: [NSLocalizedDescriptionKey: "Body too large"])
            }
            while remainder.count < contentLength {
                let chunk = await stream.read()
                if chunk.isEmpty { break }
                remainder.append(chunk)
            }
            body = remainder.prefix(contentLength)
        } else if let te = parsed.headers["transfer-encoding"], te.lowercased().contains("chunked") {
            body = try await readChunkedBody(stream: stream, initial: remainder)
        } else {
            body = remainder
        }

        return HTTPStreamRequest(
            method: parsed.method,
            path: parsed.path,
            headers: parsed.headers,
            body: body
        )
    }

    static func parseHeaderBlock(_ data: Data) throws -> (method: String, path: String, headers: [String: String]) {
        guard let text = String(data: data, encoding: .utf8) else {
            throw NSError(domain: "HTTPStreamCodec", code: 400, userInfo: [NSLocalizedDescriptionKey: "Invalid UTF-8 headers"])
        }
        let lines = text.components(separatedBy: "\r\n")
        guard let requestLine = lines.first, !requestLine.isEmpty else {
            throw NSError(domain: "HTTPStreamCodec", code: 400, userInfo: [NSLocalizedDescriptionKey: "Empty request line"])
        }
        let parts = requestLine.split(separator: " ", maxSplits: 2)
        guard parts.count >= 2 else {
            throw NSError(domain: "HTTPStreamCodec", code: 400, userInfo: [NSLocalizedDescriptionKey: "Malformed request line"])
        }

        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            guard !line.isEmpty, let idx = line.firstIndex(of: ":") else { continue }
            let key = line[..<idx].trimmingCharacters(in: .whitespaces).lowercased()
            let val = line[line.index(after: idx)...].trimmingCharacters(in: .whitespaces)
            headers[key] = val
        }
        return (String(parts[0]), String(parts[1]), headers)
    }

    private static func readChunkedBody(stream: YamuxStream, initial: Data) async throws -> Data {
        var buf = initial
        var result = Data()

        while true {
            var lineRange = buf.range(of: crlf)
            while lineRange == nil {
                let chunk = await stream.read()
                if chunk.isEmpty { return result }
                buf.append(chunk)
                lineRange = buf.range(of: crlf)
            }
            guard let lr = lineRange else { break }
            let sizeStr = String(data: buf.subdata(in: 0..<lr.lowerBound), encoding: .utf8)?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? "0"
            buf.removeSubrange(0..<lr.upperBound)
            let chunkLen = Int(sizeStr.split(separator: ";").first ?? "0", radix: 16) ?? 0
            if chunkLen <= 0 { break }
            if result.count + chunkLen > maxBodyBytes {
                throw NSError(domain: "HTTPStreamCodec", code: 413, userInfo: [NSLocalizedDescriptionKey: "Chunked body too large"])
            }
            while buf.count < chunkLen + 2 {
                let more = await stream.read()
                if more.isEmpty { break }
                buf.append(more)
            }
            let take = min(chunkLen, buf.count)
            result.append(buf.subdata(in: 0..<take))
            let drop = min(chunkLen + 2, buf.count)
            buf.removeSubrange(0..<drop)
        }
        return result
    }

    static func encodeResponse(
        status: Int,
        statusText: String,
        headers: [String: String] = [:],
        body: Data
    ) -> Data {
        var merged = headers
        if merged["Content-Length"] == nil && merged["content-length"] == nil {
            merged["Content-Length"] = "\(body.count)"
        }
        merged["Connection"] = "close"

        var head = "HTTP/1.1 \(status) \(statusText)\r\n"
        for (k, v) in merged {
            let safeK = k.replacingOccurrences(of: "\r", with: "").replacingOccurrences(of: "\n", with: "")
            let safeV = v.replacingOccurrences(of: "\r", with: "").replacingOccurrences(of: "\n", with: "")
            head += "\(safeK): \(safeV)\r\n"
        }
        head += "\r\n"
        var out = Data(head.utf8)
        out.append(body)
        return out
    }
}
