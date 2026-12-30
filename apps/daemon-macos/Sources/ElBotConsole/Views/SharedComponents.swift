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
