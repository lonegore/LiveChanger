# LiveChanger · Roadmap

[Русский](ROADMAP.ru.md) · [Back to README](README.md) · [Releases](https://github.com/lonegore/LiveChanger/releases)

The goal is to let listeners choose between adjusting audio from another app in **Live** mode and playing tracks directly in LiveChanger in **Player** mode.

**Up next: 1.0.4.** The milestones follow the planned development order. Version numbers are tentative. A check mark means the feature has shipped in a stable release.

## 1.0.4 · Interface stability

- [ ] Fix the 1–2 pixel jumps in track title lettering and menu controls when the window width changes slightly. Check both layouts, especially compact mode.
- [ ] Fix other minor interface issues.

## 1.1.0 · Sound and effects

- [ ] Let listeners adjust speed and pitch independently. Keep them linked by default.
- [ ] Add adjustable reverb, an equalizer and Bass Boost.
- [ ] Include Slowed, Speed Up, Slowed + Reverb and Nightcore presets.
- [ ] Let listeners save their own combinations of effects.

## 1.2.0 · Built-in audio player

- [ ] Play MP3, FLAC, WAV and OGG files directly without audio capture. Support dragging files into the window.
- [ ] Support precise seeking and sustained playback from 0.75× to 1.25× without accumulating delay or resetting the queue when playing files.
- [ ] Add crossfades, global keyboard shortcuts and a sleep timer.

## 1.3.0 · Music library

- [ ] Add a **Library** tab between **Player** and **Settings** with local music, albums, artists and search.
- [ ] Add playlists, favorites, recently played tracks, listening history and statistics.
- [ ] Remember the speed for each track and automatically apply presets to playlists.

## 1.4.0 · Music services

- [ ] Add account connections to Settings.
- [ ] Start with a separate experimental build for Yandex Music. Test sign-in, search, liked tracks, playlists, albums and My Wave.
- [ ] Explore Spotify and SoundCloud integrations. For each service, check library access, in-app playback and support for speed and pitch changes separately.
- [ ] Connect to personal music servers running Navidrome and Jellyfin.

Each service’s API, terms and subscription requirements determine which features are available. Signing in alone does not give the player access to process audio.

## 2.0.0 · Two modes in one player

- [ ] Bring together **Live** (capture from one app or the entire computer) and **Player** (direct playback of files and supported streams) with shared speed and effects controls where available.
- [ ] Keep both compact and expanded layouts, marble panels, artwork-based colors and optional background animation.
- [ ] Add synced lyrics, animated artwork and an audio visualizer.
- [ ] Add Discord Rich Presence to show the current track on the listener’s profile.

## After the main milestones · Under consideration

An **always-on-top mini player** is the last idea on the list. We’ll review a mockup before deciding whether to build it.
