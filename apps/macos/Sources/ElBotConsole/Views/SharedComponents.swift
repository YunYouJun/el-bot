import AppKit
import ElBotConsoleCore
import SwiftUI

// Content stays on the base layer. Only controls and floating surfaces use glass.
extension View {
    func consolePanel(cornerRadius: CGFloat = 12) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        return background(.quaternary.opacity(0.45), in: shape)
            .overlay(shape.strokeBorder(.primary.opacity(0.06), lineWidth: 0.5).allowsHitTesting(false))
    }

    @ViewBuilder
    func consoleFloatingSurface(cornerRadius: CGFloat) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        if #available(macOS 26, *) {
            glassEffect(.regular, in: shape)
        } else {
            background(.regularMaterial, in: shape)
                .overlay(shape.strokeBorder(.quaternary, lineWidth: 1).allowsHitTesting(false))
        }
    }

    @ViewBuilder
    func consoleButton(prominent: Bool = false) -> some View {
        if #available(macOS 26, *) {
            if prominent {
                buttonStyle(.glassProminent)
            } else {
                buttonStyle(.glass)
            }
        } else if prominent {
            buttonStyle(.borderedProminent)
        } else {
            buttonStyle(.bordered)
        }
    }
}

struct ConsoleGlassGroup<Content: View>: View {
    let spacing: CGFloat
    @ViewBuilder let content: Content

    var body: some View {
        if #available(macOS 26, *) {
            GlassEffectContainer(spacing: spacing) { content }
        } else {
            content
        }
    }
}

struct StatusPill: View {
    let text: String
    let tint: Color

    var body: some View {
        Text(text)
            .font(.caption2.weight(.medium))
            .foregroundStyle(tint)
            .padding(.horizontal, 7)
            .padding(.vertical, 2.5)
            .background(tint.opacity(0.14), in: Capsule())
    }
}

/// Canonical 50×50 DeepSeek Harness whale mark (from `@deepseek-ai/dsh-web-frontend/dist/favicon.svg`).
struct DeepSeekHarnessMarkShape: Shape {
    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / 50.0
        let offsetX = rect.midX - 25.0 * scale
        let offsetY = rect.midY - 25.0 * scale

        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: offsetX + x * scale, y: offsetY + y * scale)
        }

        var p = Path()
        p.move(to: pt(48.8354, 10.0479))
        p.addCurve(to: pt(47.8032, 10.5278), control1: pt(48.3232, 9.79199), control2: pt(48.1025, 10.2798))
        p.addCurve(to: pt(47.5273, 10.8076), control1: pt(47.7007, 10.6079), control2: pt(47.6143, 10.7119))
        p.addCurve(to: pt(44.7622, 12.0957), control1: pt(46.7793, 11.624), control2: pt(45.9048, 12.1597))
        p.addCurve(to: pt(40.4058, 13.8398), control1: pt(43.0923, 12), control2: pt(41.666, 12.5356))
        p.addCurve(to: pt(37.8926, 10.6558), control1: pt(40.1377, 12.2319), control2: pt(39.2476, 11.272))
        p.addCurve(to: pt(35.9702, 9.31982), control1: pt(37.1836, 10.3359), control2: pt(36.4668, 10.0156))
        p.addCurve(to: pt(35.356, 7.72754), control1: pt(35.6235, 8.82373), control2: pt(35.5293, 8.27197))
        p.addCurve(to: pt(34.7651, 7.00781), control1: pt(35.2456, 7.3999), control2: pt(35.1353, 7.06396))
        p.addCurve(to: pt(34.0479, 7.57568), control1: pt(34.3633, 6.94385), control2: pt(34.2056, 7.2876))
        p.addCurve(to: pt(33.1973, 11.3599), control1: pt(33.418, 8.75195), control2: pt(33.1733, 10.0479))
        p.addCurve(to: pt(36.8999, 18.3359), control1: pt(33.2524, 14.312), control2: pt(34.4736, 16.6641))
        p.addCurve(to: pt(37.1597, 19), control1: pt(37.1758, 18.5278), control2: pt(37.2466, 18.7197))
        p.addCurve(to: pt(36.624, 20.7119), control1: pt(36.9946, 19.5757), control2: pt(36.7974, 20.1357))
        p.addCurve(to: pt(35.9624, 21), control1: pt(36.5137, 21.0801), control2: pt(36.3486, 21.1597))
        p.addCurve(to: pt(32.4644, 18.5757), control1: pt(34.6309, 20.4321), control2: pt(33.481, 19.5918))
        p.addCurve(to: pt(27.2334, 13.52), control1: pt(30.7393, 16.8721), control2: pt(29.1792, 14.9917))
        p.addCurve(to: pt(25.8467, 12.5518), control1: pt(26.7764, 13.1758), control2: pt(26.3193, 12.856))
        p.addCurve(to: pt(26.627, 8.77588), control1: pt(23.8618, 10.584), control2: pt(26.1069, 8.96777))
        p.addCurve(to: pt(25.0591, 7.896), control1: pt(27.1704, 8.57568), control2: pt(26.8159, 7.8877))
        p.addCurve(to: pt(19.647, 9.30371), control1: pt(23.3022, 7.90381), control2: pt(21.6953, 8.50391))
        p.addCurve(to: pt(18.7095, 9.58398), control1: pt(19.3477, 9.42383), control2: pt(19.0322, 9.51172))
        p.addCurve(to: pt(12.9033, 9.37598), control1: pt(16.8501, 9.22363), control2: pt(14.9199, 9.14355))
        p.addCurve(to: pt(3.84326, 14.7681), control1: pt(9.10596, 9.80762), control2: pt(6.07275, 11.6396))
        p.addCurve(to: pt(1.30664, 27.2559), control1: pt(1.16455, 18.5278), control2: pt(0.53418, 22.7998))
        p.addCurve(to: pt(8.07373, 38.8799), control1: pt(2.11768, 31.9521), control2: pt(4.46582, 35.8398))
        p.addCurve(to: pt(21.041, 43.2803), control1: pt(11.8159, 42.0322), control2: pt(16.1255, 43.5762))
        p.addCurve(to: pt(31.1016, 39.4561), control1: pt(24.0269, 43.104), control2: pt(27.3516, 42.6963))
        p.addCurve(to: pt(34.686, 40.272), control1: pt(32.0469, 39.936), control2: pt(33.0396, 40.1279))
        p.addCurve(to: pt(38.1211, 40.0078), control1: pt(35.9546, 40.3921), control2: pt(37.1758, 40.208))
        p.addCurve(to: pt(38.9639, 38.0322), control1: pt(39.6021, 39.688), control2: pt(39.4995, 38.2881))
        p.addCurve(to: pt(34.71, 36.1279), control1: pt(34.623, 35.9678), control2: pt(35.5762, 36.8081))
        p.addCurve(to: pt(41.54, 21.728), control1: pt(36.9155, 33.4639), control2: pt(40.2402, 30.6958))
        p.addCurve(to: pt(41.54, 19.9917), control1: pt(41.6426, 21.0161), control2: pt(41.5557, 20.5679))
        p.addCurve(to: pt(42.0049, 19.4639), control1: pt(41.5322, 19.6396), control2: pt(41.6108, 19.5039))
        p.addCurve(to: pt(45.1167, 18.4878), control1: pt(43.0923, 19.3359), control2: pt(44.1479, 19.0317))
        p.addCurve(to: pt(49.3315, 11.2559), control1: pt(47.9292, 16.9199), control2: pt(49.064, 14.3438))
        p.addCurve(to: pt(48.8354, 10.0479), control1: pt(49.3711, 10.7837), control2: pt(49.3237, 10.2959))
        p.closeSubpath()
        p.move(to: pt(24.3262, 37.8398))
        p.addCurve(to: pt(17.2358, 33.3999), control1: pt(20.1196, 34.4639), control2: pt(18.0791, 33.3521))
        p.addCurve(to: pt(16.7632, 34.9678), control1: pt(16.4482, 33.4482), control2: pt(16.5898, 34.3682))
        p.addCurve(to: pt(17.5117, 36.4878), control1: pt(16.9443, 35.5601), control2: pt(17.1812, 35.9683))
        p.addCurve(to: pt(17.2832, 37.728), control1: pt(17.7402, 36.832), control2: pt(17.8979, 37.3442))
        p.addCurve(to: pt(13.4624, 37.3838), control1: pt(15.9282, 38.584), control2: pt(13.5728, 37.4399))
        p.addCurve(to: pt(6.81348, 30.584), control1: pt(10.7207, 35.7358), control2: pt(8.42822, 33.5601))
        p.addCurve(to: pt(4.19775, 21.3677), control1: pt(5.25342, 27.7197), control2: pt(4.34766, 24.6479))
        p.addCurve(to: pt(5.15869, 20.1519), control1: pt(4.1582, 20.5757), control2: pt(4.38672, 20.2959))
        p.addCurve(to: pt(8.23926, 20.0718), control1: pt(6.17529, 19.96), control2: pt(7.22314, 19.9199))
        p.addCurve(to: pt(19.2529, 25.7759), control1: pt(12.5327, 20.7119), control2: pt(16.1885, 22.6719))
        p.addCurve(to: pt(23.6885, 31.7202), control1: pt(21.002, 27.5439), control2: pt(22.3252, 29.6558))
        p.addCurve(to: pt(28.6831, 37.7119), control1: pt(25.1377, 33.9121), control2: pt(26.6978, 36))
        p.addCurve(to: pt(30.479, 39.104), control1: pt(29.3843, 38.312), control2: pt(29.9434, 38.7681))
        p.addCurve(to: pt(24.3262, 37.8398), control1: pt(28.8643, 39.2881), control2: pt(26.1699, 39.3281))
        p.closeSubpath()
        p.move(to: pt(26.3433, 24.6001))
        p.addCurve(to: pt(26.9658, 23.9678), control1: pt(26.3433, 24.248), control2: pt(26.6191, 23.9678))
        p.addCurve(to: pt(27.1782, 24.0078), control1: pt(27.0444, 23.9678), control2: pt(27.1152, 23.9839))
        p.addCurve(to: pt(27.4067, 24.1602), control1: pt(27.2651, 24.04), control2: pt(27.3438, 24.0879))
        p.addCurve(to: pt(27.5801, 24.6001), control1: pt(27.5171, 24.272), control2: pt(27.5801, 24.4321))
        p.addCurve(to: pt(26.9575, 25.2319), control1: pt(27.5801, 24.9521), control2: pt(27.3042, 25.2319))
        p.addCurve(to: pt(26.3433, 24.6001), control1: pt(26.6108, 25.2319), control2: pt(26.3433, 24.9521))
        p.closeSubpath()
        p.move(to: pt(32.6064, 27.8799))
        p.addCurve(to: pt(31.4165, 28.208), control1: pt(32.2046, 28.0479), control2: pt(31.8027, 28.1919))
        p.addCurve(to: pt(29.8096, 27.688), control1: pt(30.8179, 28.2397), control2: pt(30.1641, 27.9922))
        p.addCurve(to: pt(28.6987, 26.1279), control1: pt(29.2583, 27.2158), control2: pt(28.8643, 26.9521))
        p.addCurve(to: pt(28.7305, 24.9199), control1: pt(28.6279, 25.7759), control2: pt(28.6675, 25.2319))
        p.addCurve(to: pt(28.2495, 23.4238), control1: pt(28.8721, 24.248), control2: pt(28.7144, 23.8159))
        p.addCurve(to: pt(26.8633, 23.0161), control1: pt(27.8716, 23.104), control2: pt(27.3911, 23.0161))
        p.addCurve(to: pt(26.3511, 22.856), control1: pt(26.666, 23.0161), control2: pt(26.4849, 22.9277))
        p.addCurve(to: pt(26.1226, 22.1201), control1: pt(26.1304, 22.7441), control2: pt(25.9492, 22.4639))
        p.addCurve(to: pt(26.5088, 21.688), control1: pt(26.1777, 22.0078), control2: pt(26.4458, 21.7358))
        p.addCurve(to: pt(28.8169, 21.7197), control1: pt(27.2256, 21.272), control2: pt(28.0527, 21.4077))
        p.addCurve(to: pt(30.834, 23.3281), control1: pt(29.5259, 22.0161), control2: pt(30.0615, 22.5601))
        p.addCurve(to: pt(32.2124, 25.208), control1: pt(31.6216, 24.2559), control2: pt(31.7632, 24.5117))
        p.addCurve(to: pt(33.1104, 26.9521), control1: pt(32.5669, 25.752), control2: pt(32.8901, 26.312))
        p.addCurve(to: pt(32.6064, 27.8799), control1: pt(33.2446, 27.3521), control2: pt(33.0713, 27.6802))
        p.closeSubpath()
        return p
    }
}

@MainActor
enum DeepSeekHarnessIcon {
    private static var cache: [CGFloat: NSImage] = [:]

    static func sidebarTemplateImage(size: CGFloat = 16) -> NSImage {
        if let cached = cache[size] {
            return cached
        }
        let logicalSize = NSSize(width: size, height: size)
        let image = NSImage(size: logicalSize)
        let cgPath = DeepSeekHarnessMarkShape().path(in: CGRect(origin: .zero, size: logicalSize)).cgPath

        for scale in [1, 2, 3] {
            let px = Int((size * CGFloat(scale)).rounded())
            guard let ctx = CGContext(
                data: nil,
                width: px,
                height: px,
                bitsPerComponent: 8,
                bytesPerRow: 0,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { continue }

            ctx.setAllowsAntialiasing(true)
            ctx.setShouldAntialias(true)
            ctx.translateBy(x: 0, y: CGFloat(px))
            ctx.scaleBy(x: CGFloat(scale), y: -CGFloat(scale))
            ctx.setFillColor(CGColor(gray: 0, alpha: 1))
            ctx.addPath(cgPath)
            ctx.fillPath(using: .winding)

            guard let cgImage = ctx.makeImage() else { continue }
            let rep = NSBitmapImageRep(cgImage: cgImage)
            rep.size = logicalSize
            image.addRepresentation(rep)
        }

        image.size = logicalSize
        image.isTemplate = true
        cache[size] = image
        return image
    }
}

/// Canonical 24×24 GitHub Invertocat mark (Simple Icons).
struct GitHubMarkShape: Shape {
    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / 24.0
        let offsetX = rect.midX - 12.0 * scale
        let offsetY = rect.midY - 12.0 * scale

        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: offsetX + x * scale, y: offsetY + y * scale)
        }

        var p = Path()
        p.move(to: pt(12.000, 0.297))
        p.addCurve(to: pt(0.000, 12.297), control1: pt(5.370, 0.297), control2: pt(0.000, 5.670))
        p.addCurve(to: pt(8.205, 23.682), control1: pt(0.000, 17.600), control2: pt(3.438, 22.097))
        p.addCurve(to: pt(9.025, 23.105), control1: pt(8.805, 23.795), control2: pt(9.025, 23.424))
        p.addCurve(to: pt(9.010, 21.065), control1: pt(9.025, 22.820), control2: pt(9.015, 22.065))
        p.addCurve(to: pt(4.968, 19.455), control1: pt(5.672, 21.789), control2: pt(4.968, 19.455))
        p.addCurve(to: pt(3.633, 17.700), control1: pt(4.422, 18.070), control2: pt(3.633, 17.700))
        p.addCurve(to: pt(3.717, 16.971), control1: pt(2.546, 16.956), control2: pt(3.717, 16.971))
        p.addCurve(to: pt(5.555, 18.207), control1: pt(4.922, 17.055), control2: pt(5.555, 18.207))
        p.addCurve(to: pt(9.050, 19.205), control1: pt(6.625, 20.042), control2: pt(8.364, 19.512))
        p.addCurve(to: pt(9.810, 17.600), control1: pt(9.158, 18.429), control2: pt(9.467, 17.900))
        p.addCurve(to: pt(4.344, 11.670), control1: pt(7.145, 17.300), control2: pt(4.344, 16.268))
        p.addCurve(to: pt(5.579, 8.450), control1: pt(4.344, 10.360), control2: pt(4.809, 9.290))
        p.addCurve(to: pt(5.684, 5.274), control1: pt(5.444, 8.147), control2: pt(5.039, 6.927))
        p.addCurve(to: pt(8.984, 6.504), control1: pt(5.684, 5.274), control2: pt(6.689, 4.952))
        p.addCurve(to: pt(11.984, 6.099), control1: pt(9.944, 6.237), control2: pt(10.964, 6.105))
        p.addCurve(to: pt(14.984, 6.504), control1: pt(13.004, 6.105), control2: pt(14.024, 6.237))
        p.addCurve(to: pt(18.269, 5.274), control1: pt(17.264, 4.952), control2: pt(18.269, 5.274))
        p.addCurve(to: pt(18.389, 8.450), control1: pt(18.914, 6.927), control2: pt(18.509, 8.147))
        p.addCurve(to: pt(19.619, 11.670), control1: pt(19.154, 9.290), control2: pt(19.619, 10.360))
        p.addCurve(to: pt(14.144, 17.590), control1: pt(19.619, 16.280), control2: pt(16.814, 17.295))
        p.addCurve(to: pt(14.954, 19.810), control1: pt(14.564, 17.950), control2: pt(14.954, 18.686))
        p.addCurve(to: pt(14.939, 23.096), control1: pt(14.954, 21.416), control2: pt(14.939, 22.706))
        p.addCurve(to: pt(15.764, 23.666), control1: pt(14.939, 23.411), control2: pt(15.149, 23.786))
        p.addCurve(to: pt(24.000, 12.297), control1: pt(20.565, 22.092), control2: pt(24.000, 17.592))
        p.addCurve(to: pt(12.000, 0.297), control1: pt(24.000, 5.670), control2: pt(18.627, 0.297))
        p.closeSubpath()
        return p
    }
}

struct GitHubRepoLinkButton: View {
    let url: String
    var size: CGFloat = 13
    let action: () -> Void

    @State private var isHovered = false

    private var labelText: String {
        "在 GitHub 打开 \(GitHubRepoResolver.repoSlug(from: url) ?? url)"
    }

    var body: some View {
        Button(action: action) {
            GitHubMarkShape()
                .fill(isHovered ? Color.primary : Color.secondary)
                .frame(width: size, height: size)
                .padding(4)
                .background(
                    isHovered ? Color.primary.opacity(0.08) : Color.clear,
                    in: RoundedRectangle(cornerRadius: 5, style: .continuous)
                )
        }
        .buttonStyle(.plain)
        .onHover { isHovered = $0 }
        .help(labelText)
        .accessibilityLabel(labelText)
    }
}

struct StatusDotLabel: View {
    let dotColor: Color
    let title: String
    var detail: String? = nil

    var body: some View {
        HStack(spacing: 5) {
            Circle()
                .fill(dotColor)
                .frame(width: 7, height: 7)
            Text(title)
                .font(.caption.weight(.medium))
            if let detail, !detail.isEmpty {
                Text(detail)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
            }
        }
        .lineLimit(1)
        .accessibilityElement(children: .combine)
    }
}

extension TaskStatus {
    var tint: Color {
        switch self {
        case .completed: .green
        case .pendingApproval, .queued: .orange
        case .running, .dispatched, .triaging, .received: .blue
        case .failed: .red
        case .cancelled: .secondary
        }
    }
}

extension RiskLevel {
    var tint: Color {
        switch self {
        case .low: .green
        case .medium: .orange
        case .high: .red
        }
    }
}

func channelTint(_ status: String) -> Color {
    switch status {
    case "connected": .green
    case "connecting": .orange
    case "error", "disconnected": .red
    default: .secondary
    }
}
