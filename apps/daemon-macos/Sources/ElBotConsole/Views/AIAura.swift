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

/// Build gradients once per appearance, outside the animation timeline.
private struct AuroraPalette {
    let spectrum: Gradient
    let rim: Gradient

    private static let light = AuroraPalette(
        blue: Color(red: 0.145, green: 0.435, blue: 0.945),
        teal: Color(red: 0.008, green: 0.620, blue: 0.785),
        purple: Color(red: 0.475, green: 0.255, blue: 0.935),
        pink: Color(red: 0.875, green: 0.200, blue: 0.535),
        cyan: Color(red: 0.045, green: 0.720, blue: 0.875)
    )
    private static let dark = AuroraPalette(
        blue: Color(red: 0.231, green: 0.510, blue: 0.965),
        teal: Color(red: 0.024, green: 0.714, blue: 0.831),
        purple: Color(red: 0.545, green: 0.361, blue: 0.965),
        pink: Color(red: 0.925, green: 0.282, blue: 0.600),
        cyan: Color(red: 0.133, green: 0.827, blue: 0.933)
    )

    static func colors(for scheme: ColorScheme) -> Self {
        scheme == .dark ? dark : light
    }

    private init(blue: Color, teal: Color, purple: Color, pink: Color, cyan: Color) {
        spectrum = Gradient(colors: [blue, teal, purple, pink, cyan, blue])
        rim = Gradient(stops: [
            .init(color: blue, location: 0),
            .init(color: cyan, location: 0.22),
            .init(color: purple, location: 0.46),
            .init(color: pink, location: 0.70),
            .init(color: cyan, location: 0.86),
            .init(color: blue, location: 1),
        ])
    }
}

private struct AuroraPhase {
    let time: TimeInterval

    func angle(period: TimeInterval) -> Angle {
        .degrees(360 * time.truncatingRemainder(dividingBy: period) / period)
    }

    var breath: Double {
        0.5 + 0.5 * sin(angle(period: 3.2).radians)
    }
}

/// Lightweight vector aura border: no offscreen blur, no plusLighter, no drawingGroup.
/// Pauses completely when the window is inactive or Reduce Motion is enabled.
struct AIGradientBorderOverlay: View {
    let mood: AIActivityMood
    var cornerRadius: CGFloat = 12
    var isWorkspace = false
    var pulseID: String?

    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.controlActiveState) private var controlActiveState

    private var outline: RoundedRectangle {
        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
    }

    var body: some View {
        ZStack {
            if mood == .operating && !reduceMotion && controlActiveState != .inactive {
                let palette = AuroraPalette.colors(for: scheme)
                TimelineView(.animation(minimumInterval: 1.0 / 15)) { context in
                    let phase = AuroraPhase(time: context.date.timeIntervalSinceReferenceDate)
                    if isWorkspace {
                        workspaceBorder(palette, phase: phase)
                    } else {
                        compactBorder(palette, phase: phase)
                    }
                }
            } else if mood != .idle {
                staticBorder
            }
        }
        .animation(.easeInOut(duration: 0.25), value: mood)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func workspaceBorder(_ palette: AuroraPalette, phase: AuroraPhase) -> some View {
        let dark = scheme == .dark
        let angle = phase.angle(period: 6.0)
        return ZStack {
            outline.strokeBorder(
                .conicGradient(palette.spectrum, center: .center, angle: angle),
                lineWidth: 5
            )
            .opacity((dark ? 0.20 : 0.14) + 0.06 * phase.breath)
            outline.strokeBorder(
                .conicGradient(palette.rim, center: .center, angle: angle + .degrees(24)),
                lineWidth: 1.6
            )
            .opacity(dark ? 0.85 : 0.72)
        }
    }

    private func compactBorder(_ palette: AuroraPalette, phase: AuroraPhase) -> some View {
        let angle = phase.angle(period: 5.5)
        return outline.strokeBorder(
            .conicGradient(palette.rim, center: .center, angle: angle),
            lineWidth: 1.4
        )
        .opacity(scheme == .dark ? 0.85 : 0.72)
    }

    private var staticBorder: some View {
        let gradient = mood.staticGradient(for: scheme)
        return outline.strokeBorder(gradient, lineWidth: isWorkspace ? 1.6 : 1.25)
            .opacity(scheme == .dark ? 0.60 : 0.48)
    }
}

/// Lightweight status orb using radial gradients instead of offscreen blur.
/// Stops ticking whenever the window is inactive or Reduce Motion is enabled.
struct AIStatusOrb: View {
    let mood: AIActivityMood
    var size: CGFloat = 12
    var isConnected: Bool = true

    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.controlActiveState) private var controlActiveState

    var body: some View {
        Group {
            if !isConnected {
                Circle().fill(Color.secondary.opacity(0.45))
            } else if mood == .idle {
                Circle().fill(.green)
            } else if mood == .operating && !reduceMotion && controlActiveState != .inactive {
                TimelineView(.animation(minimumInterval: 1.0 / 12)) { context in
                    let phase = AuroraPhase(time: context.date.timeIntervalSinceReferenceDate)
                    let gradient = AngularGradient(
                        gradient: AuroraPalette.colors(for: scheme).spectrum,
                        center: .center,
                        angle: phase.angle(period: 3.2)
                    )
                    orb(gradient: gradient, haloOpacity: 0.24 + 0.16 * phase.breath)
                }
            } else {
                orb(gradient: mood.staticGradient(for: scheme), haloOpacity: 0.24)
            }
        }
        .frame(width: size, height: size)
    }

    private func orb(gradient: some ShapeStyle, haloOpacity: Double) -> some View {
        ZStack {
            Circle()
                .fill(.radialGradient(
                    colors: [Color.purple.opacity(haloOpacity), .clear],
                    center: .center,
                    startRadius: size * 0.2,
                    endRadius: size * 0.9
                ))
                .scaleEffect(1.45)
            Circle().fill(gradient)
            Circle().fill(.radialGradient(
                colors: [.white.opacity(0.55), .clear],
                center: .topLeading,
                startRadius: 0,
                endRadius: size * 0.65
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
