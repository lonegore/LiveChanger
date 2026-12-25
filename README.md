<div align="center">

<h1><img src="src/UI/LiveChanger.svg" width="32" height="32" align="absmiddle" alt=""> LiveChanger</h1>

<h2>Your music. Your speed. Your sound.</h2>

LiveChanger is a free Windows app for changing music speed and adding effects in real time.

![Yandex Music in LiveChanger with the controls matching the pink glow of My Vibe](docs/screenshots/showcase/my-vibe-en.jpg)

[![Download LiveChanger for Windows](docs/icons/download-dark-en.svg)](https://github.com/lonegore/LiveChanger/releases/latest)<br>
<sub>Windows 10 &amp; 11 · x64</sub>

[Русский](README.ru.md) · [Quick start](#quick-start) · [Roadmap](ROADMAP.md) · [Report a bug](https://github.com/lonegore/LiveChanger/issues)

</div>

## What you can do

- **Choose what you hear.** Play music in LiveChanger, capture a single app or process audio from the whole computer with a virtual audio cable.
- **Change speed from 0.75× to 1.25×.** Pitch drops as you slow a song down and rises as you speed it up. Save three favorite speeds.
- **Shape the sound in real time.** Add reverb, boost the bass, fine-tune ten EQ bands and save a mix of effects.
- **Follow the lyrics.** The current line stays highlighted as you change speed on supported tracks.
- **Make the player yours.** Switch between compact and large artwork and let the cover set the colors.
- **Keep listening while you work.** The [animated player background](docs/performance.md#english) keeps moving smoothly when another window has focus. Minimize or fully cover LiveChanger to stop drawing while audio processing and hotkeys stay active.

<table>
<tr>
<td width="54%"><img src="docs/screenshots/showcase/player-warm.jpg" width="100%" alt="Nokia in the compact player with warm colors"><br><img src="docs/screenshots/showcase/player-cool.jpg" width="100%" alt="The same player with a cool blue theme drawn from the artwork"></td>
<td width="46%"><img src="docs/screenshots/showcase/narrow.jpg" width="100%" alt="Large artwork in a window just 600 pixels wide"></td>
</tr>
</table>

## Music services

| Built-in service | Status |
| --- | --- |
| <img src="docs/icons/yandex-music.svg" width="18" height="18" align="absmiddle" alt=""> **Yandex Music** | Available (Web) |
| <img src="docs/icons/spotify.svg" width="18" height="18" align="absmiddle" alt=""> **Spotify** | Available (Web) |
| <img src="docs/icons/soundcloud.svg" width="18" height="18" align="absmiddle" alt=""> **SoundCloud** | Available (Web) |
| <img src="docs/icons/vk.svg" width="18" height="18" align="absmiddle" alt=""> **VK Music** | Available (Web) |
| <img src="docs/icons/music.svg" width="18" height="18" align="absmiddle" alt=""> Apple Music | Planned |

In **Services**, click the current service name to choose **Yandex Music**, **Spotify**, **SoundCloud** or **VK Music**. Playback continues as you switch between LiveChanger tabs. Opening another service closes the current site. If processing was on, it resumes with the same speed and effects when you play a track in the new service.

In a [side-by-side playback test](docs/performance.md#comparing-desktop-apps), LiveChanger with the Yandex Music site open at 0.90× used **536 MiB** of RAM. Yandex Music for Windows used **561 MiB** and had lower CPU and GPU usage. These are medians from one session with different playback settings.

Choose a **Startup service** in **Settings → General**. Set **Startup tab** to **Services** to load the site immediately. Otherwise, press ▶ in **Player** to resume a track the site has restored. If there’s no track yet, choose one in **Services**.

**Spotify** opens the official web player and keeps its profile in `Data/Spotify`. Enter the email linked to your Spotify account and complete any verification Spotify requests. Google sign-in is unavailable in the embedded window. If you usually sign in with Google, you can [set a Spotify password](https://www.spotify.com/password-reset) for the same account.

If WebView2 shows a certificate warning, **do not enter your details**. Check the Windows clock and update [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/).

If the form opens securely but sign-in only works in your browser, select **Use separate profile** on the Spotify sign-in page. LiveChanger remembers the selected profile and keeps the original data. To switch back, choose **Use main profile** on the same page. **Restart sign-in** opens a fresh form without resubmitting your code or password. If you see error **429**, wait before trying again.

Choose the web player on this computer as your playback device. The **Player** tab uses the controls Spotify makes available for your account, including playback, volume, Liked Songs, the queue and song radio.

**SoundCloud** lets you like tracks and start a station from the current track. The site profile lives in `Data/SoundCloud`. In **Settings → SoundCloud**, automatic mode tries a direct connection first, then [ByeDPI](https://github.com/hufrea/byedpi) if the initial connection fails. You can also choose a mode manually or specify an HTTP or SOCKS5 proxy. This setting applies only to SoundCloud.

For **VK Music**, sign in with VK ID to add tracks to your music and start a mix from a track. Your VK profile is stored separately in `Data/VKMusic`.

You can enable lyrics and allow [LRCLIB](https://lrclib.net/) searches separately for each service or open your own `.lrc` file.

Open **Services** to play **My Vibe**, browse your collection or search Yandex Music. The speed controls sit right below the site. Click the sun to match LiveChanger’s colors to the glow of My Vibe. Other tabs keep your usual theme.

*After you change the app language, reload the page or restart LiveChanger to apply it to Yandex Music.*

<details>
<summary>Catalog, alternate recordings and account access</summary>

Click **Yandex Music** next to the arrow above the site to open the service picker and LiveChanger’s own catalog (Beta). Scroll through liked tracks without changing pages. Use **Site** to return to the full web player.

**Originals** in the catalog uses the [F_ckCensor community index](https://github.com/fcensor-data/FkCensorData). Click **FC** to switch versions for a matching song. Automatic replacement is off by default. Recordings, lyrics and artwork are fetched separately from the community repositories.

The integration depends on the Yandex web player. Full playback and personal recommendations depend on your account, region and subscription. The sign-in profile is stored in `Data/YandexMusic` beside the application.

</details>

## Discord Rich Presence

Open the Discord desktop app and turn on **Settings → Discord → Show the current track on my Discord profile** in LiveChanger. This is off by default. Check Discord's activity privacy settings to choose who can see it.

LiveChanger shares the track title, artist, progress and available artwork from built-in services. You can show the service below the artist or use it in the header instead of LiveChanger. With the service in the header, turn off **Show the service icon on the cover** to keep just the track artwork. Hiding the service name in both places also hides its icon and the track link.

Other people viewing your activity see **LiveChanger on GitHub** and, when the service is visible and a public link is available, **Open track**. If Yandex Music provides no direct link, LiveChanger searches Yandex’s public catalog by artist and title and checks the duration and available artwork. Ambiguous matches are skipped. Settings shows which buttons were sent, since Discord hides them from the profile owner.

The timer follows the audio you hear, including buffer delay and speed changes. At ×0.75, a three-minute song takes four minutes on Discord. Turn on **Show playback speed next to the artist** to display the current speed, such as “×0.92”. This is off by default. Pausing keeps the card visible with a pause symbol and hides the timer and speed. External apps and whole-computer capture are excluded.

## Synced lyrics

In **Player**, click **Lyrics**. When word timings are available, Marble and Liquid Glass automatically highlight words as you hear them. With ordinary timestamps, the whole line lights up instead. Click a line to jump to it when seeking is available.

![Synced lyrics with the current line highlighted beside the artwork](docs/screenshots/showcase/synced-lyrics.jpg)

**Word by word.** The highlight moves across the current line as the vocals progress.

![Word timing with the sung part of the line in white](docs/screenshots/showcase/word-timing.jpg)

**Liquid Glass.** Turn on liquid lyrics to give the letters a glass finish. You can also let past lines break into droplets.

![Liquid Glass controls and glass letters dissolving into droplets](docs/screenshots/showcase/liquid-glass.jpg)

In **Settings → Lyrics**, **Auto-select** shows settings for the current player. Choose another player in the list to configure it separately. External players need a linked Windows media session that reports track details and duration. When capturing the entire computer, select the player that supplies this information.

- **Automatic** first checks the lyrics available in Yandex Music or Spotify. If the site has no synced lyrics, LiveChanger can search LRCLIB with your permission. You can also choose **Original only** or **LRCLIB only**. Previously enabled VK Music and SoundCloud searches stay enabled.
- In automatic mode for Yandex Music or Spotify, right-click the lyrics button in the player and enable **Prefer lyrics with word timing** to check LRCLIB while reading the original. LiveChanger keeps the original if it already has word timings or no matching version is found. Your manual selection takes priority.
- With permission, LiveChanger sends LRCLIB the title, artist, original duration and album when known. A custom search sends your query. **Enhanced search** checks additional versions. You can also allow unsynced text and scroll it manually.
- Right-click **Lyrics** to see the source, find another version, open a UTF-8 `.lrc` file or adjust timing in 0.1-second steps. Click the delay value to reset it. Delay adjustment is unavailable when Yandex Music supplies only the active line number.
- Drop an `.lrc` file onto the lyrics or the button. Your file takes priority and stays in `Data/Lyrics` alongside track choices and delays. Clearing the cache in Settings only removes LRCLIB downloads in `Data/LyricsCache` (up to 150 entries and 12 MiB). Cached lyrics can be used offline.

Lyrics follow the playhead as you drag it. If Yandex Music provides only the current line number, the preview is approximate. When you release the playhead, the highlight follows the service again.

By default, the player stays centered when a song has no synced lyrics. To keep the panel open and the artwork in place, right-click **Lyrics** and turn off **Auto layout**. LiveChanger remembers both settings.

Click the artwork to switch between compact and large covers. Hover over the speaker to adjust volume, or click it to mute and unmute.

## Effects and presets

Try **0.85×** with a touch of **Reverb** for a Slowed + Reverb mix. Or blend two of the eight **Atmospheres** and drag the star on the sound map to change the tone and sense of space. Use the **Effects** button in the player to compare the sound with and without effects.

| Reverb | Bass |
| :---: | :---: |
| ![Reverb controls](docs/screenshots/showcase/reverb.jpg) | ![Bass boost](docs/screenshots/showcase/bass.jpg) |
| **Equalizer** | **Atmospheres** |
| ![Ten-band equalizer](docs/screenshots/showcase/equalizer.jpg) | ![Atmosphere presets](docs/screenshots/showcase/atmospheres.jpg) |

*These screenshots are from a preview build. Some tabs may differ in the latest release.*

### VST3 effects

Open **Effects → VST3 → + Add**. An empty library shows the default folders. Edit the list and click **Scan**. Once you have plug-ins, use **Folders** to revisit the list. **Restore defaults** brings back the standard folders and keeps yours. You can also open a `.vst3` file or drop it onto the VST3 panel. **Only scan plug-ins you trust:** scanning and loading run their code with your Windows permissions.

- Click a developer’s name to see their plug-ins. Search by name or developer to expand matching groups automatically. Click ★ to save a favorite.
- Use up to 16 Windows x64 stereo effects at 48 kHz. Click **Start** to hear the chain after the built-in effects. VST2, instruments and MIDI are unsupported. VST3 is unavailable if playback falls back to the website's own audio output.
- Drag the handle to reorder effects. Double-click a name to open the editor. Right-click for **Parameters**, **Duplicate** or **Unload from memory**.
- Save a chain in **Atmospheres → Presets**. LiveChanger keeps the catalog and plug-in state in `Data/VST3` beside the executable. Keep the plug-ins installed in their original locations.
- If the separate plug-in host stops responding, playback continues without the chain. Unload the suspect plug-in and choose **Retry**.

<details>
<summary>Fine-tune effects and save presets</summary>

- **Reverb** and **Bass** each have a single slider in **Simple** mode. Choose **Advanced** to adjust reverb intensity, decay and brightness, or bass gain, center frequency, bandwidth and saturation.
- **Equalizer** adjusts ten bands from 32 Hz to 16 kHz. Drag points on the graph or use the sliders. **Level** adjusts the overall gain from −12 to +12 dB. Right-click a slider to reset it to 0 dB.
- In **Atmospheres**, select **A** or **B**, choose a scene, then adjust the mix and depth. Double-click the **Map** to return the star to the center.
- Open **Atmospheres → Presets** to save your combination of effects. Loading a preset keeps your current playback speed.

</details>

## Download for Windows

[![Latest release](https://img.shields.io/github/v/release/lonegore/LiveChanger?label=release&labelColor=21262d&color=343b45)](https://github.com/lonegore/LiveChanger/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/lonegore/LiveChanger/total?labelColor=21262d&color=343b45)](https://github.com/lonegore/LiveChanger/releases)
[![MIT license](https://img.shields.io/badge/license-MIT-343b45?labelColor=21262d)](LICENSE)

LiveChanger is free and open source. Both editions have the same features.

Choose one ZIP from the [latest release](https://github.com/lonegore/LiveChanger/releases/latest). Extract the `LiveChanger` folder to your desktop or another writable location, then run `LiveChanger.exe` inside that folder.

| Windows 10 / 11 x64 | What you need |
| --- | --- |
| **Portable** | Includes .NET. Choose this if you're unsure. |
| **Lite** | Requires the [.NET 10 Desktop Runtime for Windows x64](https://dotnet.microsoft.com/en-us/download/dotnet/10.0). |

Both use the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/), usually installed on Windows 10 and 11. The first launch is in Russian. Choose **Настройки → Основные → Язык → English** to switch languages.

Under **Settings → Updates → WebView2**, click **Restart and update**. LiveChanger verifies the Microsoft signature, runs the installer and restarts automatically after a successful installation. Other apps also use this runtime. If Windows has already installed a new version, click **Restart**.

## Quick start

### Built-in player

1. Open **Services**, choose a music service, sign in if needed and play a track.
2. Press **Start**, then move the speed slider or try **×0.9**.
3. Open **Effects** to adjust the sound. Where available, **Direct with effects** changes playback speed without accumulating delay. To change the output device, stop processing and open **Settings → Audio**.

For **Spotify**, **Start** applies speed and effects together. The web player changes speed, then LiveChanger captures its audio through Windows and applies effects. If the player rejects the speed change, LiveChanger adjusts the captured audio instead. Slowing down can then build up delay. If Windows returns silence at startup, playback continues without processing. Before **Start** and after **Stop**, Spotify plays at 1× through the browser's usual output.

To stream in Discord, start processing and share the **LiveChanger** window with sound. Look for **Output via LiveChanger** in **Settings → Diagnostics**. If direct output is unavailable, playback automatically falls back to the website and Discord may miss the audio.

Enable global shortcuts in **Settings → Hotkeys** to control playback, speed and processing while LiveChanger is minimized. They are off by default. Click a shortcut to change it or right-click to restore its default.

### Your usual music app

1. Start playing music in your usual player. Leave it unmuted in the Windows mixer.
2. In **Settings → Audio**, select **Single app** and choose the player. If it's missing, click **Refresh list** or choose **Other app…** and select an audio process.
3. Set **Output device** to your headphones or speakers. Return to **Player**, press **Start** and choose a speed with the slider or the **×0.9**, **×1** and **×1.1** buttons. To change the source or output device later, press **Stop** first.

Use **−** and **+** beside the speed value to adjust it in **0.01×** steps. Right-click any of the three presets below the slider to set its value from **0.75 to 1.25**. Click **Save**, then click the button to use that speed. LiveChanger remembers both your presets and the last speed you selected.

## Setup and technical details

<details>
<summary>Single app capture and Windows mixer volume</summary>

If you select a player before playback starts, play music on this computer. LiveChanger will detect its audio automatically. If several processes match, choose one in **Settings → Audio → Audio process**.

Single app mode captures the selected process tree, so a browser may include several tabs. It uses WASAPI process loopback. LiveChanger tries this on Windows 10 build 19041 and later. It has worked on Windows 10 22H2 build 19045; availability depends on your Windows build and updates. If Windows rejects the capture, use the virtual cable setup below.

**Yandex Music, SoundCloud and VK Music** use the device selected in **Settings → Audio → Output device** even before you press **Start**. **Start** enables speed control and effects. **Stop** returns playback to 1× on the same device. When **Diagnostics** shows **Output via LiveChanger**, adjust the volume in the player or use the LiveChanger slider in the Windows mixer. If direct output is unavailable, the website uses its usual output.

**Why does an external app’s Windows mixer level drop?** Loopback copies audio without redirecting it. LiveChanger lowers the source sessions by 80 dB and compensates in the captured signal. A newly opened stream can briefly be audible before its volume is lowered. Use the player's own volume control during playback. Stop restores the original levels; a second LiveChanger process handles recovery if the window closes unexpectedly.

</details>

<details>
<summary>Listen to the entire computer with a virtual audio cable</summary>

This mode needs a virtual audio cable. It captures **everything routed to that cable**.

1. Set the cable's **playback** endpoint as the default output in Windows. Check any apps with their own output overrides.
2. Open `mmsys.cpl` → **Recording** → cable properties → **Listen**. Turn off **Listen to this device** and any separate monitoring of the cable to avoid hearing the original twice.
3. In **Settings → Audio**, select **Entire computer**. Set **Virtual cable output** to the same playback endpoint and **Output device** to a different device, such as your headphones. Press **Start**.
4. After stopping, switch the Windows default output back if you want to hear those apps directly.

To isolate one app on a system without process capture, route only that app to the cable in the Windows volume mixer.

</details>

<details>
<summary>Speed, pitch and delay during capture</summary>

Pitch follows speed, like a record player: at **0.85×**, a 440 Hz note becomes 374 Hz.

The original player keeps sending one second of audio every second. At 0.85× you hear 0.85 seconds of it, so **nine seconds of delay build up per minute**. **Buffer** shows the estimated delay in seconds and the percentage of the 120-second queue in use.

- **×1** restores normal speed and keeps the queued audio.
- **Reset** skips the queued audio and jumps to what’s playing now without changing your speed setting.
- **Above 1×**, LiveChanger uses queued audio. As it runs out, playback eases back to 1×. It can't play audio that hasn't arrived yet.
- **Near 118 seconds**, the default is to fade out and reset the queue. To hear every sample in order, change **Settings → Player and queue → When the buffer is full** to **Keep the queue and switch to x1.00**.
- **On pause** applies when you pause a single app from LiveChanger. **Keep the queue** is the default. **Reset and seek back** asks the player to return to the position you heard before clearing the queue. If the track has changed or the player rejects the seek, the queue is kept. **Reset the queue** skips the queued audio.
- **Skip and seek** applies to commands issued in LiveChanger. By default they jump to live audio. Choose **Keep playing the queue** to finish the backlog. Automatic track changes and skips in another app do not trigger a reset.

Right-click the artwork to pick a player. Once selected, left-click the artwork to switch layouts. LiveChanger remembers the window size and whether it was maximized.

Track information and playback controls depend on what the player shares with Windows. The displayed track position is an estimate based on the queued audio. If the player briefly disappears from Windows between tracks, LiveChanger keeps the track information for queued audio. In-app volume control requires the player to expose a compatible Windows accessibility slider.

</details>

<details>
<summary>Marble and Liquid Glass</summary>

In **Settings → Appearance → Panel pattern**, choose **Smoky onyx** (default), **Flowing veins**, **Banded agate** or **Bismuth crystals**. In Liquid Glass, enable **Pattern under glass**. Changes apply immediately and are saved across restarts.

The **Bismuth crystals** pattern requires WebGL. Density changes how many crystals and fragments appear while keeping their size. Adjust **Panel background blur** from 0 to 5 px. Set it to 0 to turn off blur. Choose **Bismuth**, **Copper** or **Pearl**, or select **Custom colors** to set three colors of your own. Switching palettes preserves your custom colors.

Choose **Settings → Appearance → Interface style** to switch from **Marble** (the default) to **Liquid Glass**. The style is independent of the color theme. Press and hold a tab, drag the lens and release it over the tab you want. The same gesture works in **Effects** and on the **Material** row.

Try **Air**, **Water**, **Glass** or **Diamond** and adjust transparency, refraction, blur, highlights and chromatic aberration. **Lenses only** keeps the marble pattern undistorted outside the moving lens. **All surfaces** also refracts the background through the glass panels. Changes take effect immediately.

In **Settings → Liquid Glass**, enable **Liquid lyrics** to turn the current line and nearby lines into glass. **Lyric highlights** adjusts the highlights independently of panels and lenses. At 0%, edge highlights disappear and refraction stays visible. You can turn off **Highlights on hover** separately.

With **Break letters into droplets** enabled, droplets drift around the line just above the current one. As it moves higher, the letters break apart completely and the droplets fade away. Scroll to read the lines again.

Move the pointer across letters to scatter droplets. **Delay before letters reform** sets how long they wait before returning (0–5 seconds, default 1 second). **Letter reassembly speed** controls how quickly they return and merge into letters (40–160%, default 80%).

For either style, **Settings → Appearance → Animation frame limit** lets you use the display refresh rate (default), 30 FPS, 60 FPS or a custom limit of 15–1000 FPS. On a high-refresh display, try 60 FPS to reduce load. The limit applies to LiveChanger animations, not audio or embedded websites.

</details>

<details>
<summary>HD artwork and online lookup</summary>

Some players send Windows a 150×150 thumbnail. LiveChanger displays it immediately. If the artwork is missing or smaller than 1000×1000, LiveChanger first requests a 1000×1000 version using the cover link from the built-in Yandex Music player.

If that version is unavailable or you’re playing music in another app, LiveChanger searches by artist and title, checks the duration when available and prefers the same album. If no match is available, the Windows artwork stays in place. **Settings → Diagnostics → Track artwork** shows the source and image size.

Automatic search sends the artist and track title to Yandex Music and, if needed, Deezer. Audio is never uploaded. To disable online lookup, select **Settings → Appearance → HD artwork → Windows only**.

</details>

<details>
<summary>Updates and portable data</summary>

Opening **Settings** checks GitHub for a newer stable release. Click the version notice at the top or scroll to **Updates**. Click **Check** to check again or **Download manually** to open the release page in your browser.

Click **Restart and update**. LiveChanger downloads the same edition, verifies the ZIP against GitHub's SHA-256 digest, replaces `LiveChanger.exe` and restarts. You can leave audio processing on for either update. LiveChanger saves your settings and resumes processing when the source becomes available. To upgrade manually from an earlier version, close LiveChanger and copy `LiveChanger.settings.json` to the new folder before running it.

Both editions keep `LiveChanger.settings.json` beside the EXE. The WebView2 profile is in `Data/WebView2`. The temporary mixer recovery journal is `Data/volume.json`. The old WebView2 cache in `%LOCALAPPDATA%\LiveChanger` is no longer needed. Windows and .NET can still use system temporary files.

**Settings → Storage** shows each profile's total size and its cache of pages, scripts and site resources (CacheStorage). On exit, LiveChanger removes caches unchanged for 30 days and limits the remaining cache to 100 MB per service. Both Spotify profiles share one limit. Cache size can temporarily exceed the limit while the app is running. WebView2 components and site data use additional space.

**Clear cache** frees space immediately and clears files still in use on exit. Clearing the entire cache on every exit is off by default. Sign-ins, your library, settings and lyrics are preserved. Sites may load more slowly after clearing.

</details>

<details>
<summary>Build and test</summary>

On Windows x64 with the [.NET 10 SDK](https://dotnet.microsoft.com/en-us/download/dotnet/10.0) and WebView2:

```powershell
dotnet build LiveChanger.csproj -c Release
dotnet run --project Checks -c Release
dotnet run --project LiveChanger.csproj -c Release --no-build
```

The VST3 host is bundled. To rebuild it and test the Steinberg example, install Git, Visual Studio with Desktop development with C++, CMake and Ninja. The script downloads the pinned [VST 3 SDK](https://github.com/steinbergmedia/vst3sdk) and builds the test plug-in locally.

```powershell
.\scripts\vst-host.ps1 -Test
dotnet run --project Checks -c Release -- vst .\artifacts\vst-build\VST3\Release\again-sample-accurate.vst3
```

With no arguments, `Checks` tests pitch, effects, delay, queue limits, resets, acceleration, track history and artwork matching offline without opening an audio device. Run `.\scripts\package.ps1` in PowerShell to build both ZIPs and `SHA256SUMS.txt` in `artifacts/`.

With [Node.js](https://nodejs.org/) installed, run `node Checks/recording-level.mjs`, `node Checks/lyrics.mjs`, `node Checks/spotify.mjs` and `node Checks/soundcloud.mjs` to check recording levels, synced lyrics and web player controls.

</details>

## Roadmap

Local file playback, a music library and more streaming services are on the [roadmap](ROADMAP.md). [Report a bug or suggest a feature](https://github.com/lonegore/LiveChanger/issues).

[MIT license](LICENSE) · [Third-party licenses](licenses/README.txt)

**Created by Ayore**
