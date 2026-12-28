import SwiftUI

struct WakeControl: View {
    @EnvironmentObject private var store: Store
    let card: Card
    let fight: Fight
    let delegate: Notifications
    var compact = false
    private var item: Reminder? { store.reminders.first { $0.fight == fight.id && $0.kind == .tracking } }
    private var pending: Bool { store.pendingFightID == fight.id }

    var body: some View {
        Group {
            if let item {
                VStack(alignment: .leading, spacing: 7) {
                    HStack {
                        Label("Réveil activé", systemImage: "checkmark.circle.fill")
                            .foregroundStyle(Color.lime).font(.headline)
                        Spacer()
                        Button("Annuler") { Task { await store.remove(item) } }
                            .font(.subheadline).foregroundStyle(Color.muted).frame(minHeight: 42)
                    }
                    if store.offline || card.stale == true {
                        Text("Suivi interrompu · en attente de connexion").foregroundStyle(.orange).font(.footnote)
                    } else {
                        Text(card.progress(for: fight)).font(.subheadline.bold())
                        Text(card.guidance(for: fight)).foregroundStyle(Color.muted).font(.footnote)
                    }
                }
                .padding(.horizontal, 14).padding(.bottom, 13).padding(.top, 2)
                .background(Color.lime.opacity(0.07), in: RoundedRectangle(cornerRadius: 15))
            } else if fight.signal != "wait" {
                Text(fight.status).font(.subheadline.bold()).foregroundStyle(fight.closed ? Color.muted : Color.lime)
            } else if !card.supportsLive(fight) {
                Label("Pas de suivi en direct pour ce combat", systemImage: "info.circle")
                    .font(.footnote).foregroundStyle(Color.muted)
            } else if store.offline || card.stale == true || store.schedule?.apns != true {
                Label("Réveil indisponible pour le moment", systemImage: "exclamationmark.triangle")
                    .font(.footnote).foregroundStyle(.orange)
            } else if compact {
                Button(action: activate) {
                    buttonLabel.frame(maxWidth: .infinity, minHeight: 45)
                        .font(.subheadline.bold()).foregroundStyle(Color.lime)
                        .background(Color.lime.opacity(0.085), in: RoundedRectangle(cornerRadius: 12))
                }.disabled(store.busy)
            } else {
                Button(action: activate) { buttonLabel }.buttonStyle(PrimaryStyle()).disabled(store.busy)
            }
        }.sensoryFeedback(.success, trigger: item != nil) { _, active in active }
    }

    @ViewBuilder private var buttonLabel: some View {
        if pending {
            HStack { ProgressView().tint(compact ? Color.lime : Color.black); Text("Activation…") }
        } else {
            let fixed = store.reminders.contains { $0.fight == fight.id && $0.kind == .alarm }
            Label(fixed ? "Passer du réveil fixe au direct" : "Me réveiller pour ce combat", systemImage: "alarm.fill")
        }
    }
    private func activate() {
        Task { await store.create(fight, delegate: delegate) }
    }
}

struct FightList: View {
    @EnvironmentObject private var store: Store
    let cardID: String
    let delegate: Notifications

    var body: some View {
        if let card = store.schedule?.events.first(where: { $0.id == cardID }) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    FeedWarning()
                    if card.stale == true {
                        Label("Résultats momentanément indisponibles", systemImage: "exclamationmark.triangle")
                            .font(.footnote).foregroundStyle(.orange)
                    }
                    if let main = card.main {
                        Poster(card: card, fight: main).clipShape(RoundedRectangle(cornerRadius: 20))
                        Text([card.venue, card.city, card.broadcast].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                            .foregroundStyle(Color.muted).font(.footnote)
                    }
                    if let current = card.current {
                        Label(current.title + " · " + current.status, systemImage: "waveform")
                            .font(.subheadline.bold()).foregroundStyle(Color.lime)
                    }
                    let bouts = Array(card.fights.reversed())
                    ForEach(Array(bouts.enumerated()), id: \.element.id) { index, fight in
                        if index == 0 || bouts[index-1].segmentName != fight.segmentName {
                            SectionHeader(title: fight.segmentName).padding(.top, 6)
                        }
                        bout(card, fight)
                    }
                }.padding(16)
            }
            .refreshable { await store.refresh() }
            .background(Color.canvas.ignoresSafeArea())
            .navigationBarTitleDisplayMode(.inline)
            .navigationTitle(card.eventName)
            .toolbar { HelpButton() }
        } else {
            ContentUnavailableView("Carte indisponible", systemImage: "calendar")
        }
    }

    private func bout(_ card: Card, _ fight: Fight) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(fight.when)
                    .foregroundStyle(["next", "live"].contains(fight.signal) ? Color.lime : Color.muted)
                Spacer(minLength: 4)
                if let category = fight.category { Text(category).foregroundStyle(Color.muted).multilineTextAlignment(.trailing) }
            }.font(.caption.weight(.medium))
            BoutNames(fight: fight)
            if fight.signal == "wait" {
                WakeControl(card: card, fight: fight, delegate: delegate, compact: card.main?.id != fight.id)
            } else if fight.signal == "live", fight.entering != true, let round = fight.round, round > 0 {
                Text("Round \(round)" + ((fight.clock ?? "-") == "-" ? "" : " · " + (fight.clock ?? "")))
                    .font(.subheadline.bold()).foregroundStyle(Color.lime)
            }
        }.padding(15).background(Color.panel, in: RoundedRectangle(cornerRadius: 18))
    }
}

struct Reminders: View {
    @EnvironmentObject private var store: Store
    let delegate: Notifications
    @Binding var tab: Int
    private var active: [Reminder] { store.reminders.filter { $0.fight != "test" }.sorted { $0.date < $1.date } }
    private var test: Reminder? { store.reminders.first { $0.fight == "test" } }

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 18) {
                    HStack {
                        Text("MES RÉVEILS").font(.display(34)).accessibilityAddTraits(.isHeader)
                        Spacer()
                        HelpButton()
                    }
                    FeedWarning()
                    if store.pendingCancellations > 0 {
                        Label("Réveil désactivé sur cet iPhone. Annulation en cours de synchronisation.", systemImage: "arrow.triangle.2.circlepath")
                            .font(.footnote).foregroundStyle(Color.muted)
                    }
                    if active.isEmpty {
                        VStack(spacing: 15) {
                            Image(systemName: "alarm.fill").font(.system(size: 33)).foregroundStyle(Color.lime)
                                .frame(width: 75,height: 75).background(Color.lime.opacity(0.1), in: Circle())
                            Text("Aucun réveil actif").font(.title3.bold())
                            Text("Choisis le combat que tu veux voir. Ringside suivra la soirée pour toi.")
                                .multilineTextAlignment(.center).foregroundStyle(Color.muted)
                            Button("Choisir un combat") { tab = 0 }.buttonStyle(PrimaryStyle()).padding(.top, 6)
                        }.padding(22).background(Color.panel, in: RoundedRectangle(cornerRadius: 22))
                    }
                    ForEach(active) { item in
                        reminder(item)
                    }
                    testPanel
                }.padding(16)
            }
            .refreshable { await store.refresh() }
            .background(Color.canvas.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
        }
    }

    private func reminder(_ item: Reminder) -> some View {
        let card = store.schedule?.card(for: item.fight)
        let fight = card?.fights.first { $0.id == item.fight }
        return VStack(alignment: .leading, spacing: 14) {
            if let card, let fight {
                NavigationLink {
                    FightList(cardID: card.id, delegate: delegate)
                } label: { EventRow(card: card, fight: fight, fullNames: true) }.buttonStyle(.plain)
                if item.kind == .tracking && !store.offline && card.stale != true {
                    let prior = card.before(fight)
                    if !prior.isEmpty {
                        let done = prior.filter(\.closed).count
                        ProgressView(value: Double(done), total: Double(prior.count))
                            .accessibilityLabel("Progression de la carte")
                    }
                    Text(card.progress(for: fight)).font(.headline)
                    Text(card.guidance(for: fight)).font(.footnote).foregroundStyle(Color.muted)
                }
            } else {
                Text(item.title).font(.title3.bold())
                Text("Carte indisponible. En attente de la prochaine mise à jour.").font(.footnote).foregroundStyle(.orange)
            }
            if item.kind != .tracking {
                Text(item.button + " · " + item.date.formatted(date: .abbreviated, time: .shortened))
                    .font(.subheadline).foregroundStyle(Color.muted)
                if let card, let fight, item.kind == .alarm && item.date.timeIntervalSinceNow > 10 {
                    WakeControl(card: card, fight: fight, delegate: delegate)
                }
            }
            Divider()
            Button("Annuler le réveil", role: .destructive) {
                Task { await store.remove(item) }
            }.frame(maxWidth: .infinity, minHeight: 36).font(.subheadline.bold())
        }.padding(16).background(Color.panel, in: RoundedRectangle(cornerRadius: 20))
    }

    @ViewBuilder private var testPanel: some View {
        if let test {
            VStack(alignment: .leading, spacing: 13) {
                Label("Test en cours", systemImage: "waveform").font(.headline).foregroundStyle(Color.lime)
                Text(store.confirmation ?? "Vérifie la sonnerie sur ton iPhone.").font(.subheadline)
                Button("Annuler le test") { Task { await store.remove(test) } }.buttonStyle(.bordered)
            }.frame(maxWidth: .infinity, alignment: .leading).padding(16).background(Color.panel, in: RoundedRectangle(cornerRadius: 18))
        } else {
            Button {
                let sample = Fight(id: "test", signal: "wait", names: ["Test Ringside"], photos: nil, est: nil)
                Task { await store.create(sample, delegate: delegate) }
            } label: {
                HStack(spacing: 13) {
                    if store.pendingFightID == "test" { ProgressView() }
                    else { Image(systemName: "speaker.wave.2.fill").font(.title3) }
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Tester le réveil").font(.headline)
                        Text("Signal de test dans 20 secondes").foregroundStyle(Color.muted).font(.footnote)
                    }
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption.bold())
                }.padding(16).background(Color.panel, in: RoundedRectangle(cornerRadius: 18))
            }.disabled(store.busy || store.offline)
            if let successful = store.lastSuccessfulTest, successful.timeIntervalSinceNow > -600 {
                Label("Signal reçu à \(successful.formatted(date: .omitted, time: .standard)) · réveil programmé par l’iPhone", systemImage: "checkmark.circle.fill")
                    .font(.footnote).foregroundStyle(Color.lime)
            }
        }
    }
}
