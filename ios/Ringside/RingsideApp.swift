import SwiftUI

@main
struct RingsideApp: App {
    @UIApplicationDelegateAdaptor(Notifications.self) var delegate
    @Environment(\.scenePhase) var scenePhase
    @StateObject private var store = Store.shared
    #if targetEnvironment(simulator)
    @State private var tab = CommandLine.arguments.contains("--alarms") ? 1 : 0
    #else
    @State private var tab = 0
    #endif

    var body: some Scene {
        WindowGroup {
            TabView(selection: $tab) {
                Tab("Programme", systemImage: "calendar", value: 0) { Program(delegate: delegate) }
                Tab("Mes réveils", systemImage: "alarm.fill", value: 1) {
                    Reminders(delegate: delegate, tab: $tab)
                }.badge(store.reminders.filter { $0.fight != "test" }.count)
            }
            .environmentObject(store)
            .tint(Color.lime)
            .preferredColorScheme(.dark)
            .environment(\.locale, Locale(identifier: "fr_FR"))
            .task(id: scenePhase) {
                guard scenePhase == .active else { return }
                while !Task.isCancelled {
                    await store.refresh()
                    let delay = store.offline ? 12 : (store.schedule?.refreshInterval(at: Date()) ?? 15)
                    try? await Task.sleep(for: .seconds(delay))
                }
            }
            .alert("Réveil", isPresented: Binding(get: { store.error != nil }, set: { _ in store.error = nil })) {
                if store.showSettings {
                    Button("Ouvrir les réglages") {
                        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                    }
                }
                Button("OK", role: .cancel) {}
            } message: { Text(store.error ?? "") }
        }
    }
}

struct FeedWarning: View {
    @EnvironmentObject private var store: Store
    var body: some View {
        if store.offline {
            Label("Hors ligne · programme enregistré", systemImage: "wifi.slash")
                .font(.footnote).foregroundStyle(.orange)
        } else if let missing = store.schedule?.missing, !missing.isEmpty {
            Label("Mise à jour indisponible · " + missing.joined(separator: ", ").uppercased(), systemImage: "exclamationmark.triangle")
                .font(.footnote).foregroundStyle(.orange)
        }
    }
}

struct HelpButton: View {
    @State private var showing = false
    var body: some View {
        Button("Aide", systemImage: "questionmark.circle") { showing = true }
            .labelStyle(.iconOnly).font(.title2)
            .foregroundStyle(Color.muted)
            .frame(width: 44, height: 44)
            .sheet(isPresented: $showing) {
                VStack(alignment: .leading, spacing: 16) {
                    SectionHeader(title: "Comment activer le réveil ?")
                    Text("Choisis ton combat et touche **Me réveiller pour ce combat**. Si ton iPhone te le demande, touche **Autoriser**.")
                    Button("Compris") { showing = false }.buttonStyle(PrimaryStyle())
                }.padding(24).presentationDetents([.height(290), .medium]).presentationDragIndicator(.visible)
            }
    }
}

struct Program: View {
    @EnvironmentObject private var store: Store
    let delegate: Notifications
    @State private var searching = false
    @State private var query = ""
    @State private var sport = "Tous"
    @FocusState private var focused: Bool

    private var cards: [Card] {
        (store.schedule?.visible ?? []).filter { sport == "Tous" || sport == $0.discipline }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 18) {
                    header
                    sports
                    FeedWarning()
                    if store.schedule == nil && !store.offline {
                        loading
                    } else if !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        results
                    } else if let featured = cards.min(by: { $0.rank < $1.rank }), let fight = featured.main {
                        highlight(featured, fight)
                        let upcoming = cards.filter { $0.id != featured.id }
                        if !upcoming.isEmpty {
                            SectionHeader(title: "Les autres affiches").padding(.top, 5)
                            ForEach(upcoming) { card in
                                if let main = card.main {
                                    NavigationLink {
                                        FightList(cardID: card.id, delegate: delegate)
                                    } label: {
                                        EventRow(card: card, fight: main)
                                    }.buttonStyle(.plain)
                                }
                            }
                        }
                    } else { empty }
                }.padding(.horizontal, 16).padding(.top, 10).padding(.bottom, 24)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Color.canvas.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
            .refreshable { await store.refresh() }
        }
    }

    private var header: some View {
        HStack(spacing: 7) {
            if searching {
                HStack {
                    Image(systemName: "magnifyingglass").foregroundStyle(Color.muted)
                    TextField("Combattant, ville ou événement", text: $query)
                        .focused($focused).autocorrectionDisabled().submitLabel(.search)
                        .onAppear { focused = true }
                    if !query.isEmpty {
                        Button("Effacer", systemImage: "xmark.circle.fill") { query = "" }
                            .labelStyle(.iconOnly).foregroundStyle(Color.muted)
                    }
                }.padding(.horizontal, 12).frame(minHeight: 46).background(Color.panel, in: Capsule())
                Button("Fermer", systemImage: "xmark") {
                    query = ""
                    searching = false
                }.labelStyle(.iconOnly).frame(width: 44, height: 44)
            } else {
                Image("Mark").resizable().frame(width: 35, height: 35)
                    .clipShape(RoundedRectangle(cornerRadius: 9)).accessibilityHidden(true)
                Text("RINGSIDE").font(.display(30)).tracking(0.6).accessibilityAddTraits(.isHeader)
                Spacer()
                Button("Rechercher", systemImage: "magnifyingglass") {
                    searching = true
                    focused = true
                }
                .labelStyle(.iconOnly).font(.title3.bold()).foregroundStyle(.white)
                .frame(width: 44, height: 44).background(Color.panel, in: Circle())
                HelpButton()
            }
        }
    }

    private var sports: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(["Tous", "MMA", "Boxe", "Kick-boxing", "Muay-thaï"], id: \.self) { name in
                    Button {
                        sport = name
                    } label: {
                        Text(name).font(.footnote.weight(.semibold))
                            .padding(.horizontal, 10).frame(minHeight: 39)
                            .background(sport == name ? Color.lime : Color.panel, in: Capsule())
                            .foregroundStyle(sport == name ? Color.black : Color.white)
                    }
                    .accessibilityAddTraits(sport == name ? .isSelected : [])
                }
            }
        }
    }

    private func highlight(_ card: Card, _ fight: Fight) -> some View {
        VStack(spacing: 0) {
            NavigationLink {
                FightList(cardID: card.id, delegate: delegate)
            } label: {
                VStack(spacing: 9) {
                    Poster(card: card, fight: fight)
                    Text(fight.when).font(.subheadline.weight(.medium)).foregroundStyle(Color.muted)
                    if let current = card.current, current.id != fight.id {
                        Label(current.shortTitle + " · " + current.status, systemImage: "waveform")
                            .font(.footnote.bold()).foregroundStyle(Color.lime)
                    }
                }.contentShape(Rectangle())
            }.buttonStyle(.plain)
            WakeControl(card: card, fight: fight, delegate: delegate).padding(.horizontal, 14).padding(.top, 16)
            NavigationLink {
                FightList(cardID: card.id, delegate: delegate)
            } label: {
                HStack(spacing: 7) {
                    Text(card.fights.count > 1 ? "Voir les \(card.fights.count) combats" : "Voir la fiche")
                    Image(systemName: "chevron.right").font(.caption.bold())
                }.font(.subheadline.bold()).frame(maxWidth: .infinity, minHeight: 50)
            }.buttonStyle(.plain)
        }
        .background(Color.panel)
        .clipShape(RoundedRectangle(cornerRadius: 23))
        .overlay(RoundedRectangle(cornerRadius: 23).stroke(.white.opacity(0.08)))
    }

    @ViewBuilder private var results: some View {
        let matches = Match.results(cards, query)
        if matches.isEmpty {
            ContentUnavailableView("Aucun résultat", systemImage: "magnifyingglass",
                                   description: Text("Essaie un autre nom ou change de sport."))
        } else {
            ForEach(matches) { match in
                VStack(spacing: 13) {
                    NavigationLink {
                        FightList(cardID: match.card.id, delegate: delegate)
                    } label: {
                        EventRow(card: match.card, fight: match.fight, fullNames: true)
                    }.buttonStyle(.plain)
                    WakeControl(card: match.card, fight: match.fight, delegate: delegate)
                }.padding(.vertical, 8)
            }
        }
    }

    private var loading: some View {
        RoundedRectangle(cornerRadius: 22).fill(Color.panel)
            .frame(height: 340)
            .overlay { ProgressView("Chargement du programme").tint(.lime) }
    }

    private var empty: some View {
        VStack {
            ContentUnavailableView(store.offline ? "Programme indisponible" : "Aucun combat prévu", systemImage: "calendar",
                description: Text(store.offline ? "Vérifie ta connexion et réessaie." : "Le programme sera complété à l’annonce des prochaines affiches."))
            Button("Actualiser") { Task { await store.refresh() } }.buttonStyle(.bordered)
        }
    }
}

struct EventRow: View {
    @EnvironmentObject private var store: Store
    let card: Card
    let fight: Fight
    var fullNames = false
    var body: some View {
        HStack(spacing: 13) {
            PairArtwork(card: card, fight: fight)
                .frame(width: 95, height: 88).clipShape(RoundedRectangle(cornerRadius: 14))
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 5) {
                    if store.reminders.contains(where: { $0.fight == fight.id }) { Image(systemName: "alarm.fill") }
                    Text(card.discipline.uppercased() + " · " + (card.league ?? card.city).uppercased())
                }.font(.caption2.bold()).tracking(0.45).foregroundStyle(Color.lime)
                Text(fullNames ? fight.title : fight.shortTitle)
                    .font(.headline).fixedSize(horizontal: false, vertical: true)
                Text(fight.when).font(.footnote).foregroundStyle(Color.muted)
                if !card.supportsLive(fight) {
                    Text("Programme seul").font(.caption).foregroundStyle(Color.muted)
                } else if fight.signal == "wait" && card.stale != true && !store.offline && store.schedule?.apns == true {
                    let hasWake = store.reminders.contains { $0.fight == fight.id && $0.kind == .tracking }
                    Label(hasWake ? "Réveil activé" : "Réveil disponible", systemImage: hasWake ? "checkmark.circle.fill" : "alarm")
                        .font(.caption).foregroundStyle(hasWake ? Color.lime : Color.muted)
                }
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(Color.muted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}
