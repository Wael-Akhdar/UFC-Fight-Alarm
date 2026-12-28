function alarmWav() {
  const rate = 22050,
    secs = 1.6,
    n = Math.floor(rate * secs);
  const buf = new ArrayBuffer(44 + n * 2),
    v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  w(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  w(36, "data");
  v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const t = i / rate,
      beat = t % 0.2,
      burst = t < 1.0; // 80 ms de silence initial pour activer le son au toucher
    const on = burst && beat >= 0.08;
    const f = Math.floor(t / 0.2) % 2 ? 1568 : 1046;
    const x = on
      ? 0.55 * Math.sign(Math.sin(2 * Math.PI * f * t)) + 0.4 * Math.sin(2 * Math.PI * f * 2 * t)
      : 0;
    v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x)) * 32000, true);
  }
  return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}
export function alarm({ $, t, save, read, findEvent, signal, label, time, toast, onChange }) {
  const night = $("#night");
  let armed = read("armed", null),
    audio,
    lock,
    vibration,
    timer,
    testing = false,
    unlocked = false,
    activating = false,
    lastData;

  // Do not announce the same live region on every refresh.
  function message(selector, text) {
    const node = $(selector);
    if (node.textContent !== text) node.textContent = text;
  }

  function play() {
    if (!audio) {
      audio = new Audio(alarmWav());
      audio.loop = true;
      audio.setAttribute("playsinline", "");
    }
    audio.currentTime = 0;
    return audio.play();
  }
  function tick() {
    $("#clock").textContent = time(Date.now());
    timer = setTimeout(tick, 60000 - (Date.now() % 60000));
  }
  function check() {
    if (!armed || night.classList.contains("ringing")) return;
    message(
      "#check",
      activating
        ? ""
        : !unlocked
          ? t("Teste le son pour le réactiver.|Test sound to re-enable audio.")
          : !lock
            ? t("Vérifie que l’écran reste allumé.|Make sure the screen stays on.")
            : "",
    );
  }
  async function awake() {
    if (!armed || lock || document.hidden) return;
    try {
      const current = await navigator.wakeLock.request("screen");
      if (!armed || lock) {
        await current.release();
        return;
      }
      lock = current;
      lock.addEventListener("release", () => {
        if (current === lock) lock = null;
        check();
      });
    } catch {
      // The warning below also covers browsers without the Screen Wake Lock API.
    }
    check();
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && armed) {
      awake();
      clearTimeout(timer);
      tick();
    }
  });

  function ring(message) {
    night.classList.add("ringing");
    $("#nightMode").textContent = testing ? t("Test du son|Sound test") : t("Réveil|Alarm");
    $("#nightStatus").textContent = message;
    $("#check").textContent = "";
    $("#stop").focus();
    play()
      .then(() => (unlocked = true))
      .catch(() => {
        unlocked = false;
        if (night.classList.contains("ringing"))
          $("#check").textContent = t("Lecture audio bloquée.|Audio playback blocked.");
      });
    if (navigator.vibrate) {
      navigator.vibrate(800);
      vibration = setInterval(() => navigator.vibrate(800), 1100);
    }
  }

  function test() {
    testing = true;
    ring(t("Tu entends le réveil ?|Can you hear the alarm?"));
  }

  function release() {
    clearTimeout(timer);
    save("armed", null);
    armed = null;
    lock?.release().catch(() => {});
    lock = null;
    onChange();
  }

  function end() {
    if (!armed) return night.close();
    audio?.pause();
    clearInterval(vibration);
    navigator.vibrate?.(0);
    night.classList.remove("ringing");
    if (testing) {
      testing = false;
      $("#test").focus();
      return update(lastData);
    }
    release();
    night.close();
    toast(t("Réveil désactivé|Alarm disabled"));
  }

  async function arm(f) {
    armed = { id: f.id, label: label(f) };
    activating = true;
    save("armed", armed);
    awake();
    update(lastData);
    onChange();
    if (night.classList.contains("ringing")) {
      activating = false;
      return;
    }
    // Unlock this exact element synchronously within the user's tap.
    try {
      await play();
      if (!night.classList.contains("ringing")) audio.pause();
      unlocked = true;
    } catch {
      unlocked = false;
    }
    activating = false;
    check();
  }

  function update(data) {
    lastData = data;
    if (!armed || night.classList.contains("ringing")) return;
    if (!night.open) {
      night.classList.remove("finished");
      $("#cancel").textContent = t("Annuler le réveil|Cancel alarm");
      $("#cancel").removeAttribute("aria-label");
      night.showModal();
      tick();
    }
    check();
    message("#nightTitle", armed.label);
    const e = findEvent(armed.id);
    if (!data || e?.stale || (!e && data.missing.length)) {
      $("#nightMode").textContent = t("Reconnexion|Reconnecting");
      message("#nightStatus", t("En attente du direct…|Waiting for live updates…"));
      return;
    }
    if (!e || e.tracking !== "results") {
      $("#nightMode").textContent = t("Réveil indisponible|Alarm unavailable");
      message("#nightStatus", t("Combat absent du suivi en direct.|This fight has no live coverage."));
      return;
    }
    const fight = e.fights.find((f) => f.id === armed.id);
    const result = signal(e, fight);
    if (result === "cancel" || result === "over") {
      $("#nightMode").textContent = t("Suivi terminé|Tracking ended");
      $("#nightStatus").textContent =
        result === "cancel" ? t("Combat annulé.|Fight cancelled.") : t("Combat terminé.|Fight finished.");
      night.classList.add("finished");
      $("#cancel").textContent = t("Fermer|Close");
      $("#cancel").focus();
      $("#check").textContent = "";
      release();
    } else if (result === "live")
      ring(
        fight.entering
          ? t("Les combattants font leur entrée !|Walkouts have started!")
          : t("Ton combat a commencé !|Your fight has started!"),
      );
    else if (result === "next") ring(t("C’est le prochain combat !|Your fight is next!"));
    else {
      message("#nightMode", t("Réveil activé|Alarm on"));
      const live = e.fights.find((f) => f.signal === "live");
      const remaining = e.fights
        .slice(0, e.fights.indexOf(fight))
        .filter((f) => !["cancel", "over"].includes(f.signal)).length;
      message(
        "#nightStatus",
        live
          ? t("En direct · |Live · ") + label(live)
          : remaining
            ? remaining +
              t(
                remaining === 1
                  ? " combat avant le tien| fight before yours"
                  : " combats avant le tien| fights before yours",
              )
            : t("En attente du début du combat…|Waiting for the fight to start…"),
      );
    }
  }

  $("#stop").onclick = $("#cancel").onclick = end;
  $("#test").onclick = test;
  night.oncancel = (e) => {
    e.preventDefault();
    end();
  };
  if (armed) {
    awake();
    update(null);
  }
  return {
    arm,
    update,
    get armed() {
      return Boolean(armed);
    },
  };
}
