import Foundation
import Photos
import UIKit
import Vision

enum PhotosVisionTools {
    static func runOCR(on cgImage: CGImage) async throws -> String {
        try await withCheckedThrowingContinuation { cont in
            let req = VNRecognizeTextRequest { request, error in
                if let error {
                    cont.resume(throwing: error)
                    return
                }
                let lines = (request.results as? [VNRecognizedTextObservation] ?? [])
                    .compactMap { $0.topCandidates(1).first?.string }
                cont.resume(returning: lines.joined(separator: "\n"))
            }
            req.recognitionLevel = .accurate
            req.usesLanguageCorrection = true
            let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
            do {
                try handler.perform([req])
            } catch {
                cont.resume(throwing: error)
            }
        }
    }

    private static func requestPhotoAccess() async -> Bool {
        let status = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
        return status == .authorized || status == .limited
    }

    static func makeTools() -> [ToolDefinition] {
        [
            ToolDefinition(
                name: "ios_photos_recent",
                category: .photosVision,
                description: "List recent photos or screenshots from the iPhone Photo Library with IDs, dates, dimensions, and locations.",
                permission: .read,
                inputSchema: [
                    "type": "object",
                    "properties": [
                        "limit": ["type": "integer", "description": "Number of recent photos (default 10, max 30)."],
                        "screenshotsOnly": ["type": "boolean", "description": "Filter to screenshots only."],
                    ],
                ],
                handler: { args in
                    guard await requestPhotoAccess() else {
                        return .error("Photo Library access not granted on this iPhone.")
                    }
                    let limit = min(30, max(1, (args["limit"] as? Int) ?? 10))
                    let screenshotsOnly = (args["screenshotsOnly"] as? Bool) ?? false

                    let opts = PHFetchOptions()
                    opts.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
                    if screenshotsOnly {
                        opts.predicate = NSPredicate(
                            format: "(mediaSubtype & %d) != 0",
                            PHAssetMediaSubtype.photoScreenshot.rawValue
                        )
                    }
                    opts.fetchLimit = limit

                    let assets = PHAsset.fetchAssets(with: .image, options: opts)
                    if assets.count == 0 {
                        return .ok("No matching photos found.")
                    }
                    let fmt = ISO8601DateFormatter()
                    var lines: [String] = []
                    assets.enumerateObjects { asset, _, _ in
                        let date = asset.creationDate.map { fmt.string(from: $0) } ?? "unknown"
                        let kind = asset.mediaSubtypes.contains(.photoScreenshot) ? "screenshot" : "photo"
                        lines.append("- [\(asset.localIdentifier)] \(kind) \(asset.pixelWidth)x\(asset.pixelHeight) | \(date)")
                    }
                    return .ok(lines.joined(separator: "\n"))
                }
            ),
            ToolDefinition(
                name: "ios_vision_ocr",
                category: .photosVision,
                description: "Run on-device Apple Vision OCR on a photo/screenshot by assetId (from ios_photos_recent; defaults to the latest photo) and optionally return a downscaled JPEG.",
                permission: .read,
                inputSchema: [
                    "type": "object",
                    "properties": [
                        "assetId": ["type": "string", "description": "PHAsset localIdentifier; omit to inspect the latest photo."],
                        "includeImage": ["type": "boolean", "description": "Also return a downscaled JPEG image to Poke (default false)."],
                    ],
                ],
                handler: { args in
                    guard await requestPhotoAccess() else {
                        return .error("Photo Library access not granted.")
                    }
                    let asset: PHAsset?
                    if let id = args["assetId"] as? String, !id.isEmpty {
                        asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject
                    } else {
                        let opts = PHFetchOptions()
                        opts.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
                        opts.fetchLimit = 1
                        asset = PHAsset.fetchAssets(with: .image, options: opts).firstObject
                    }
                    guard let target = asset else {
                        return .error("Photo not found.")
                    }

                    let image: UIImage? = await withCheckedContinuation { cont in
                        let reqOpts = PHImageRequestOptions()
                        reqOpts.deliveryMode = .highQualityFormat
                        reqOpts.isNetworkAccessAllowed = true
                        reqOpts.isSynchronous = false
                        PHImageManager.default().requestImage(
                            for: target,
                            targetSize: CGSize(width: 1600, height: 1600),
                            contentMode: .aspectFit,
                            options: reqOpts
                        ) { img, info in
                            let degraded = (info?[PHImageResultIsDegradedKey] as? Bool) ?? false
                            if !degraded {
                                cont.resume(returning: img)
                            }
                        }
                    }

                    guard let uiImg = image, let cg = uiImg.cgImage else {
                        return .error("Could not load image data.")
                    }

                    do {
                        let text = try await runOCR(on: cg)
                        var images: [ToolImage] = []
                        if (args["includeImage"] as? Bool) == true,
                           let jpeg = uiImg.jpegData(compressionQuality: 0.72) {
                            images.append(ToolImage(base64Data: jpeg.base64EncodedString(), mimeType: "image/jpeg"))
                        }
                        return .ok(text.isEmpty ? "(no text recognized in image)" : text, images: images)
                    } catch {
                        return .error("Vision OCR failed: \(error.localizedDescription)")
                    }
                }
            ),
        ]
    }
}
