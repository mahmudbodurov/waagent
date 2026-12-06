# iPhone control (WebDriverAgent)

The bot can control the owner's iPhone or iPad: open apps, read the screen, tap, type, swipe and
press Home or the volume buttons. It uses [WebDriverAgent](https://github.com/appium/WebDriverAgent)
(WDA), Apple's XCTest-based automation server, so no jailbreak is needed. It costs nothing: a
free Apple ID is enough to sign WDA.

Only the owner can use it, and only from a private chat (WhatsApp DM, Telegram DM or the panel's web chat).
The tools stay hidden from the model until `IOS_WDA_URL` is set.

## Setup (one time, on the Mac that runs the bot)

1. Install Xcode and add your Apple ID in **Xcode → Settings → Accounts**. A free account works.
2. Install the iOS platform: **Xcode → Settings → Components**, or run `xcodebuild -downloadPlatform iOS`.
3. On the iPhone, turn on **Settings → Privacy & Security → Developer Mode** and restart.
4. Get WDA and the USB port forwarder:

   ```bash
   git clone --depth 1 https://github.com/appium/WebDriverAgent.git ~/WebDriverAgent
   brew install libimobiledevice
   ```

5. Add your team ID (shown in Xcode → Settings → Accounts) and the WDA URL to `.env`:

   ```bash
   npm run setup -- --set WDA_TEAM_ID=<team id> --set IOS_WDA_URL=http://127.0.0.1:8100
   ```

6. Connect the iPhone by USB, unlock it, and run `npm run ios:wda`. The first run builds WDA.
   If it fails with "not been explicitly trusted", go to
   **Settings → General → VPN & Device Management** on the iPhone, trust your Apple ID, and run
   the command again. Leave it running while you use the bot; it prints `WebDriverAgent is ready.`

With a free Apple ID the signature expires after 7 days. When that happens, run
`npm run ios:wda -- --build`.

## Usage

Ask in a DM, for example:

- "Open Settings on my iPhone and tell me which Wi-Fi network it's on"
- "Telefonumda Spotify-ı aç və musiqini dayandır"
- "Send me a screenshot of my phone"

The model uses `ios_open_app`, then reads the screen with `ios_screen` (labels and tap points from
the accessibility tree, so it works with text-only models). It then acts with
`ios_tap`, `ios_type` and `ios_swipe`, and checks the result with `ios_screen` again.
`ios_screenshot` sends a picture of the screen to the chat.

## Safety

- The model is told to ask you before sending messages, calling, buying, deleting or changing
  settings on the phone. It never enters passcodes or passwords, and `ios_lock` can only wake the
  screen, not unlock it.
- You can turn the whole **iPhone** tool group off in the admin panel under Tools.
- Anyone who can reach `IOS_WDA_URL` can control the phone. Keep WDA on USB/`iproxy` or a trusted
  network, and never expose port 8100 to the internet.
