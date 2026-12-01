# Personal WHOOP build

The **App Personal** Xcode scheme is a development build for the developer's own iPhone. It isn't distributed, so the public [privacy policy](../public/legal/privacy-policy.html) describes only the public app. This note records what the personal build adds. To build it, follow **Personal WHOOP 4.0 sync** in the [iPhone build instructions](../ios/README.md).

## What it reads and keeps

- If you pair a WHOOP 4.0 in this build, your iPhone can also read its battery level and sync stored recordings when it reconnects.
- It saves the original records and the transfer position in a protected local archive for your signed-in account. Depending on the firmware, the records can include heart rate, beat intervals, motion and other sensor measurements.
- If you run a seated morning check, the phone uses beat intervals to calculate HRV and pulse and saves the result locally.
- Disconnecting or forgetting the strap leaves the strap history and morning checks this build saved on that iPhone.

## Cloud connections

The personal build loads the `ios` branch deployment over HTTPS. Capacitor opens provider sign-in pages (Oura, WHOOP, Strava) outside the app's web view, in Safari. A provider callback now links an account only in the browser that started the connection (`netlify/functions/_oauth-binding.js`), and Safari doesn't have the app's cookies. Until the personal build starts connections through the same system authentication session as the public app, connect cloud providers from the website or the public app.
