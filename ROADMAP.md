# LiveChanger · Roadmap

[Русский](ROADMAP.ru.md) · [Back to README](README.md) · [Releases](https://github.com/lonegore/LiveChanger/releases)

The goal is to let listeners choose between adjusting audio from another app in **Live** mode and playing tracks directly in LiveChanger in **Player** mode.

The milestones follow the planned development order. Version numbers are tentative. A check mark means the feature has shipped in a stable release.

## 1.1.x · Sound and effects

- [x] Add adjustable stereo reverb with Simple and Advanced controls (1.1.0).
- [x] Add a 10-band equalizer and adjustable bass boost (1.1.1).
- [x] Add eight scenes, scene blending and an interactive sound map (1.1.1).
- [x] Let listeners save their own combinations of effects (1.1.1).

## 1.2.0 · Yandex Music

- [x] Add a **Services** tab with search, My Vibe, your collection, albums and artist pages.
- [x] Add a queue, shuffle, repeat and likes for tracks and albums.
- [x] Change speed and apply effects during direct playback without accumulating delay.
- [x] Integrate F_ckCensor and let listeners switch versions of individual songs.

## 1.2.1 · Synced lyrics

- [x] Show synced Yandex Music lyrics beside the player in both artwork layouts.
- [x] Add speed controls and optional My Vibe colors to the embedded website.

## Next · Local files

- [ ] Play MP3, FLAC, WAV and OGG files directly without audio capture. Support dragging files into the window.
- [ ] Support precise seeking and sustained playback from 0.75× to 1.25× without accumulating delay or resetting the queue when playing files.
- [ ] Add crossfades, global keyboard shortcuts and a sleep timer.

## Music library

- [ ] Add a **Library** tab between **Player** and **Settings** with local music, albums, artists and search.
- [ ] Add playlists, favorites, recently played tracks, listening history and statistics.
- [ ] Remember the speed for each track and automatically apply presets to playlists.

## Music services

- [ ] Add account connections to Settings.
- [ ] Improve the experimental Yandex Music integration, particularly library sync and playback when the web player changes.
- [ ] Explore Spotify and SoundCloud integrations. For each service, check library access, in-app playback and support for speed and pitch changes separately.
- [ ] Connect to personal music servers running Navidrome and Jellyfin.

Each service’s API, terms and subscription requirements determine which features are available. Signing in alone does not give the player access to process audio.

## 2.0.0 · Two modes in one player

- [ ] Bring together **Live** (capture from one app or the entire computer) and **Player** (direct playback of files and supported streams) with shared speed and effects controls where available.
- [ ] Keep both compact and expanded layouts, marble panels, artwork-based colors and optional background animation.
- [ ] Add synced lyrics, animated artwork and an audio visualizer.
- [ ] Add Discord Rich Presence to show the current track on the listener’s profile.
