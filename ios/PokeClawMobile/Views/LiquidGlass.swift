import SafariServices
import SwiftUI

/// Native iOS 26 Liquid Glass helpers with graceful `.ultraThinMaterial` fallback for iOS 17-18.
extension View {
    @ViewBuilder
    func glassCard(
        cornerRadius: CGFloat = 18,
        interactive: Bool = false,
        tint: Color? = nil
    ) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            let base: Glass = {
                var g = Glass.regular
                if let tint { g = g.tint(tint) }
                if interactive { g = g.interactive() }
                return g
            }()
            self.glassEffect(base, in: .rect(cornerRadius: cornerRadius))
        } else {
            self
                .background {
                    ZStack {
                        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                            .fill(.ultraThinMaterial)
                        if let tint {
                            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                                .fill(tint)
                        }
                    }
                }
                .overlay(
                    RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                        .strokeBorder(.white.opacity(0.14), lineWidth: 0.75)
                )
        }
        #else
        self
            .background {
                ZStack {
                    RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                        .fill(.ultraThinMaterial)
                    if let tint {
                        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                            .fill(tint)
                    }
                }
            }
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(.white.opacity(0.14), lineWidth: 0.75)
            )
        #endif
    }

    @ViewBuilder
    func glassPill(
        interactive: Bool = false,
        tint: Color? = nil
    ) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            let base: Glass = {
                var g = Glass.regular
                if let tint { g = g.tint(tint) }
                if interactive { g = g.interactive() }
                return g
            }()
            self.glassEffect(base, in: .capsule)
        } else {
            self
                .background {
                    ZStack {
                        Capsule().fill(.ultraThinMaterial)
                        if let tint { Capsule().fill(tint) }
                    }
                }
                .overlay(Capsule().strokeBorder(.white.opacity(0.16), lineWidth: 0.75))
        }
        #else
        self
            .background {
                ZStack {
                    Capsule().fill(.ultraThinMaterial)
                    if let tint { Capsule().fill(tint) }
                }
            }
            .overlay(Capsule().strokeBorder(.white.opacity(0.16), lineWidth: 0.75))
        #endif
    }

    @ViewBuilder
    func glassCircle(
        interactive: Bool = true,
        tint: Color? = nil
    ) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            let base: Glass = {
                var g = Glass.regular
                if let tint { g = g.tint(tint) }
                if interactive { g = g.interactive() }
                return g
            }()
            self.glassEffect(base, in: .circle)
        } else {
            self
                .background {
                    ZStack {
                        Circle().fill(.ultraThinMaterial)
                        if let tint { Circle().fill(tint) }
                    }
                }
                .overlay(Circle().strokeBorder(.white.opacity(0.16), lineWidth: 0.75))
        }
        #else
        self
            .background {
                ZStack {
                    Circle().fill(.ultraThinMaterial)
                    if let tint { Circle().fill(tint) }
                }
            }
            .overlay(Circle().strokeBorder(.white.opacity(0.16), lineWidth: 0.75))
        #endif
    }

    @ViewBuilder
    func pokeProminentButtonStyle() -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            self.buttonStyle(.glassProminent)
        } else {
            self.buttonStyle(.borderedProminent)
        }
        #else
        self.buttonStyle(.borderedProminent)
        #endif
    }

    @ViewBuilder
    func pokeGlassButtonStyle() -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            self.buttonStyle(.glass)
        } else {
            self.buttonStyle(.bordered)
        }
        #else
        self.buttonStyle(.bordered)
        #endif
    }
}

/// Groups sibling Liquid Glass controls into an iOS 26 `GlassEffectContainer` so they morph cleanly.
struct GlassGroup<Content: View>: View {
    let spacing: CGFloat
    @ViewBuilder let content: () -> Content

    init(spacing: CGFloat = 10, @ViewBuilder content: @escaping () -> Content) {
        self.spacing = spacing
        self.content = content
    }

    var body: some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            GlassEffectContainer(spacing: spacing) {
                content()
            }
        } else {
            content()
        }
        #else
        content()
        #endif
    }
}

/// Subtle ambient depth behind Liquid Glass canvases so glass surfaces refract color and light.
struct PokeAmbientBackground: View {
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        ZStack {
            Color(.systemBackground)
            RadialGradient(
                colors: [
                    Color.accentColor.opacity(colorScheme == .dark ? 0.22 : 0.12),
                    Color.clear,
                ],
                center: .topTrailing,
                startRadius: 20,
                endRadius: 360
            )
            RadialGradient(
                colors: [
                    Color.indigo.opacity(colorScheme == .dark ? 0.18 : 0.08),
                    Color.clear,
                ],
                center: .bottomLeading,
                startRadius: 20,
                endRadius: 380
            )
        }
        .ignoresSafeArea()
    }
}

/// In-app Safari sheet for Poke OAuth2 Device Flow so PokeClaw Mobile stays foregrounded while polling.
struct SafariSheetView: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> SFSafariViewController {
        let vc = SFSafariViewController(url: url)
        vc.dismissButtonStyle = .close
        return vc
    }

    func updateUIViewController(_ uiViewController: SFSafariViewController, context: Context) {}
}
