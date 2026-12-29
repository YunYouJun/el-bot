import AppKit
import CoreGraphics
import ElBotConsoleCore

@MainActor
enum MenuBarIconRenderer {
    private static var cache: [MenuBarIconState: NSImage] = [:]

    static func image(for state: MenuBarIconState) -> NSImage {
        if let cached = cache[state] {
            return cached
        }
        let rendered = renderImage(for: state)
        cache[state] = rendered
        return rendered
    }

    private static func renderImage(for state: MenuBarIconState) -> NSImage {
        let logicalSize = state == .idle ? NSSize(width: 18, height: 18) : NSSize(width: 21, height: 18)
        let image = NSImage(size: logicalSize)

        for scale in [1, 2, 3] {
            let pixelWidth = Int(logicalSize.width) * scale
            let pixelHeight = Int(logicalSize.height) * scale
            guard let ctx = CGContext(
                data: nil,
                width: pixelWidth,
                height: pixelHeight,
                bitsPerComponent: 8,
                bytesPerRow: 0,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { continue }

            ctx.setAllowsAntialiasing(true)
            ctx.setShouldAntialias(true)
            ctx.translateBy(x: 0, y: CGFloat(pixelHeight))
            ctx.scaleBy(x: CGFloat(scale), y: -CGFloat(scale))

            draw(state: state, in: ctx)

            guard let cgImage = ctx.makeImage() else { continue }
            let rep = NSBitmapImageRep(cgImage: cgImage)
            rep.size = logicalSize
            image.addRepresentation(rep)
        }

        image.size = logicalSize
        image.isTemplate = true
        return image
    }

    private static func draw(state: MenuBarIconState, in ctx: CGContext) {
        let center: CGPoint
        let robotScale: CGFloat
        let robotAlpha: CGFloat

        if state == .idle {
            center = CGPoint(x: 9.0, y: 9.0)
            robotScale = 0.295
            robotAlpha = 1.0
        } else {
            center = CGPoint(x: 8.6, y: 8.8)
            robotScale = 0.29
            robotAlpha = state == .offline ? 0.48 : 1.0
        }

        drawRobotMark(in: ctx, center: center, scale: robotScale, alpha: robotAlpha)
        drawBadge(for: state, in: ctx)
    }

    /// Draws the canonical el-bot mark matching `assets/brand/el-bot-mark.svg` (64×64 viewBox).
    private static func drawRobotMark(in ctx: CGContext, center: CGPoint, scale: CGFloat, alpha: CGFloat) {
        ctx.saveGState()
        ctx.setAlpha(alpha)
        ctx.beginTransparencyLayer(auxiliaryInfo: nil)

        ctx.translateBy(x: center.x, y: center.y)
        ctx.scaleBy(x: scale, y: scale)
        ctx.translateBy(x: -32, y: -31)

        ctx.setFillColor(CGColor(gray: 0, alpha: 1))
        ctx.addPath(CGPath(
            roundedRect: CGRect(x: 6, y: 18, width: 52, height: 38),
            cornerWidth: 10,
            cornerHeight: 10,
            transform: nil
        ))
        ctx.addPath(CGPath(
            roundedRect: CGRect(x: 30, y: 6, width: 4, height: 14),
            cornerWidth: 2,
            cornerHeight: 2,
            transform: nil
        ))
        ctx.fillPath()

        ctx.setBlendMode(.clear)
        ctx.addPath(CGPath(
            roundedRect: CGRect(x: 21, y: 29, width: 4, height: 13),
            cornerWidth: 2,
            cornerHeight: 2,
            transform: nil
        ))
        ctx.addPath(CGPath(
            roundedRect: CGRect(x: 39, y: 29, width: 4, height: 13),
            cornerWidth: 2,
            cornerHeight: 2,
            transform: nil
        ))
        ctx.fillPath()

        ctx.endTransparencyLayer()
        ctx.restoreGState()
    }

    private static func drawBadge(for state: MenuBarIconState, in ctx: CGContext) {
        let black = CGColor(gray: 0, alpha: 1)

        switch state {
        case .idle:
            return

        case .operating:
            let center = CGPoint(x: 16.5, y: 13.3)
            ctx.saveGState()
            ctx.setBlendMode(.clear)
            ctx.addPath(sparklePath(center: center, outerRadius: 4.8, innerWaist: 1.8))
            ctx.fillPath()

            ctx.setBlendMode(.normal)
            ctx.setFillColor(black)
            ctx.addPath(sparklePath(center: center, outerRadius: 3.7, innerWaist: 1.15))
            ctx.fillPath()
            ctx.restoreGState()

        case .paused:
            let center = CGPoint(x: 16.6, y: 13.6)
            ctx.saveGState()
            ctx.setBlendMode(.clear)
            ctx.fillEllipse(in: CGRect(x: center.x - 4.4, y: center.y - 4.4, width: 8.8, height: 8.8))

            ctx.setBlendMode(.normal)
            ctx.setFillColor(black)
            ctx.fillEllipse(in: CGRect(x: center.x - 3.4, y: center.y - 3.4, width: 6.8, height: 6.8))

            ctx.setBlendMode(.clear)
            let barWidth: CGFloat = 1.05
            let barHeight: CGFloat = 3.4
            let barCorner: CGFloat = 0.45
            ctx.addPath(CGPath(
                roundedRect: CGRect(
                    x: center.x - 0.95 - barWidth / 2,
                    y: center.y - barHeight / 2,
                    width: barWidth,
                    height: barHeight
                ),
                cornerWidth: barCorner,
                cornerHeight: barCorner,
                transform: nil
            ))
            ctx.addPath(CGPath(
                roundedRect: CGRect(
                    x: center.x + 0.95 - barWidth / 2,
                    y: center.y - barHeight / 2,
                    width: barWidth,
                    height: barHeight
                ),
                cornerWidth: barCorner,
                cornerHeight: barCorner,
                transform: nil
            ))
            ctx.fillPath()
            ctx.restoreGState()

        case .pendingApproval:
            let center = CGPoint(x: 16.6, y: 13.6)
            ctx.saveGState()
            ctx.setBlendMode(.clear)
            ctx.fillEllipse(in: CGRect(x: center.x - 4.4, y: center.y - 4.4, width: 8.8, height: 8.8))

            ctx.setBlendMode(.normal)
            ctx.setFillColor(black)
            ctx.fillEllipse(in: CGRect(x: center.x - 3.4, y: center.y - 3.4, width: 6.8, height: 6.8))

            ctx.setBlendMode(.clear)
            let stemWidth: CGFloat = 1.1
            let stemHeight: CGFloat = 2.3
            ctx.addPath(CGPath(
                roundedRect: CGRect(
                    x: center.x - stemWidth / 2,
                    y: center.y - 0.9 - stemHeight / 2,
                    width: stemWidth,
                    height: stemHeight
                ),
                cornerWidth: stemWidth / 2,
                cornerHeight: stemWidth / 2,
                transform: nil
            ))
            ctx.fillPath()

            let dotRadius: CGFloat = 0.58
            ctx.fillEllipse(in: CGRect(
                x: center.x - dotRadius,
                y: center.y + 1.45 - dotRadius,
                width: dotRadius * 2,
                height: dotRadius * 2
            ))
            ctx.restoreGState()

        case .offline:
            let center = CGPoint(x: 16.6, y: 13.6)
            ctx.saveGState()
            ctx.setBlendMode(.clear)
            ctx.fillEllipse(in: CGRect(x: center.x - 4.4, y: center.y - 4.4, width: 8.8, height: 8.8))

            ctx.setBlendMode(.normal)
            ctx.setFillColor(black)
            ctx.fillEllipse(in: CGRect(x: center.x - 3.4, y: center.y - 3.4, width: 6.8, height: 6.8))

            ctx.setBlendMode(.clear)
            ctx.setLineWidth(1.1)
            ctx.setLineCap(.round)
            ctx.move(to: CGPoint(x: center.x - 1.3, y: center.y - 1.3))
            ctx.addLine(to: CGPoint(x: center.x + 1.3, y: center.y + 1.3))
            ctx.move(to: CGPoint(x: center.x - 1.3, y: center.y + 1.3))
            ctx.addLine(to: CGPoint(x: center.x + 1.3, y: center.y - 1.3))
            ctx.strokePath()
            ctx.restoreGState()
        }
    }

    private static func sparklePath(center: CGPoint, outerRadius: CGFloat, innerWaist: CGFloat) -> CGPath {
        let path = CGMutablePath()
        let top = CGPoint(x: center.x, y: center.y - outerRadius)
        let right = CGPoint(x: center.x + outerRadius, y: center.y)
        let bottom = CGPoint(x: center.x, y: center.y + outerRadius)
        let left = CGPoint(x: center.x - outerRadius, y: center.y)

        path.move(to: top)
        path.addQuadCurve(to: right, control: CGPoint(x: center.x + innerWaist, y: center.y - innerWaist))
        path.addQuadCurve(to: bottom, control: CGPoint(x: center.x + innerWaist, y: center.y + innerWaist))
        path.addQuadCurve(to: left, control: CGPoint(x: center.x - innerWaist, y: center.y + innerWaist))
        path.addQuadCurve(to: top, control: CGPoint(x: center.x - innerWaist, y: center.y - innerWaist))
        path.closeSubpath()
        return path
    }
}
