import SwiftUI

extension Color {
    static let lime = Color(red: 0.816, green: 0.988, blue: 0.224)
    static let canvas = Color(red: 0.035, green: 0.039, blue: 0.047)
    static let panel = Color(red: 0.097, green: 0.102, blue: 0.116)
    static let muted = Color(red: 0.706, green: 0.713, blue: 0.745)
}

extension Font {
    static func display(_ size: CGFloat) -> Font {
        .custom("Anton-Regular", size: size, relativeTo: .title2)
    }
}

struct PrimaryStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity, minHeight: 32)
            .padding(.horizontal, 12).padding(.vertical, 10)
            .foregroundStyle(.black)
            .background(Color.lime, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
            .opacity(enabled ? configuration.isPressed ? 0.72 : 1 : 0.6)
    }
}

struct SectionHeader: View {
    var title: String
    var body: some View {
        Text(title.uppercased()).font(.display(24))
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityAddTraits(.isHeader)
    }
}

// Decode off the UI thread. Keep thumbnails small, even when a source ships an entire poster.
private actor PhotoCache {
    static let shared = PhotoCache()
    private let images = NSCache<NSString, UIImage>()

    init() { images.totalCostLimit = 20 * 1024 * 1024 }

    func image(_ path: String, pixels: Int) async -> UIImage? {
        let key = "\(path):\(pixels)" as NSString
        if let cached = images.object(forKey: key) { return cached }
        guard let url = URL(string: path, relativeTo: Server.url)?.absoluteURL, url.scheme == "https" else { return nil }
        let request = URLRequest(url: url, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 10)
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200, !Task.isCancelled,
              let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceThumbnailMaxPixelSize: pixels,
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true
        ]
        guard let output = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        let result = UIImage(cgImage: output)
        images.setObject(result, forKey: key, cost: output.bytesPerRow * output.height)
        return result
    }
}

struct Portrait: View {
    let path: String
    let pixels: Int
    var fill = false
    var initials = ""
    @State private var photo: UIImage?

    var body: some View {
        Color.clear.overlay {
            if let photo {
                Image(uiImage: photo).resizable().aspectRatio(contentMode: fill ? .fill : .fit)
            } else if !initials.isEmpty {
                Text(initials).font(.display(21)).foregroundStyle(.secondary)
            }
        }
        .clipped().accessibilityHidden(true)
        .task(id: path) {
            photo = nil
            guard !path.isEmpty else { return }
            let image = await PhotoCache.shared.image(path, pixels: pixels)
            if !Task.isCancelled { photo = image }
        }
    }
}

struct PairArtwork: View {
    let card: Card
    let fight: Fight
    var large = false
    private static let posters = [
        "/assets/dallas.webp": "Dallas", "/assets/vegas.webp": "Vegas",
        "/assets/toronto.webp": "Toronto", "/assets/sydney.webp": "Sydney"
    ]
    var body: some View {
        RadialGradient(colors: [Color.lime.opacity(0.21), Color(white: 0.10), Color.canvas],
                       center: .center, startRadius: 0, endRadius: large ? 205 : 90)
        .overlay {
            if let poster = Self.posters[card.artwork ?? ""], card.fights.last?.id == fight.id {
                Image(poster).resizable().scaledToFill()
            } else if let path = card.artwork, card.fights.last?.id == fight.id {
                Portrait(path: path, pixels: large ? 1150 : 320, fill: true, initials: card.league ?? card.discipline)
            } else {
                HStack(spacing: 0) {
                    ForEach(Array(fight.names.enumerated()), id: \.offset) { index, name in
                        let path = fight.photos?.dropFirst(index).first ?? ""
                        Portrait(path: path, pixels: large ? 720 : 240, fill: true, initials: String(name.prefix(1)))
                    }
                }.saturation(0.18)
            }
        }
        .clipped().accessibilityHidden(true)
    }
}

struct StatusTag: View {
    let title: String
    var live = false
    var body: some View {
        HStack(spacing: 5) {
            if live { Circle().fill(.red).frame(width: 7, height: 7) }
            Text(title.uppercased()).font(.caption2.weight(.heavy)).tracking(0.5)
        }
        .padding(.horizontal, 9).padding(.vertical, 6)
        .foregroundStyle(live ? .white : .lime)
        .background(.black.opacity(0.78), in: Capsule())
    }
}

struct Poster: View {
    let card: Card
    let fight: Fight
    var body: some View {
        Color.panel.aspectRatio(1.48, contentMode: .fit)
            .overlay { PairArtwork(card: card, fight: fight, large: true) }
            .overlay {
                LinearGradient(stops: [
                    .init(color: .black.opacity(0.3), location: 0),
                    .init(color: .clear, location: 0.25),
                    .init(color: .clear, location: 0.5),
                    .init(color: .black.opacity(0.74), location: 0.80),
                    .init(color: .panel, location: 1)
                ], startPoint: .top, endPoint: .bottom)
            }
            .overlay(alignment: .topLeading) {
                HStack {
                    if card.current != nil {
                        StatusTag(title: "En direct", live: true)
                    } else {
                        StatusTag(title: card.discipline)
                    }
                    Spacer()
                    if !card.city.isEmpty {
                        Text(card.city.uppercased()).font(.caption.bold()).tracking(1).shadow(radius: 3)
                    }
                }.padding(14)
            }
            .overlay(alignment: .bottom) {
                VStack(spacing: 4) {
                    Text(card.eventName.uppercased()).font(.caption.bold()).tracking(1.4)
                        .foregroundStyle(Color.lime)
                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                        ForEach(Array(fight.surnames.enumerated()), id: \.offset) { index, surname in
                            if index > 0 { Text("VS").font(.display(19)).foregroundStyle(Color.lime) }
                            Text(surname.uppercased()).font(.display(36))
                        }
                    }
                }
                .lineLimit(1).minimumScaleFactor(0.48)
                .padding(.horizontal, 12).padding(.bottom, 3)
            }
            .clipped()
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(card.eventName), \(card.city), \(fight.title)")
    }
}

struct BoutNames: View {
    let fight: Fight
    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(fight.names.enumerated()), id: \.offset) { index, name in
                    HStack(spacing: 9) {
                        let path = fight.photos?.dropFirst(index).first ?? ""
                        Portrait(path: path, pixels: 152, fill: true, initials: String(name.prefix(1)))
                            .frame(width: 40, height: 40).background(Color.white.opacity(0.08), in: Circle()).clipShape(Circle())
                        Text(name).font(.headline).fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                        if let record = fight.records?.dropFirst(index).first, !record.isEmpty {
                            Text(record).font(.caption.monospacedDigit()).foregroundStyle(Color.muted)
                                .accessibilityLabel("Bilan \(record)")
                        }
                    }
                }
            }
        }
    }
}
