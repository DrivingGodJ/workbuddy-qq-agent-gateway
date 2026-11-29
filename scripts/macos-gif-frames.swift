import CoreFoundation
import CoreGraphics
import CoreText
import Foundation
import ImageIO
import UniformTypeIdentifiers

struct GifExtractRequest: Decodable {
    let inputPath: String
    let mode: String?
    let maxFrames: Int?
    let frameIndices: [Int]?
    let startRatio: Double?
    let endRatio: Double?
    let outputDir: String
    let maxDimension: Int?
    let quality: Double?
}

struct FrameMeta: Encodable {
    let slot: Int
    let frameIndex: Int
    let timestampMs: Int
    let path: String?
}

struct GifExtractResponse: Encodable {
    let animated: Bool
    let frameCount: Int
    let durationMs: Int
    let width: Int
    let height: Int
    let mode: String
    let layout: String?
    let sheetPath: String?
    let frames: [FrameMeta]
}

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func gifFrameDelayMs(source: CGImageSource, index: Int) -> Int {
    guard let props = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any] else {
        return 100
    }
    let gifProps = props[kCGImagePropertyGIFDictionary] as? [CFString: Any]
    let pngProps = props[kCGImagePropertyPNGDictionary] as? [CFString: Any]
    let rawDelay = (gifProps?[kCGImagePropertyGIFUnclampedDelayTime] as? Double)
        ?? (gifProps?[kCGImagePropertyGIFDelayTime] as? Double)
        ?? (pngProps?[kCGImagePropertyAPNGUnclampedDelayTime] as? Double)
        ?? (pngProps?[kCGImagePropertyAPNGDelayTime] as? Double)
        ?? 0.1
    let normalized = rawDelay < 0.02 ? 0.1 : rawDelay
    return max(20, Int((normalized * 1000.0).rounded()))
}

func gifCanvasSize(source: CGImageSource) -> (width: Int, height: Int) {
    if let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
       let w = props[kCGImagePropertyPixelWidth] as? Int,
       let h = props[kCGImagePropertyPixelHeight] as? Int,
       w > 0, h > 0 {
        return (w, h)
    }
    if let img = CGImageSourceCreateImageAtIndex(source, 0, nil) {
        return (img.width, img.height)
    }
    return (0, 0)
}

func sampleThumbnailVariance(source: CGImageSource, index: Int) -> Double {
    guard let img = CGImageSourceCreateImageAtIndex(source, index, nil) else { return 0 }
    let size = 16
    let graySpace = CGColorSpaceCreateDeviceGray()
    guard let ctx = CGContext(
        data: nil,
        width: size,
        height: size,
        bitsPerComponent: 8,
        bytesPerRow: size,
        space: graySpace,
        bitmapInfo: CGImageAlphaInfo.none.rawValue
    ) else { return 0 }
    ctx.setFillColor(gray: 1.0, alpha: 1.0)
    ctx.fill(CGRect(x: 0, y: 0, width: size, height: size))
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: size, height: size))
    guard let ptr = ctx.data?.assumingMemoryBound(to: UInt8.self) else { return 0 }
    let count = size * size
    var sum = 0.0
    for i in 0..<count {
        sum += Double(ptr[i])
    }
    let mean = sum / Double(count)
    var sq = 0.0
    for i in 0..<count {
        let diff = Double(ptr[i]) - mean
        sq += diff * diff
    }
    return sq / Double(count)
}

func selectKeyframeIndices(
    source: CGImageSource,
    frameCount: Int,
    timestampsMs: [Int],
    totalDurationMs: Int,
    maxFrames: Int,
    explicitIndices: [Int]?,
    startRatio: Double,
    endRatio: Double
) -> [Int] {
    if let explicit = explicitIndices, !explicit.isEmpty {
        var seen = Set<Int>()
        var result: [Int] = []
        for idx in explicit {
            let clamped = max(0, min(frameCount - 1, idx))
            if !seen.contains(clamped) {
                seen.insert(clamped)
                result.append(clamped)
            }
            if result.count >= maxFrames { break }
        }
        if !result.isEmpty { return result }
    }

    let startIdx = startRatio <= 0 ? 0 : max(0, min(frameCount - 1, Int(ceil(Double(frameCount - 1) * startRatio))))
    let endIdx = max(startIdx, min(frameCount - 1, Int(floor(Double(frameCount - 1) * endRatio))))
    let rangeCount = endIdx - startIdx + 1
    let targetCount = min(maxFrames, rangeCount)

    if targetCount <= 1 {
        return [startIdx]
    }
    if rangeCount <= targetCount {
        return Array(startIdx...endIdx)
    }

    var anchors: [Int] = []
    let startTime = timestampsMs[startIdx]
    let endTime = timestampsMs[endIdx]
    let spanTime = endTime - startTime

    for slot in 0..<targetCount {
        let fraction = Double(slot) / Double(targetCount - 1)
        let rawIdx: Int
        if spanTime > 0 && totalDurationMs > 0 {
            let targetMs = Double(startTime) + fraction * Double(spanTime)
            var bestIdx = startIdx
            var bestDist = Double.greatestFiniteMagnitude
            for idx in startIdx...endIdx {
                let dist = abs(Double(timestampsMs[idx]) - targetMs)
                if dist < bestDist {
                    bestDist = dist
                    bestIdx = idx
                }
            }
            rawIdx = bestIdx
        } else {
            rawIdx = startIdx + Int((fraction * Double(rangeCount - 1)).rounded())
        }
        anchors.append(rawIdx)
    }

    // Ensure strictly increasing indices within [startIdx, endIdx].
    for i in 1..<anchors.count {
        if anchors[i] <= anchors[i - 1] {
            anchors[i] = min(endIdx, anchors[i - 1] + 1)
        }
    }
    if anchors.last! > endIdx {
        anchors[anchors.count - 1] = endIdx
    }
    for i in stride(from: anchors.count - 2, through: 0, by: -1) {
        if anchors[i] >= anchors[i + 1] {
            anchors[i] = max(startIdx, anchors[i + 1] - 1)
        }
    }

    // Avoid fade-in blank frames when a visually richer neighbor exists.
    var varianceCache: [Int: Double] = [:]
    func variance(_ idx: Int) -> Double {
        if let cached = varianceCache[idx] { return cached }
        let v = sampleThumbnailVariance(source: source, index: idx)
        varianceCache[idx] = v
        return v
    }

    for i in 0..<anchors.count {
        let current = anchors[i]
        let lowerBound = i == 0 ? startIdx : anchors[i - 1] + 1
        let upperBound = i == anchors.count - 1 ? endIdx : anchors[i + 1] - 1
        if lowerBound > upperBound { continue }
        let currentVar = variance(current)
        if currentVar < 12.0 {
            var bestIdx = current
            var bestVar = currentVar
            for candidate in [current + 1, current - 1, min(upperBound, current + 2)] {
                if candidate >= lowerBound && candidate <= upperBound {
                    let v = variance(candidate)
                    if v > bestVar {
                        bestVar = v
                        bestIdx = candidate
                    }
                }
            }
            anchors[i] = bestIdx
        }
    }

    return anchors
}

func makeRGBContext(width: Int, height: Int, fillColor: CGColor) -> CGContext? {
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { return nil }
    ctx.interpolationQuality = .high
    ctx.setFillColor(fillColor)
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    return ctx
}

func drawBadge(in ctx: CGContext, text: String, tileRect: CGRect) {
    let fontSize = max(11.0, min(18.0, tileRect.width * 0.068))
    let font = CTFontCreateWithName("Helvetica-Bold" as CFString, fontSize, nil)
    let attrs: [NSAttributedString.Key: Any] = [
        NSAttributedString.Key(kCTFontAttributeName as String): font,
        NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray: 1.0, alpha: 1.0)
    ]
    let attrString = NSAttributedString(string: text, attributes: attrs)
    let line = CTLineCreateWithAttributedString(attrString)
    var ascent: CGFloat = 0
    var descent: CGFloat = 0
    var leading: CGFloat = 0
    let textWidth = CGFloat(CTLineGetTypographicBounds(line, &ascent, &descent, &leading))

    let hPad = max(5.0, fontSize * 0.45)
    let vPad = max(2.5, fontSize * 0.22)
    let margin = max(4.0, fontSize * 0.35)
    let badgeW = min(tileRect.width - margin * 2.0, textWidth + hPad * 2.0)
    let badgeH = ascent + descent + vPad * 2.0
    if badgeW <= 8 || badgeH <= 6 { return }

    let badgeRect = CGRect(
        x: tileRect.minX + margin,
        y: tileRect.maxY - margin - badgeH,
        width: badgeW,
        height: badgeH
    )

    ctx.saveGState()
    let bgPath = CGPath(roundedRect: badgeRect, cornerWidth: 4.0, cornerHeight: 4.0, transform: nil)
    ctx.addPath(bgPath)
    ctx.setFillColor(CGColor(red: 0.08, green: 0.08, blue: 0.08, alpha: 0.80))
    ctx.fillPath()
    ctx.textMatrix = .identity
    ctx.textPosition = CGPoint(x: badgeRect.minX + hPad, y: badgeRect.minY + vPad + descent)
    CTLineDraw(line, ctx)
    ctx.restoreGState()
}

func writeJPEG(_ image: CGImage, to url: URL, quality: Double) throws {
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
        throw NSError(domain: "GifFrames", code: 2, userInfo: [NSLocalizedDescriptionKey: "Failed to create JPEG destination"])
    }
    let props: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: quality]
    CGImageDestinationAddImage(dest, image, props as CFDictionary)
    if !CGImageDestinationFinalize(dest) {
        throw NSError(domain: "GifFrames", code: 3, userInfo: [NSLocalizedDescriptionKey: "Failed to finalize JPEG output"])
    }
}

func aspectFitRect(sourceWidth: Int, sourceHeight: Int, in rect: CGRect) -> CGRect {
    guard sourceWidth > 0, sourceHeight > 0 else { return rect }
    let scale = min(rect.width / CGFloat(sourceWidth), rect.height / CGFloat(sourceHeight))
    let w = CGFloat(sourceWidth) * scale
    let h = CGFloat(sourceHeight) * scale
    return CGRect(
        x: rect.minX + (rect.width - w) * 0.5,
        y: rect.minY + (rect.height - h) * 0.5,
        width: w,
        height: h
    )
}

func sheetGrid(count: Int) -> (cols: Int, rows: Int) {
    switch count {
    case 1: return (1, 1)
    case 2: return (2, 1)
    case 3: return (3, 1)
    case 4: return (2, 2)
    case 5...6: return (3, 2)
    default: return (3, 3)
    }
}

guard CommandLine.arguments.count >= 2,
      let requestData = CommandLine.arguments[1].data(using: .utf8) else {
    fail("Missing JSON argument")
}

let request = try JSONDecoder().decode(GifExtractRequest.self, from: requestData)
let mode = (request.mode == "frames") ? "frames" : "sheet"
let maxFrames = max(2, min(9, request.maxFrames ?? 9))
let startRatio = max(0.0, min(0.95, request.startRatio ?? 0.0))
let endRatio = max(startRatio + 0.05, min(1.0, request.endRatio ?? 1.0))
let maxDimension = max(256, min(1280, request.maxDimension ?? 1200))
let quality = max(0.35, min(0.95, request.quality ?? 0.78))

let inputURL = URL(fileURLWithPath: request.inputPath)
guard let source = CGImageSourceCreateWithURL(inputURL as CFURL, nil) else {
    fail("Failed to open image file: \(request.inputPath)")
}

let frameCount = CGImageSourceGetCount(source)
let (canvasWidth, canvasHeight) = gifCanvasSize(source: source)
guard frameCount > 0 else {
    fail("Image contains 0 frames: \(request.inputPath)")
}

var timestampsMs: [Int] = []
var totalDurationMs = 0
for i in 0..<frameCount {
    timestampsMs.append(totalDurationMs)
    totalDurationMs += gifFrameDelayMs(source: source, index: i)
}

let encoder = JSONEncoder()
encoder.outputFormatting = [.withoutEscapingSlashes]

if frameCount <= 1 {
    let response = GifExtractResponse(
        animated: false,
        frameCount: frameCount,
        durationMs: totalDurationMs,
        width: canvasWidth,
        height: canvasHeight,
        mode: mode,
        layout: nil,
        sheetPath: nil,
        frames: []
    )
    print(String(decoding: try encoder.encode(response), as: UTF8.self))
    exit(0)
}

let outputDirURL = URL(fileURLWithPath: request.outputDir, isDirectory: true)
try FileManager.default.createDirectory(at: outputDirURL, withIntermediateDirectories: true)

let selectedIndices = selectKeyframeIndices(
    source: source,
    frameCount: frameCount,
    timestampsMs: timestampsMs,
    totalDurationMs: totalDurationMs,
    maxFrames: maxFrames,
    explicitIndices: request.frameIndices,
    startRatio: startRatio,
    endRatio: endRatio
)

let whiteColor = CGColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
let gutterColor = CGColor(red: 0.15, green: 0.15, blue: 0.15, alpha: 1.0)

if mode == "sheet" {
    let (cols, rows) = sheetGrid(count: selectedIndices.count)
    let gutter = 6
    let srcW = max(1, canvasWidth)
    let srcH = max(1, canvasHeight)
    let maxCanvasW = maxDimension - gutter * (cols - 1)
    let maxCanvasH = maxDimension - gutter * (rows - 1)
    let maxTileW = max(120, maxCanvasW / cols)
    let maxTileH = max(120, maxCanvasH / rows)
    let targetTileBase = min(maxTileW, maxTileH, max(srcW, srcH, 320))
    let aspectScale = min(Double(targetTileBase) / Double(srcW), Double(targetTileBase) / Double(srcH))
    let tileW = max(120, Int((Double(srcW) * aspectScale).rounded()))
    let tileH = max(120, Int((Double(srcH) * aspectScale).rounded()))
    let sheetW = cols * tileW + gutter * (cols - 1)
    let sheetH = rows * tileH + gutter * (rows - 1)

    guard let ctx = makeRGBContext(width: sheetW, height: sheetH, fillColor: gutterColor) else {
        fail("Failed to allocate sheet graphics context")
    }

    var metas: [FrameMeta] = []
    for (slotZero, frameIdx) in selectedIndices.enumerated() {
        let col = slotZero % cols
        let row = slotZero / cols
        let tileX = CGFloat(col * (tileW + gutter))
        let tileY = CGFloat(sheetH - (row + 1) * tileH - row * gutter)
        let tileRect = CGRect(x: tileX, y: tileY, width: CGFloat(tileW), height: CGFloat(tileH))

        ctx.setFillColor(whiteColor)
        ctx.fill(tileRect)
        if let cgImage = CGImageSourceCreateImageAtIndex(source, frameIdx, nil) {
            let drawRect = aspectFitRect(sourceWidth: cgImage.width, sourceHeight: cgImage.height, in: tileRect)
            ctx.draw(cgImage, in: drawRect)
        }
        let tSec = String(format: "%.1fs", Double(timestampsMs[frameIdx]) / 1000.0)
        drawBadge(in: ctx, text: "#\(slotZero + 1) \(tSec)", tileRect: tileRect)
        metas.append(FrameMeta(slot: slotZero + 1, frameIndex: frameIdx, timestampMs: timestampsMs[frameIdx], path: nil))
    }

    guard let sheetImage = ctx.makeImage() else {
        fail("Failed to render sheet image")
    }
    let sheetURL = outputDirURL.appendingPathComponent("sheet.jpg")
    try writeJPEG(sheetImage, to: sheetURL, quality: quality)

    let response = GifExtractResponse(
        animated: true,
        frameCount: frameCount,
        durationMs: totalDurationMs,
        width: canvasWidth,
        height: canvasHeight,
        mode: "sheet",
        layout: "\(cols)x\(rows)",
        sheetPath: sheetURL.path,
        frames: metas
    )
    print(String(decoding: try encoder.encode(response), as: UTF8.self))
} else {
    let frameMaxDim = min(maxDimension, 768)
    var metas: [FrameMeta] = []
    for (slotZero, frameIdx) in selectedIndices.enumerated() {
        guard let cgImage = CGImageSourceCreateImageAtIndex(source, frameIdx, nil) else {
            fail("Failed to decode frame \(frameIdx)")
        }
        let srcW = max(1, cgImage.width)
        let srcH = max(1, cgImage.height)
        let scale = min(1.0, Double(frameMaxDim) / Double(max(srcW, srcH)))
        let outW = max(64, Int((Double(srcW) * scale).rounded()))
        let outH = max(64, Int((Double(srcH) * scale).rounded()))
        guard let ctx = makeRGBContext(width: outW, height: outH, fillColor: whiteColor) else {
            fail("Failed to allocate frame graphics context")
        }
        let fullRect = CGRect(x: 0, y: 0, width: CGFloat(outW), height: CGFloat(outH))
        ctx.draw(cgImage, in: fullRect)
        let tSec = String(format: "%.1fs", Double(timestampsMs[frameIdx]) / 1000.0)
        drawBadge(in: ctx, text: "#\(slotZero + 1) \(tSec)", tileRect: fullRect)
        guard let rendered = ctx.makeImage() else {
            fail("Failed to finalize frame image")
        }
        let filename = String(format: "frame-%02d.jpg", slotZero + 1)
        let frameURL = outputDirURL.appendingPathComponent(filename)
        try writeJPEG(rendered, to: frameURL, quality: quality)
        metas.append(FrameMeta(slot: slotZero + 1, frameIndex: frameIdx, timestampMs: timestampsMs[frameIdx], path: frameURL.path))
    }

    let response = GifExtractResponse(
        animated: true,
        frameCount: frameCount,
        durationMs: totalDurationMs,
        width: canvasWidth,
        height: canvasHeight,
        mode: "frames",
        layout: nil,
        sheetPath: nil,
        frames: metas
    )
    print(String(decoding: try encoder.encode(response), as: UTF8.self))
}
