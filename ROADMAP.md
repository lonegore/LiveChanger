# LiveChanger · Roadmap

[Русский](ROADMAP.ru.md) · [Back to README](README.md) · [Releases](https://github.com/lonegore/LiveChanger/releases)

LiveChanger already processes audio from other apps and plays Yandex Music directly. Next up are more music services, followed by local files and a music library.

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

## Planned

The order of milestones and future version numbers are tentative. A check mark means the feature has shipped in a stable release.

### Next up · Music services

- [ ] Improve collection sync between Yandex Music and LiveChanger’s catalog.
- [ ] Add account management to **Settings**.
- [ ] Integrate **VK Music**.
- [ ] Integrate **Spotify**.
- [ ] Integrate **SoundCloud**.
- [ ] Integrate **Apple Music**.

For each service, we’ll check sign-in, library access, in-app playback, speed controls and effects. Available features depend on the web player, service terms and subscription.

### Local files

- [ ] Play MP3, FLAC, WAV and OGG files directly and open them by dragging them into the window.
- [ ] Support precise seeking and playback at the selected speed from 0.75× to 1.25× without accumulating delay.

### Music library

- [ ] Organize local music in a **Library** tab with search by track, album and artist.
- [ ] Add playlists, favorites, listening history and statistics.
- [ ] Remember the speed for each track and automatically apply presets to playlists.

### Playback controls

- [ ] Add global keyboard shortcuts.
- [ ] Add a sleep timer.
- [ ] Add crossfades between tracks.

### Personal music servers

- [ ] Connect to Navidrome and Jellyfin libraries.

### 2.0.0 · One player for all sources

- [ ] Unify audio capture (**Live**) and direct playback of files and music services (**Player**) with shared speed and effects controls.
- [ ] Add animated artwork.
- [ ] Add an audio visualizer to the main player.
- [ ] Show the current track on your Discord profile with Rich Presence.
