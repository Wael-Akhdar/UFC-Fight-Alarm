# Ringside · UFC Fight Alarm - Wake Up Right Before Your Fight

[Live schedule](https://ufc-reveil.ufc-reveil.workers.dev/?lang=en) · [Guide français](README.fr.md)

Ringside covers MMA, boxing, kickboxing and Muay Thai. The site supports French and English. The private iPhone app is in French and requires iOS 26 or later.

## Waking up for a fight

Choose **Me réveiller pour ce combat** on the main poster, in search results or on the fight card. **Mes réveils** shows the remaining bouts, cancellation and a manual end-to-end test.

| Signal | Decision |
| --- | --- |
| Detailed UFC coverage | Watch the progress of the preceding bouts. Once the previous bout ends, wait for a walkout, face-off, start of the first round or confirmed live status. |
| Previous bout finished in the same segment, results-only coverage | Wake for the next bout. Skip cancellations. |
| Opening bout or change of segment | Wait for a confirmed walkout or live start, avoiding the break after prelims. |
| Target already live | Wake if the earlier signal was missed. |
| Event time reached, missing results or stale feed | Keep waiting. Times are estimates. |
| Cancelled or finished | Stop the watch. Cancellations have no APNs sound. |

The server sends an APNs alert with background content and a short fallback sound. The phone matches the receipt to an active watch and requests an [AlarmKit alarm](https://developer.apple.com/documentation/AlarmKit/scheduling-an-alarm-with-alarmkit) three seconds later. Foreground updates can also trigger that same alarm. iOS may delay or prevent [background execution](https://developer.apple.com/documentation/uikit/uiapplicationdelegate/application(_:didreceiveremotenotification:fetchcompletionhandler:)). A push sound by itself respects the device’s notification settings. The web alarm needs a visible page, an awake screen and media volume.

## Worker

Use Node 24 for the built-in SQLite tests. From the repository root, run the following commands.

```sh
cd worker
npm ci
npm test
npm run check:push
npm run dev
```

- `npm run check:push` runs workerd with a temporary signing key and intercepts every network call. It exercises a previous result, a 20-second test and a cancelled watch. It takes about 25 seconds.
- `npm run check:live` makes read-only checks against the public site. To repeat until an absolute cutoff pass an ISO 8601 timestamp after `--`. The probe exits early on three consecutive failures.
- `GET /api/events` combines ESPN UFC/PFL and [editorial cards](worker/src/calendar.js). Add verified events in UTC, headliner last. Marketing pages and estimated times are insufficient to enable live alarms. Failed leagues are flagged. Cached fallback data is display-only. The shared response cache uses ETags and a remaining TTL of up to 60 seconds outside events, 4 seconds near live cards.
- `POST /api/alerts` returns a per-watch receipt. `DELETE /api/alerts` removes it. A single SQLite-backed [Durable Object](worker/src/watch.js) groups active watches by fight and source, reloads fresh results and schedules its next check. It sleeps when empty. Distant cards are checked at most four hours apart, with more frequent checks as the event starts. The final approach uses a four-second target interval, subject to upstream latency and platform scheduling.
- Device addresses are discarded after delivery, cancellation, permanent rejection or expiry. Normal retention ends about twelve hours after the estimated bout. Manual test watches expire in 90 seconds. A failed feed or temporary push failure is retried.
- Wrangler copies [shared logic](worker/src/logic.js) into web assets. The legacy ntfy engine is tested separately and is outside the active scheduler.
- For a new deployment, update the Worker name, VAPID_SUBJECT, APNS_BUNDLE_ID and app server URL. Keep the Durable Object migration in `wrangler.toml`. Generate VAPID keys once using `node scripts/vapid.mjs | npx wrangler secret bulk`. Rotating keys invalidates web subscriptions. Configure APNS_KEY (PKCS#8), APNS_KEY_ID and APPLE_TEAM_ID with Wrangler secrets. Keep signing material out of the project. Deploy with `npm run deploy`.
- The local desktop alarm still works with `python3 ufc_reveil.py --test` or `python3 ufc_reveil.py --combattant gane` at the project root.

## iPhone

The [Xcode project](ios/Ringside.xcodeproj) uses SwiftUI, AlarmKit and UserNotifications. The [offline regression tests](tests/ios/README.md) compile the app’s Swift logic against local substitutes. Run `sh tests/ios/run.sh` from the project root with Swift on the PATH. The fallback sound is generated with `python3 ios/alarm-sound.py`.

[Expo Workflows](https://docs.expo.dev/eas/workflows/pre-packaged-jobs/#build-an-xcode-project) builds the native target. Expo Go cannot run this app. Sign in to the linked Expo project and use these commands.

| Command | Result |
| --- | --- |
| `npm run ios:check` | Build for the iOS Simulator. |
| `npm run ios:ui` | Boot a simulator, check the resources, capture the screens and open the fight card with Maestro. |
| `npm run ios:beta` | Sign and upload to the private TestFlight group. |

The provisioning profile needs Push Notifications. EAS Submit uses the linked App Store Connect credentials. If only submission fails, retry with `npx eas-cli@28.5.0 submit -p ios --id BUILD_ID`. Only the internal Ringside Privé group is configured for automatic access. Check processing on [TestFlight](https://appstoreconnect.apple.com/apps/6851796074/testflight/ios).

On a physical iPhone use **Mes réveils → Tester le réveil**, then lock the phone. Verify an AlarmKit stop control appears, including when the phone is silent. Repeat once with cancellation. Local tests and simulator captures cannot verify Apple’s delivery or physical sound.

The [Dallas](worker/public/assets/dallas.webp), [Las Vegas](worker/public/assets/vegas.webp), [Toronto](worker/public/assets/toronto.webp), [Sydney](worker/public/assets/sydney.webp) and [Dubai](worker/public/assets/paul-doumbe.webp) posters use the built-in Imagegen tool. [Generation prompts](ARTWORK.md). Other images are loaded from event sources. Inter and Anton are bundled with their licenses.
