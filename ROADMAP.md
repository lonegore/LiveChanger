# LiveChanger · Roadmap

[Русский](ROADMAP.ru.md) · [Back to README](README.md) · [Releases](https://github.com/lonegore/LiveChanger/releases)

LiveChanger processes audio from other apps and plays music from Yandex Music, Spotify, SoundCloud and VK Music. Next up are more music services, followed by local files and a music library.

## Released

### 1.0.x · Audio capture and playback

- [x] Capture audio from one app without a virtual cable or from the entire computer through a virtual cable.
- [x] Adjust speed from 0.75× to 1.25× in 0.01× steps and customize three speed presets.
- [x] Manage a 120-second audio buffer with manual and automatic resets and three pause modes.
- [x] Switch between compact and expanded layouts with HD artwork and colors that match the cover.
- [x] Use marble panels and turn background motion on or off.
- [x] Update Portable and Lite from within the app without losing settings.

### 1.1.x · Sound and effects

- [x] Adjust stereo reverb with Simple and Advanced controls.
- [x] Shape the sound with a 10-band equalizer and adjustable bass boost.
- [x] Choose from eight atmospheres and blend two scenes on the interactive sound map.
- [x] Save custom effect presets and bypass all effects without clearing the audio buffer.

### 1.2.x · Yandex Music

- [x] Use the official web player in **Services** or try LiveChanger’s own **Catalog · Beta**.
- [x] Search for music, play My Vibe, browse your collection and artist pages, and like tracks and albums.
- [x] Change speed and apply effects during direct playback without accumulating delay.
- [x] Switch between versions of a track with F_ckCensor.
- [x] Adjust speed below the website, match the colors of My Vibe and sync the website language with the app.
- [x] Play or remove upcoming tracks, shuffle and repeat. Unlike a track without removing it from the queue.
- [x] Follow synced lyrics in both player layouts, scroll with the mouse wheel and click a line to jump to it.

### 1.3.x · VK Music and service selection

- [x] Play **VK Music** in the web player with a separate VK ID profile.
- [x] Choose a startup service and resume processing when switching services.
- [x] Use the selected audio output for both built-in players before processing starts.

### 1.4.x · SoundCloud and global hotkeys

- [x] Play **SoundCloud** with a separate profile and connection settings.
- [x] Manage the queue and follow synced lyrics in SoundCloud and VK Music.
- [x] Resume a restored track from the Player tab.
- [x] Customize global hotkeys for playback, speed and processing.

### 1.5.x · Liquid Glass

- [x] Switch between Marble and Liquid Glass independently of the color theme.
- [x] Drag a lens to switch tabs and effect modes.
- [x] Preview four materials and adjust how glass refracts the background.
- [x] Set an animation frame limit for both styles.
- [x] Turn synchronized lyrics into glass with optional droplets and hover highlights.

### 1.6.x · Lyrics and settings

- [x] Word-by-word highlighting and lyrics for external players via Windows media sessions.
- [x] LRCLIB search, alternate lyrics, `.lrc` import and per-track timing adjustments.
- [x] Adjustable letter highlights, delay and speed for letters reforming from droplets.
- [x] Section navigation in Settings.

### 1.7.x · Spotify and updates

- [x] Play Spotify in **Services** and control speed, effects, the queue, Liked Songs and song radio from LiveChanger.
- [x] Follow Spotify lyrics or choose a version from LRCLIB with word timings.
- [x] Update LiveChanger and Microsoft WebView2 from Settings while processing is active.

### 1.8.x · Discord Rich Presence

- [x] Show the current track from a built-in service on your Discord profile with artwork, progress and a track link when available.
- [x] Choose whether to show the service name, icon and playback speed.

## Planned

### Next up · Music services

- [ ] Improve collection sync between Yandex Music and LiveChanger’s catalog.
- [ ] Add account management to **Settings**.
- [ ] Integrate **Apple Music**.

### Local files

- [ ] Play MP3, FLAC, WAV and OGG files directly and open them by dragging them into the window.
- [ ] Support precise seeking and playback at the selected speed from 0.75× to 1.25× without accumulating delay.

### Music library

- [ ] Organize local music in a **Library** tab with search by track, album and artist.
- [ ] Add playlists, favorites, listening history and statistics.
- [ ] Remember the speed for each track and automatically apply presets to playlists.

### Playback controls

- [ ] Add a sleep timer.
- [ ] Add crossfades between tracks.

### Personal music servers

- [ ] Connect to Navidrome and Jellyfin libraries.

### 2.0.0 · One player for all sources

- [ ] Unify audio capture (**Live**) and direct playback of files and music services (**Player**) with shared speed and effects controls.
- [ ] Add animated artwork.
- [ ] Add an audio visualizer to the main player.
