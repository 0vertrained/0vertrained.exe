import SwiftUI

/// The app's Ledger look on the watch: its dark palette ("Negative"), which
/// suits the black screen, with hue kept for status and earned moments. Names
/// are in the voice face (serif), numbers in the data face (monospaced).
enum Ledger {
    static let ink = Color(hex: 0xF1EEE7)
    static let ink2 = Color(hex: 0xB9B4AA)
    static let surface = Color(hex: 0x1D1C1A)
    static let line = Color(hex: 0x34322E)
    static let onAccent = Color(hex: 0x141412)
    static let good = Color(hex: 0x7FD1A3)
    static let stop = Color(hex: 0xFF8A80)
    static let earned = Color(hex: 0xE3BD5F)
    /// A switch's track when it's on: green, like the system's switches. The
    /// app's ink tint would make it cream, where the white knob hardly shows.
    static let switchOn = Color.green

    static let corner: CGFloat = 8
}

extension Color {
    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }
}

/// The one filled button on a screen: ink on dark, like the app's primary.
struct PrimaryButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        PrimaryButtonBody(configuration: configuration)
    }

    private struct PrimaryButtonBody: View {
        let configuration: ButtonStyleConfiguration
        @Environment(\.isEnabled) private var isEnabled

        var body: some View {
            configuration.label
                .font(.headline)
                .multilineTextAlignment(.center)
                .foregroundStyle(isEnabled ? Ledger.onAccent : Ledger.ink2)
                .padding(.horizontal, 8)
                .frame(maxWidth: .infinity, minHeight: 48)
                .background(
                    isEnabled ? Ledger.ink.opacity(configuration.isPressed ? 0.75 : 1) : Ledger.surface,
                    in: RoundedRectangle(cornerRadius: Ledger.corner, style: .continuous)
                )
                .contentShape(RoundedRectangle(cornerRadius: Ledger.corner, style: .continuous))
        }
    }
}

/// A quieter button: outlined, for the actions beside the main one. Beside
/// a primary button it takes the primary's 48 points, so the row lines up.
struct SecondaryButtonStyle: ButtonStyle {
    var minHeight: CGFloat = 44

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .foregroundStyle(Ledger.ink)
            .padding(.horizontal, minHeight > 44 ? 10 : 6)
            .frame(maxWidth: .infinity, minHeight: minHeight)
            .background(
                configuration.isPressed ? Ledger.line : Ledger.surface,
                in: RoundedRectangle(cornerRadius: Ledger.corner, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: Ledger.corner, style: .continuous)
                    .strokeBorder(Ledger.line, lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: Ledger.corner, style: .continuous))
    }
}

/// One of a row of choices, such as reps left. The chosen one is filled and
/// carries a tick, so it doesn't rest on colour alone.
struct ChoiceButtonStyle: ButtonStyle {
    let selected: Bool

    func makeBody(configuration: Configuration) -> some View {
        VStack(spacing: 0) {
            Image(systemName: "checkmark")
                .font(.system(size: 9, weight: .bold))
                .opacity(selected ? 1 : 0)
                .accessibilityHidden(true)
            configuration.label
                .font(.headline)
                .fontDesign(.monospaced)
                .lineLimit(1)
                .minimumScaleFactor(0.5)
        }
        .foregroundStyle(selected ? Ledger.onAccent : Ledger.ink)
        .padding(.horizontal, 2)
        .frame(maxWidth: .infinity, minHeight: 44)
        .background(
            selected ? Ledger.ink.opacity(configuration.isPressed ? 0.75 : 1) : configuration.isPressed ? Ledger.line : Ledger.surface,
            in: RoundedRectangle(cornerRadius: Ledger.corner, style: .continuous)
        )
        .overlay(
            RoundedRectangle(cornerRadius: Ledger.corner, style: .continuous)
                .strokeBorder(selected ? Ledger.ink : Ledger.line, lineWidth: 1)
        )
        .contentShape(RoundedRectangle(cornerRadius: Ledger.corner, style: .continuous))
    }
}

/// A symbol button for a top corner, drawn like the system's back button
/// opposite it: a light symbol on a dark circle. The app's ink tint would
/// fill the circle in the symbol's own colour and hide it.
struct CornerButton: View {
    let symbol: String
    let label: String
    var hint = ""
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .foregroundStyle(Ledger.ink)
        }
        .tint(Ledger.surface)
        .accessibilityLabel(label)
        .accessibilityHint(hint)
    }
}

/// A sheet's close button, drawn like the corner buttons. The system's own
/// takes the app's ink tint as its fill, which leaves its white X on a
/// cream circle where it can hardly be seen.
private struct SheetCloseButton: ViewModifier {
    @Environment(\.dismiss) private var dismiss

    func body(content: Content) -> some View {
        content.toolbar {
            ToolbarItem(placement: .cancellationAction) {
                CornerButton(symbol: "xmark", label: "Close") { dismiss() }
            }
        }
    }
}

extension View {
    /// For the first screen of a sheet: its close button, in place of the
    /// system's.
    func sheetCloseButton() -> some View { modifier(SheetCloseButton()) }
}

/// Behind a control pinned to the bottom of a scrolling screen: black, and
/// fading out just above it, so what scrolls underneath doesn't show through.
struct BottomBarFade: View {
    var body: some View {
        VStack(spacing: 0) {
            LinearGradient(colors: [.black.opacity(0), .black], startPoint: .top, endPoint: .bottom)
                .frame(height: 8)
            Color.black
        }
        .padding(.top, -8)
        .ignoresSafeArea(edges: .bottom)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// One number of a set, turned with the Digital Crown when it has focus.
struct ValueTile: View {
    let field: PlanField
    let value: Double
    let focused: Bool

    var body: some View {
        VStack(spacing: 0) {
            Text(Format.number(value))
                .font(.title2.weight(.semibold))
                .fontDesign(.monospaced)
                .lineLimit(1)
                .minimumScaleFactor(0.5)
            Text(field.unit)
                .font(.footnote)
                .foregroundStyle(Ledger.ink2)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .foregroundStyle(Ledger.ink)
        .padding(.vertical, 4)
        .padding(.horizontal, 4)
        .frame(maxWidth: .infinity, minHeight: 56)
        .background(Ledger.surface, in: RoundedRectangle(cornerRadius: Ledger.corner, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: Ledger.corner, style: .continuous)
                .strokeBorder(focused ? Ledger.ink : Ledger.line, lineWidth: focused ? 2 : 1)
        )
    }
}
