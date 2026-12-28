self.addEventListener("push", (event) => {
  const { id, title, body } = event.data.json();
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag: id,
      data: id,
      icon: "/assets/icon.png",
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openFight(event.notification.data));
});

async function openFight(fight) {
  // An existing tab may already own the active alarm and its unlocked audio.
  const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
  const current = windows.find((client) => new URL(client.url).pathname === "/");
  if (current) {
    current.postMessage({ fight });
    return current.focus();
  }
  return clients.openWindow("/?fight=" + encodeURIComponent(fight));
}
