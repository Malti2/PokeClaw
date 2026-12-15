import Foundation

/// Yamux v0 frame types & flags matching Poke's Piko upstream tunnel protocol.
enum YamuxFrameType: UInt8 {
    case data = 0
    case windowUpdate = 1
    case ping = 2
    case goAway = 3
}

struct YamuxFlags: OptionSet, Sendable {
    let rawValue: UInt16
    static let syn = YamuxFlags(rawValue: 1)
    static let ack = YamuxFlags(rawValue: 2)
    static let fin = YamuxFlags(rawValue: 4)
    static let rst = YamuxFlags(rawValue: 8)
}

struct YamuxHeader: Equatable, Sendable {
    static let size = 12

    let version: UInt8
    let type: YamuxFrameType
    let flags: YamuxFlags
    let streamID: UInt32
    let length: UInt32

    func encode() -> Data {
        var bytes = Data(count: Self.size)
        bytes[0] = version
        bytes[1] = type.rawValue
        bytes[2] = UInt8((flags.rawValue >> 8) & 0xFF)
        bytes[3] = UInt8(flags.rawValue & 0xFF)
        bytes[4] = UInt8((streamID >> 24) & 0xFF)
        bytes[5] = UInt8((streamID >> 16) & 0xFF)
        bytes[6] = UInt8((streamID >> 8) & 0xFF)
        bytes[7] = UInt8(streamID & 0xFF)
        bytes[8] = UInt8((length >> 24) & 0xFF)
        bytes[9] = UInt8((length >> 16) & 0xFF)
        bytes[10] = UInt8((length >> 8) & 0xFF)
        bytes[11] = UInt8(length & 0xFF)
        return bytes
    }

    static func decode(from data: Data) -> YamuxHeader? {
        guard data.count >= Self.size else { return nil }
        let base = data.startIndex
        let version = data[base]
        guard let type = YamuxFrameType(rawValue: data[base + 1]) else { return nil }
        let flags = YamuxFlags(rawValue: (UInt16(data[base + 2]) << 8) | UInt16(data[base + 3]))
        let streamID = (UInt32(data[base + 4]) << 24)
            | (UInt32(data[base + 5]) << 16)
            | (UInt32(data[base + 6]) << 8)
            | UInt32(data[base + 7])
        let length = (UInt32(data[base + 8]) << 24)
            | (UInt32(data[base + 9]) << 16)
            | (UInt32(data[base + 10]) << 8)
            | UInt32(data[base + 11])
        return YamuxHeader(version: version, type: type, flags: flags, streamID: streamID, length: length)
    }
}

/// A single bidirectional Yamux stream carrying one HTTP/1.1 MCP request/response.
actor YamuxStream {
    let id: UInt32
    private weak var session: YamuxSession?
    private var buffer = Data()
    private var remoteClosed = false
    private var localClosed = false
    private var readContinuations: [CheckedContinuation<Data, Never>] = []

    init(id: UInt32, session: YamuxSession) {
        self.id = id
        self.session = session
    }

    func receiveData(_ chunk: Data, fin: Bool) {
        if !chunk.isEmpty {
            buffer.append(chunk)
        }
        if fin {
            remoteClosed = true
        }
        flushReaders()
    }

    func markRemoteClosed() {
        remoteClosed = true
        flushReaders()
    }

    private func flushReaders() {
        while !readContinuations.isEmpty {
            if !buffer.isEmpty {
                let data = buffer
                buffer.removeAll(keepingCapacity: true)
                let cont = readContinuations.removeFirst()
                cont.resume(returning: data)
            } else if remoteClosed {
                let cont = readContinuations.removeFirst()
                cont.resume(returning: Data())
            } else {
                break
            }
        }
    }

    func read() async -> Data {
        if !buffer.isEmpty {
            let data = buffer
            buffer.removeAll(keepingCapacity: true)
            if let session, data.count > 0 {
                await session.sendWindowUpdate(streamID: id, delta: UInt32(data.count))
            }
            return data
        }
        if remoteClosed {
            return Data()
        }
        let chunk = await withCheckedContinuation { cont in
            readContinuations.append(cont)
        }
        if let session, !chunk.isEmpty {
            await session.sendWindowUpdate(streamID: id, delta: UInt32(chunk.count))
        }
        return chunk
    }

    func write(_ data: Data) async throws {
        guard !localClosed, let session else { return }
        let chunkSize = 32 * 1024
        var offset = 0
        while offset < data.count {
            let end = min(offset + chunkSize, data.count)
            let slice = data.subdata(in: offset..<end)
            try await session.sendDataFrame(streamID: id, payload: slice)
            offset = end
        }
    }

    func close() async {
        guard !localClosed else { return }
        localClosed = true
        if let session {
            try? await session.sendFin(streamID: id)
            await session.removeStream(id: id)
        }
    }
}

/// Native Swift Yamux v0 session running over a `URLSessionWebSocketTask`.
actor YamuxSession {
    private let ws: URLSessionWebSocketTask
    private var streams: [UInt32: YamuxStream] = [:]
    private var incomingBuffer = Data()
    private var closed = false
    private var keepAliveTask: Task<Void, Never>?
    private var receiveTask: Task<Void, Never>?
    private var pingSeq: UInt32 = 1

    private let onStream: @Sendable (YamuxStream) async -> Void
    private let onClosed: @Sendable (Error?) async -> Void

    init(
        webSocket: URLSessionWebSocketTask,
        onStream: @escaping @Sendable (YamuxStream) async -> Void,
        onClosed: @escaping @Sendable (Error?) async -> Void
    ) {
        self.ws = webSocket
        self.onStream = onStream
        self.onClosed = onClosed
    }

    func start() {
        receiveTask = Task { [weak self] in
            await self?.readLoop()
        }
        keepAliveTask = Task { [weak self] in
            await self?.keepAliveLoop()
        }
    }

    func close() async {
        guard !closed else { return }
        closed = true
        keepAliveTask?.cancel()
        receiveTask?.cancel()
        let header = YamuxHeader(version: 0, type: .goAway, flags: [], streamID: 0, length: 0)
        try? await ws.send(.data(header.encode()))
        ws.cancel(with: .goingAway, reason: nil)
        for stream in streams.values {
            await stream.markRemoteClosed()
        }
        streams.removeAll()
    }

    func removeStream(id: UInt32) {
        streams.removeValue(forKey: id)
    }

    func sendDataFrame(streamID: UInt32, payload: Data) async throws {
        guard !closed else { return }
        let header = YamuxHeader(
            version: 0,
            type: .data,
            flags: [],
            streamID: streamID,
            length: UInt32(payload.count)
        )
        var frame = header.encode()
        frame.append(payload)
        try await ws.send(.data(frame))
    }

    func sendWindowUpdate(streamID: UInt32, delta: UInt32) async {
        guard !closed, delta > 0 else { return }
        let header = YamuxHeader(version: 0, type: .windowUpdate, flags: [], streamID: streamID, length: delta)
        try? await ws.send(.data(header.encode()))
    }

    func sendFin(streamID: UInt32) async throws {
        guard !closed else { return }
        let header = YamuxHeader(version: 0, type: .data, flags: [.fin], streamID: streamID, length: 0)
        try await ws.send(.data(header.encode()))
    }

    private func sendAck(streamID: UInt32) async {
        let header = YamuxHeader(version: 0, type: .windowUpdate, flags: [.ack], streamID: streamID, length: 0)
        try? await ws.send(.data(header.encode()))
    }

    private func keepAliveLoop() async {
        while !closed && !Task.isCancelled {
            try? await Task.sleep(nanoseconds: 25_000_000_000)
            if closed || Task.isCancelled { break }
            let seq = pingSeq
            pingSeq &+= 1
            let header = YamuxHeader(version: 0, type: .ping, flags: [.syn], streamID: 0, length: seq)
            try? await ws.send(.data(header.encode()))
        }
    }

    private func readLoop() async {
        var disconnectError: Error?
        while !closed && !Task.isCancelled {
            do {
                let message = try await ws.receive()
                switch message {
                case .data(let data):
                    incomingBuffer.append(data)
                case .string(let text):
                    if let d = text.data(using: .utf8) {
                        incomingBuffer.append(d)
                    }
                @unknown default:
                    break
                }
                await drainFrames()
            } catch {
                disconnectError = error
                break
            }
        }
        let wasClosed = closed
        closed = true
        keepAliveTask?.cancel()
        for stream in streams.values {
            await stream.markRemoteClosed()
        }
        streams.removeAll()
        if !wasClosed {
            await onClosed(disconnectError)
        }
    }

    private func drainFrames() async {
        while incomingBuffer.count >= YamuxHeader.size {
            guard let header = YamuxHeader.decode(from: incomingBuffer) else {
                incomingBuffer.removeAll()
                return
            }
            let payloadLen = (header.type == .data) ? Int(header.length) : 0
            let totalLen = YamuxHeader.size + payloadLen
            guard incomingBuffer.count >= totalLen else { return }

            let payload: Data
            if payloadLen > 0 {
                payload = incomingBuffer.subdata(in: YamuxHeader.size..<totalLen)
            } else {
                payload = Data()
            }
            incomingBuffer.removeSubrange(0..<totalLen)

            await handleFrame(header: header, payload: payload)
        }
    }

    private func handleFrame(header: YamuxHeader, payload: Data) async {
        switch header.type {
        case .ping:
            if header.flags.contains(.syn) {
                let pong = YamuxHeader(version: 0, type: .ping, flags: [.ack], streamID: 0, length: header.length)
                try? await ws.send(.data(pong.encode()))
            }
        case .goAway:
            closed = true
        case .windowUpdate:
            if header.flags.contains(.syn) {
                let stream = getOrCreateStream(id: header.streamID)
                await sendAck(streamID: header.streamID)
                let handler = onStream
                Task { await handler(stream) }
            }
            if header.flags.contains(.fin) || header.flags.contains(.rst) {
                if let stream = streams[header.streamID] {
                    await stream.markRemoteClosed()
                }
            }
        case .data:
            let isNew = header.flags.contains(.syn) && streams[header.streamID] == nil
            let stream = getOrCreateStream(id: header.streamID)
            if isNew {
                await sendAck(streamID: header.streamID)
            }
            let isFin = header.flags.contains(.fin) || header.flags.contains(.rst)
            await stream.receiveData(payload, fin: isFin)
            if isNew {
                let handler = onStream
                Task { await handler(stream) }
            }
        }
    }

    private func getOrCreateStream(id: UInt32) -> YamuxStream {
        if let existing = streams[id] { return existing }
        let stream = YamuxStream(id: id, session: self)
        streams[id] = stream
        return stream
    }
}
