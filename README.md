# Birthday surprise

Make a birthday surprise with a name, photos, a letter and music, then send it as a link they tap to open, or as a video.

- App: https://00neko00.github.io/birthday-surprise/
- Gifts are locked (AES-GCM) in the maker's browser before they are saved to the `gifts` branch. The key is only in the link, so nobody can read a gift without its link. Nothing personal is kept unlocked here.

## Third-party parts

- `lib/mediabunny.js`: [Mediabunny](https://github.com/Vanilagy/mediabunny) 1.66.7, MPL-2.0 (`licenses/mediabunny-MPL-2.0.txt`).
- `lib/aac-encoder.js`: [@mediabunny/aac-encoder](https://github.com/Vanilagy/mediabunny/tree/main/packages/aac-encoder) 1.66.7, MPL-2.0. It contains an unmodified build of [FFmpeg](https://github.com/FFmpeg/FFmpeg/commit/60a2818f76dcd1fee3155b1791304af104a0fc1b)'s AAC encoder, LGPL-2.1 or later (`licenses/ffmpeg`). That package's README has the build steps.
- Fonts are loaded from Google Fonts and are not stored here.
- The 3D pictures, sample pictures and tunes were made for this project.
