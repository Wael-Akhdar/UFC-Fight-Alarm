
// Used only by ui-ios.yml in the temporary simulator build.
@MainActor
private func captureSimulatorWindow() async {
    try? await Task.sleep(for: .seconds(5))
    guard let window = UIApplication.shared.connectedScenes
        .compactMap({ $0 as? UIWindowScene }).flatMap({ $0.windows }).first(where: { $0.isKeyWindow }) else { return }
    let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
        window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
    }
    try? image.pngData()?.write(to: URL.documentsDirectory.appendingPathComponent("check.png"))
}
