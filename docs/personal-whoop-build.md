# Personal WHOOP build

The **App Personal** Xcode scheme is a development build for the developer's own iPhone. It isn't distributed, so the public [privacy policy](../public/legal/privacy-policy.html) describes only the public app. This note records what the personal build adds. To build it, follow **Personal WHOOP 4.0 sync** in the [iPhone build instructions](../ios/README.md).

## What it reads and keeps

- If you pair a WHOOP 4.0 in this build, your iPhone can also read its battery level and sync stored recordings when it reconnects.
- It saves the original records and the transfer position in a protected local archive for your signed-in account. Depending on the firmware, the records can include heart rate, beat intervals, motion and other sensor measurements.
- If you run a seated morning check, the phone uses beat intervals to calculate HRV and pulse and saves the result locally.
- Disconnecting or forgetting the strap leaves the strap history and morning checks this build saved on that iPhone.

## Cloud connections

The personal build loads the `ios` branch deployment over HTTPS. It connects Oura, WHOOP and Strava the same way as the public app: the sign-in opens in the system authentication session (`OTDevice.authorizeProvider`), and the app then confirms the connection with your own session at `/api/<provider>/confirm`. See [Connections from the iPhone app](provider-integration.md#connections-from-the-iphone-app), including its limits: the confirmation comes back over the `ovt-provider` custom URL scheme, which another app on the same iPhone can register, and a provider account links to only one 0VERTRAINED account.

For this to work:

- Apply `supabase/migration_v43_native_oauth_confirm.sql` to the Supabase project the `ios` deployment uses.
- The provider's redirect URI must be on `0vertrained.netlify.app` or `ios--0vertrained.netlify.app`. Those are the only callback hosts `DevicePlugin.swift` opens. Oura uses the deployment's own address.
- If the redirect URI points at another deployment than the `ios` one, both need the same Supabase project and the same `TOKEN_ENCRYPTION_KEY`. One keeps the code and the other confirms it.
