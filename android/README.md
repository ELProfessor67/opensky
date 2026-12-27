# Opensky for Android

Talk to Opensky through your phone, hear its replies there and watch your computer’s screen live. Needs Android 8 or later and Opensky on the computer from this source code.

## Install it

There’s no download yet. Build it with JDK 21, the Android SDK (platform 37, build tools 36) and Gradle 9.9.4:

```sh
cd android
gradle assembleDebug
```

Copy `app/build/outputs/apk/debug/app-debug.apk` to the phone and open it. Android asks once whether to allow apps from that place. With USB debugging on, `adb install` does the same.

## Connect

1. On the computer, open **Settings → Phone → Add a phone**.
2. Open Opensky on the phone and scan the code.
3. Check that both show the same four digits and choose **Allow** on the computer.
4. Click the phone in the list, or tap the computer on the phone.

Next time only step 4 is left. The app has to be open on the phone to connect. After that the screen can be off.

## Connecting over the internet

On the same network the two talk directly. Anywhere else, a public relay helps them find each other and the sound and picture still go directly. Some mobile and company networks don’t allow that. A TURN server passes on the still encrypted sound and picture there.

**With Cloudflare.** It includes 1,000 GB a month for free and charges for more. In the [Cloudflare dashboard](https://dash.cloudflare.com/?to=/:account/realtime/turn), create a TURN key under **Realtime → TURN Server**. Set `OPENSKY_CLOUDFLARE_TURN_ID` to its key ID and `OPENSKY_CLOUDFLARE_TURN_SECRET` to its secret, and start Opensky on the computer again. The secret is shown only once. Don’t put it in a file you share. Nothing changes on the phone.

**With your own.** Set `OPENSKY_TURN_URL`, `OPENSKY_TURN_USERNAME` and `OPENSKY_TURN_PASSWORD` before starting Opensky on the computer. [What each side receives](../SECURITY.md#your-phone).

## Test

```sh
gradle testDebugUnitTest
```

The tests run the app’s code against the computer’s, on one machine, and draw the screens into `app/build/screens`. They need Node.js and `npm ci` in the folder above.
