# BEATME

A two-deck DJ app that runs in your browser. Mix songs yourself, or add a few and let Auto-DJ do it.

![React](https://img.shields.io/badge/React-61DAFB?style=for-the-badge&logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-646CFF?style=for-the-badge&logo=vite&logoColor=white)

**[Open BEATME](https://edewemund.github.io/beatme/)** (best in Chrome or Edge on a computer)

![Two songs loaded on BEATME's decks](docs/beatme.jpg)

Your songs play on your own computer and are never uploaded. There is no account and no server.

## What it does

- Two decks with waveforms, tempo control, volume and a crossfader
- Finds each song's BPM and lines up the beats when you press SYNC, including songs recorded without a metronome
- Brings quiet and loud songs to a similar volume
- Three-band EQ and a filter on each deck
- Beat loops from 1/8 of a beat to 16 beats, and four hot cues
- Auto-DJ: picks the queued song with the closest tempo, matches the beat and crossfades
- Keyboard shortcuts for most controls (press `?` in the app to see them)

It opens MP3, WAV, OGG, M4A, AAC and FLAC files up to 10 minutes long, as long as your browser can play them.

## Run it yourself

You need [Node.js](https://nodejs.org) 22.18 or newer.

```bash
git clone https://github.com/edewemund/beatme.git
cd beatme
npm install
npm run dev
```

Then open http://localhost:5173. `npm test` runs the tests and `npm run build` makes the website in `dist/`.

## How it works

The sound runs on the browser's Web Audio API. Each deck goes through its own volume, EQ and filter, then into the crossfader and a limiter that stops loud parts from crackling.

To find the BPM, a background worker splits the song into 24 frequency bands, looks for sudden jumps in each one and checks which spacing repeats best. Then it walks through the song and marks every beat, so SYNC can follow a band that speeds up or slows down. Auto-DJ uses that result to choose the next song and the point where it comes in. This is ordinary signal processing, with no AI model involved.

| Folder | What's inside |
| --- | --- |
| `src/engine` | Playback, mixing, loops and BPM detection |
| `src/components` | The decks, waveform and Auto-DJ panel |
| `tests` | Tests for playback, BPM and the crossfader |

## Good to know

- BPM is an estimate. It works best on songs with drums, and very fast songs can read at half speed. If the deck says it is only a guess, type the right BPM to use SYNC.
- Changing the tempo also changes the pitch. Auto-DJ changes a song's speed by 8% at most and eases it back to normal after the mix.
- SYNC lines up beats, not bars. If the drums feel turned around, move one deck by a beat.
- Hot cues and the queue are cleared when you reload the page.
