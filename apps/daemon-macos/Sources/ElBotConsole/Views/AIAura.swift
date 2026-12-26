import ElBotConsoleCore
import SwiftUI

public enum AIActivityMood: Equatable, Sendable {
    case idle
    case operating
    case waiting
    case error

    fileprivate func staticGradient(for scheme: ColorScheme) -> LinearGradient {
        let gradient = switch self {
        case .idle:
            Gradient(colors: [.green, .teal])
        case .operating:
            AuroraPalette.colors(for: scheme).spectrum
        case .waiting:
            Gradient(colors: [
                Color(red: 1, green: 0.68, blue: 0.22),
                Color(red: 0.98, green: 0.46, blue: 0.34),
                Color(red: 0.72, green: 0.42, blue: 0.96),
                Color(red: 1, green: 0.68, blue: 0.22),
            ])
        case .error:
            Gradient(colors: [
                Color(red: 0.95, green: 0.26, blue: 0.32),
                Color(red: 1, green: 0.48, blue: 0.34),
                Color(red: 0.85, green: 0.18, blue: 0.44),
                Color(red: 0.95, green: 0.26, blue: 0.32),
            ])
        }
        return LinearGradient(gradient: gradient, startPoint: .topLeading, endPoint: .bottomTrailing)
    }
}

/// Build the gradients once per appearance, outside the animation timeline.
private struct AuroraPalette {
    let spectrum: Gradient
    let highlights: Gradient
    let ribbon: Gradient
    let rim: Gradient

    private static let light = AuroraPalette(
        blue: Color(red: 0.145, green: 0.435, blue: 0.945),
        teal: Color(red: 0.008, green: 0.620, blue: 0.785),
        purple: Color(red: 0.475, green: 0.255, blue: 0.935),
        pink: Color(red: 0.875, green: 0.200, blue: 0.535),
        cyan: Color(red: 0.045, green: 0.720, blue: 0.875),
        spark: Color(red: 0.78, green: 0.94, blue: 1)
    )
    private static let dark = AuroraPalette(
        blue: Color(red: 0.231, green: 0.510, blue: 0.965),
        teal: Color(red: 0.024, green: 0.714, blue: 0.831),
        purple: Color(red: 0.545, green: 0.361, blue: 0.965),
        pink: Color(red: 0.925, green: 0.282, blue: 0.600),
        cyan: Color(red: 0.133, green: 0.827, blue: 0.933),
        spark: .white
    )

    static func colors(for scheme: ColorScheme) -> Self {
        scheme == .dark ? dark : light
    }

    private init(blue: Color, teal: Color, purple: Color, pink: Color, cyan: Color, spark: Color) {
        spectrum = Gradient(colors: [blue, teal, purple, pink, cyan, blue])
        // Opposite highlights keep both sides of the window illuminated.
        highlights = Gradient(colors: [
            .clear, blue.opacity(0.45), cyan, spark, pink, purple.opacity(0.6), .clear,
            purple.opacity(0.6), pink, spark, cyan, blue.opacity(0.45), .clear,
        ])
        ribbon = Gradient(colors: [
            .clear, purple, pink, teal, .clear, .clear, cyan, blue, purple.opacity(0.5), .clear,
        ])
        rim = Gradient(stops: [
            .init(color: blue, location: 0),
            .init(color: cyan, location: 0.16),
            .init(color: spark, location: 0.21),
            .init(color: purple, location: 0.34),
            .init(color: pink, location: 0.54),
            .init(color: spark, location: 0.60),
            .init(color: cyan, location: 0.76),
            .init(color: blue, location: 1),
        ])
    }
}

/// Use absolute time so newly visible surfaces join the same sweep.
private struct AuroraPhase {
    let time: TimeInterval

    func angle(period: TimeInterval) -> Angle {
        .degrees(360 * time.truncatingRemainder(dividingBy: period) / period)
    }

    var breath: Double {
        0.5 + 0.5 * sin(angle(period: 2.8).radians)
    }
}

struct AIGradientBorderOverlay: View {
    let mood: AIActivityMood
    var cornerRadius: CGFloat = 12
    var isWorkspace = false
    var pulseID: String?

    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulseStart = Date.distantPast

    private var outline: RoundedRectangle {
        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
    }

    var body: some View {
        ZStack {
            if mood == .operating && !reduceMotion {
                let palette = AuroraPalette.colors(for: scheme)
                TimelineView(.animation(minimumInterval: 1.0 / 60)) { context in
                    let phase = AuroraPhase(time: context.date.timeIntervalSinceReferenceDate)
                    if isWorkspace {
                        workspaceBorder(palette, phase: phase, elapsed: context.date.timeIntervalSince(pulseStart))
                    } else {
                        compactBorder(palette, phase: phase)
                    }
                }
                .onChange(of: pulseID, initial: true) { _, _ in
                    if isWorkspace { pulseStart = Date() }
                }
            } else if mood != .idle {
                staticBorder
            }
        }
        .animation(.easeInOut(duration: reduceMotion ? 0.2 : 0.45), value: mood)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func workspaceBorder(_ palette: AuroraPalette, phase: AuroraPhase, elapsed: TimeInterval) -> some View {
        let dark = scheme == .dark
        let breath = phase.breath
        let ambient = phase.angle(period: 6.4)
        let primary = phase.angle(period: 3.6)
        let blend: BlendMode = dark ? .plusLighter : .normal
        // A short light wave marks task changes without restarting the continuous sweep.
        let progress = min(1, max(0, elapsed / 0.55))
        let pulse = min(1, progress * 6) * pow(1 - progress, 2)
        return ZStack {
            outline.strokeBorder(.conicGradient(palette.spectrum, center: .center, angle: ambient), lineWidth: 12)
                .blur(radius: 16)
                .opacity((dark ? 0.36 : 0.28) + 0.1 * breath)
            outline.strokeBorder(
                .conicGradient(palette.spectrum, center: .center, angle: ambient + .degrees(18)),
                lineWidth: 8 + 3 * breath
            )
                .blur(radius: 9)
                .opacity((dark ? 0.62 : 0.50) + 0.14 * breath)
            outline.strokeBorder(.conicGradient(palette.highlights, center: .center, angle: primary), lineWidth: 8)
                .blur(radius: 4.5)
                .blendMode(blend)
                .opacity(dark ? 0.92 : 0.84)
            outline.strokeBorder(
                .conicGradient(palette.ribbon, center: .center, angle: phase.angle(period: -6)),
                lineWidth: 5.5
            )
                .blur(radius: 3.6)
                .blendMode(blend)
                .opacity(0.58 + 0.12 * breath)
            if pulse > 0 {
                let wave = primary + Angle.degrees(185 * (1 - pow(1 - progress, 3)))
                outline.strokeBorder(.conicGradient(palette.highlights, center: .center, angle: wave), lineWidth: 16)
                    .blur(radius: 7)
                    .blendMode(blend)
                    .opacity(pulse)
            }
            outline.strokeBorder(
                .conicGradient(palette.rim, center: .center, angle: phase.angle(period: 4.2)),
                lineWidth: 1.85 + 0.65 * pulse
            )
                .opacity(dark ? 0.92 : 0.82)
        }
        .drawingGroup()
        .clipShape(outline)
    }

    private func compactBorder(_ palette: AuroraPalette, phase: AuroraPhase) -> some View {
        let angle = phase.angle(period: 4.4)
        return ZStack {
            outline.strokeBorder(
                .conicGradient(palette.highlights, center: .center, angle: angle + .degrees(22)),
                lineWidth: 2.6
            )
                .blur(radius: 2.6)
                .opacity(0.56)
            outline.strokeBorder(.conicGradient(palette.rim, center: .center, angle: angle), lineWidth: 1.35)
                .opacity(0.9)
        }
    }

    private var staticBorder: some View {
        let gradient = mood.staticGradient(for: scheme)
        return ZStack {
            outline.stroke(gradient, lineWidth: isWorkspace ? 20 : 5)
                .blur(radius: isWorkspace ? 14 : 4)
                .opacity(scheme == .dark ? 0.52 : 0.40)
            outline.strokeBorder(gradient, lineWidth: isWorkspace ? 1.85 : 1.35)
                .opacity(0.8)
        }
        .clipShape(outline)
    }
}

struct AIStatusOrb: View {
    let mood: AIActivityMood
    var size: CGFloat = 12
    var isConnected: Bool = true

    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Group {
            if !isConnected {
                Circle().fill(Color.secondary.opacity(0.5))
            } else if mood == .idle {
                Circle().fill(.green)
                    .shadow(color: .green.opacity(0.5), radius: size * 0.35)
            } else if mood == .operating && !reduceMotion {
                TimelineView(.animation(minimumInterval: 1.0 / 30)) { context in
                    let phase = AuroraPhase(time: context.date.timeIntervalSinceReferenceDate)
                    let gradient = AngularGradient(
                        gradient: AuroraPalette.colors(for: scheme).spectrum,
                        center: .center,
                        angle: phase.angle(period: 2.4)
                    )
                    orb(gradient: gradient, glow: 0.48 + 0.24 * phase.breath)
                }
            } else {
                orb(gradient: mood.staticGradient(for: scheme), glow: 0.48)
            }
        }
        .frame(width: size, height: size)
    }

    private func orb(gradient: some ShapeStyle, glow: Double) -> some View {
        ZStack {
            Circle().fill(gradient)
                .blur(radius: size * 0.42)
                .opacity(glow)
                .scaleEffect(1.25)
            Circle().fill(gradient)
            Circle().fill(.radialGradient(
                colors: [.white.opacity(0.65), .clear],
                center: .topLeading, startRadius: 0, endRadius: size * 0.65
            ))
        }
    }
}

/// 5-stage visual pipeline stepper showing where a task sits in the local AI flow.
struct TaskPipelineStepper: View {
    let task: TaskRecord

    private let stages = ["接收", "分诊", "审批", "Paseo 执行", "完成"]

    private var activeIndex: Int {
        switch task.status {
        case .received: 0
        case .triaging: 1
        case .pendingApproval: 2
        case .queued, .dispatched, .running: 3
        case .completed: 4
        case .failed, .cancelled: 3
        }
    }

    var body: some View {
        HStack(spacing: 0) {
            ForEach(stages.indices, id: \.self) { idx in
                let isDone = idx < activeIndex || task.status == .completed
                let isCurrent = idx == activeIndex && task.status != .completed
                let isBad = isCurrent && (task.status == .failed || task.status == .cancelled)

                HStack(spacing: 6) {
                    ZStack {
                        if isCurrent && !isBad && task.status.isActive {
                            AIStatusOrb(mood: task.needsInputPrompt != nil ? .waiting : .operating, size: 14)
                        } else {
                            Circle()
                                .fill(isBad ? Color.red : isDone ? Color.green : isCurrent ? Color.orange : Color.secondary.opacity(0.25))
                                .frame(width: 14, height: 14)
                            if isDone {
                                Image(systemName: "checkmark")
                                    .font(.system(size: 8, weight: .bold))
                                    .foregroundStyle(.white)
                            } else if isBad {
                                Image(systemName: "xmark")
                                    .font(.system(size: 8, weight: .bold))
                                    .foregroundStyle(.white)
                            }
                        }
                    }
                    Text(stages[idx])
                        .font(.caption2.weight(isCurrent ? .semibold : .regular))
                        .foregroundStyle(isCurrent ? .primary : .secondary)
                        .lineLimit(1)
                }

                if idx < stages.count - 1 {
                    Rectangle()
                        .fill(idx < activeIndex ? Color.green.opacity(0.65) : Color.secondary.opacity(0.22))
                        .frame(height: 1.5)
                        .padding(.horizontal, 6)
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .consolePanel()
    }
}
