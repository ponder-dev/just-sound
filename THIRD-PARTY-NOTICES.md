# Third party notices

Just Sound is built on other people's work. This file records what it carries,
under what terms, and where to get the original source. The full licence texts
are in the `licenses/` folder and are also readable inside the app under
**Licences and credits** in the footer.

Just Sound itself is **GPL-3.0-or-later**. See `LICENSE`.

Two things are worth saying up front. Just Sound has **no npm runtime
dependencies at all**: everything under `node_modules` is build tooling that
stays behind. And the app makes **no network calls of any kind**, so nothing
listed here is a service, an API or a hosted model. Every component below runs
on the machine it was installed on.

---

## FFmpeg and ffprobe

FFmpeg does all of the work. The voice chain, the channel repair, the loudness
pass and the ducked music bed are one filter graph handed to one `ffmpeg` run.
`ffprobe`, from the same project, reads the duration, the resolution and
whether there is an audio track at all, and a second `ffmpeg` run measures each
stereo channel to find a recording that landed on one side only.

- Project: <https://ffmpeg.org>, source at <https://github.com/FFmpeg/FFmpeg>
- FFmpeg's own core is **LGPL v2.1 or later**, with some files under MIT, X11
  or BSD terms. Full text: `licenses/ffmpeg-license.txt`, with the LGPL itself
  in `licenses/lgpl-2.1.txt`.
- Every build bundled here is configured with `--enable-gpl`, which pulls in
  the GPL-licensed parts, including x264, and moves the whole binary to the
  GPL. Builds that also carry `--enable-version3` are **GPL v3 or later**;
  builds without it are **GPL v2 or later**. Both texts ship:
  `licenses/gpl-3.0.txt` and `licenses/gpl-2.0.txt`.

**The bundled binaries are not built here and are not modified.** They are
published builds, taken exactly as the publisher shipped them. The publishers
differ per platform, and so do their configure lines, so the effective licence
is stated per build rather than once for all of them:

| Platform and arch | Publisher | Licence, from the configure line |
| --- | --- | --- |
| macOS x86_64 | [evermeet.cx/ffmpeg](https://evermeet.cx/ffmpeg/) | `--enable-gpl --enable-version3`, so **GPL v3 or later** |
| macOS arm64 | [osxexperts.net](https://www.osxexperts.net) | `--enable-gpl`, no `--enable-version3`, so **GPL v2 or later** |
| Windows x86_64 | [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds) (the `win64-gpl` build) | `--enable-gpl --enable-version3`, so **GPL v3 or later** |
| Linux x86_64 | [johnvansickle.com/ffmpeg](https://johnvansickle.com/ffmpeg/) (static) | `--enable-gpl --enable-version3`, so **GPL v3 or later** |

Publishers change their configure lines, so the copy on your machine is the
authoritative answer for your copy:

```sh
# macOS, from inside the installed app
"/Applications/Just Sound.app/Contents/Resources/ffmpeg/ffmpeg-darwin-arm64" -version

# from a checkout
./vendor/ffmpeg/ffmpeg-darwin-arm64 -version
```

`scripts/kit/fetch-ffmpeg.mjs` is what downloads them, and it is the complete
record of where they came from. It fetches every build, on every platform, from
unchanged copies of the publishers' files kept in this project's own releases
(github.com/ponder-dev/ffmpeg-builds), refuses any file whose SHA-256 is not
the one written in the script, and prints the licence it read out of each
binary as it installs it.

**On the command line, ffmpeg may not be bundled at all.** The CLI takes a
bundled binary if one is sitting beside it and otherwise uses whatever `ffmpeg`
and `ffprobe` are on your PATH. When it uses your system's build, the terms
that apply are that build's, not anything shipped here. The desktop app always
carries its own copy, because someone downloading a finished app should not
then be told to go and install a video encoder.

### The nonfree check

`scripts/kit/fetch-ffmpeg.mjs` refuses any build configured `--enable-nonfree`, or
any build carrying the string `nonfree and unredistributable` that such a build
prints about itself. A nonfree build combines FFmpeg with code whose terms
cannot be combined with the GPL, and the result may not be redistributed by
anybody, whatever licence the application around it uses.

This check exists because it caught a real one. The private app Just Sound was
carved out of shipped an Apple Silicon ffmpeg built `--enable-nonfree` for its
entire life. The binary announced itself as "nonfree and unredistributable" to
anyone who ran `-version`, and nobody ever did. The check now runs on every
fetch and on every binary already present, so a build that cannot be shipped
cannot quietly become the one that ships.

The same run also insists on `--enable-gpl` and on `--enable-libx264`. **Just
Sound never encodes a picture**: it copies the video stream through untouched,
so x264 is not something this app uses. The check is there because the table
above says x264 is inside these builds and is the reason they are GPL rather
than LGPL, and a notice describing a component that is not in the binary is a
notice that is wrong.

## x264

The H.264 encoder, compiled into the FFmpeg builds above, unmodified. Just
Sound never calls it: the picture is passed through with `-c:v copy` and only
the audio is re-encoded. It is listed because it is genuinely inside the
binaries that ship, and because it is the reason those binaries are GPL.

- Project: <https://www.videolan.org/developers/x264.html>
- **Licence: GNU GPL v2 or later.** Full text: `licenses/gpl-2.0.txt`

## x265

The H.265 encoder, compiled into the same builds and likewise never called.

- Project: <https://www.videolan.org/developers/x265.html>
- **Licence: GNU GPL v2 or later.** Full text: `licenses/gpl-2.0.txt`

## The AAC and ALAC encoders inside FFmpeg

The two encoders Just Sound does use. The finished sound is written with
FFmpeg's own native `aac` encoder, or with its native `alac` encoder when the
command line is given `--lossless`. Both are part of FFmpeg and are covered by
the FFmpeg terms above rather than by anything separate. No external AAC
library is used and none is required, which is deliberate: `libfdk_aac` is the
better encoder and its licence cannot be combined with the GPL, so a build
carrying it would be one of the nonfree builds the check above refuses.

## Everything else inside FFmpeg

These builds also carry libaom, libvpx, libopus, libvorbis, libmp3lame,
libwebp, libtheora, libzimg and several dozen more, each under its own terms,
mostly BSD, LGPL or MIT. They are not listed individually here because the list
belongs to the build rather than to this app, and it changes when the build
does. Which of them ends up in your copy is not something this project decides,
and `ffmpeg -version` prints the exact configuration of the binary you have.

## Electron, Chromium and Node.js

The application shell: Chromium draws the window, Node handles the files.

- Project: <https://www.electronjs.org>, source at
  <https://github.com/electron/electron>
- **Licence: MIT.** Full text: `licenses/electron-mit.txt`
- Electron is a devDependency here, because no source file in this repo needs
  it at runtime, but electron-builder packs the Electron runtime into the
  desktop app, so it is genuinely bundled and belongs in this list.
- Electron carries Chromium and Node.js, which are themselves hundreds of
  components under their own terms. Their combined licence text ships inside
  the packaged app as `LICENSES.chromium.html`, put there by Electron rather
  than by us, and it is far too large to reproduce here.
- The command line does not use Electron at all.

---

## RNNoise model, for taking out room noise

Just Sound's **room noise** control runs FFmpeg's own `arnndn` filter, which
reads a small neural network (RNNoise) from a model file. The model ships with
Just Sound as `models/rnnoise-orig.rnnn` (302,903 bytes, sha256
`6b8943dc4a9b6b24425873992a44f29c0577503276456af46a8854774faeb294`), so the
control works with nothing else installed.

- Project: <https://gitlab.xiph.org/xiph/rnnoise>, mirrored at
  <https://github.com/xiph/rnnoise>. The weights are the ones in
  `src/rnn_data.c` at tag `v0.1.1` (commit `6cbfd53eb348a8d394e0757b4025c6ded34eb2b6`).
- Licence: **BSD 3-Clause**, from that tag's `COPYING`, held by Mozilla,
  Jean-Marc Valin, the Xiph.Org Foundation and Mark Borgerding. Full text:
  `licenses/rnnoise-bsd-3-clause.txt`. Its key terms are that source and binary
  redistribution are permitted if the copyright notice, the conditions and the
  disclaimer are kept, and that the names of the Xiph.Org Foundation and its
  contributors may not be used to endorse a product made from it. BSD 3-Clause
  is compatible with the GPL.
- **Modified only in format.** ffmpeg reads a text file, and Xiph publishes the
  weights as C arrays. `scripts/convert-rnnoise-model.mjs` writes the same
  numbers, layer by layer, into the text format. Nothing is retrained or
  changed, and running the script on that tag's `rnn_data.c` gives the file
  byte for byte.

Models trained by others (for example the community collection that
`arnndn`'s manual points to) were looked at and not used: they carry no
licence file, only a statement that the work is not subject to copyright, and
were trained on recordings with mixed terms.

## DeepFilterNet, the room noise engine

`deep-filter`, from the DeepFilterNet project, takes the room noise out. It
ships with Just Sound on every platform, beside ffmpeg, and is used whenever
room noise is asked for. If it will not start, the built-in filter above does
the job instead and the result says so. Its model is built into the program.

The copies are DeepFilterNet's own published v0.5.6 release binaries, used
as-is, not modified:

| File in the app | Published as | SHA-256 |
| --- | --- | --- |
| `deep-filter-darwin-arm64` | `deep-filter-0.5.6-aarch64-apple-darwin` | `4601e7f4e4c03e59a4c5b5000216ef3add3e808799cfccd95e14e83ea4611081` |
| `deep-filter-darwin-x64` | `deep-filter-0.5.6-x86_64-apple-darwin` | `d3be84003acb7c23e738ad7f70a158ec779a8d233a82e7fa3e717d112eb5b50f` |
| `deep-filter-linux-x64` | `deep-filter-0.5.6-x86_64-unknown-linux-musl` | `70775e251eee44c0f2451a1e833326cf8bcbbe304d3e7cd12851e6fce72ef7da` |
| `deep-filter-win32-x64.exe` | `deep-filter-0.5.6-x86_64-pc-windows-msvc.exe` | `75e11fa16445f560cb6b021521ddb89e89270d13b83089705d98776f58fd7915` |

The project publishes no checksums, so these are the SHA-256 of each file as
published. `scripts/fetch-deepfilter.mjs` refuses any file that does not match.

Its licence covers the code and the model weights. From the project's README:

> DeepFilterNet is free and open source! All code and model weights in this
> repository are dual-licensed under either:
>
> * MIT License
> * Apache License, Version 2.0
>
> at your option. This means you can select the license you prefer!

- Project: <https://github.com/Rikorose/DeepFilterNet>
- Release: <https://github.com/Rikorose/DeepFilterNet/releases/tag/v0.5.6>
- Licence: **MIT or Apache-2.0**, at your option. Both texts are in
  `licenses/` (`deepfilternet-mit.txt`, `deepfilternet-apache-2.0.txt`).
  Both are compatible with GPL v3.

---

## What is not here

No analytics, no crash reporter, no update checker, no account, no telemetry,
no sound effects, no music, and no speech model. The one model carried is the RNNoise network above. There
is no network code in the app at all: `test/safety.test.cjs` reads `src/plan.js`
and `src/engine.cjs` back as text and fails if the vocabulary of a network call
ever appears in either of them. If any of that changes, this file changes in
the same commit.

---

## Meeting the GPL and LGPL terms

FFmpeg as shipped here is GPL, v3 or later on three platforms and v2 or later
on Apple Silicon. Distributing it inside an application carries obligations,
and Just Sound meets them like this:

0. **Compatibility.** Just Sound is `GPL-3.0-or-later`. GPL v2-or-later code
   combines with it, since "or later" permits v3. MIT is GPL-3 compatible.
   Nothing here is under terms that are not.
1. **Notice.** This file, and the credits screen inside the app, name every
   bundled component, its licence and whether it was modified. Nothing was
   modified.
2. **Licence texts.** Shipped in full, in `licenses/`, in the packaged app, and
   readable from the footer without leaving the app. GPL v3, GPL v2, LGPL v2.1
   and the MIT text are all present, because all of them are needed to cover
   what is here.
3. **Source.** Linked above, for every component. The FFmpeg binaries are
   published builds used as-is, so the upstream source at
   <https://github.com/FFmpeg/FFmpeg> is the complete corresponding source for
   them. Just Sound's own source is the repository this file is in:
   <https://github.com/ponder-dev/just-sound>.
4. **Replacing them.** The ffmpeg and ffprobe binaries live in `vendor/ffmpeg`
   in a checkout and beside the app once packaged. They are found by name at
   runtime and spawned as separate processes: nothing is statically linked into
   the app and nothing is patched. Drop your own build in under the same
   filename and the app uses it instead. The same is true of `deep-filter`.
5. **Relinking the LGPL parts.** Moot for these builds: they are configured
   `--enable-gpl` and are GPL as a whole rather than LGPL.
6. **Provenance.** `scripts/kit/fetch-ffmpeg.mjs` records exactly where every
   binary came from, pins what can be pinned to a SHA-256, refuses rather than
   installs on a mismatch, and asks every binary how it was built before
   allowing it to stay.

If you would rather have the source on a disk than a link, ask and it will be
sent.

## A note on H.264 patents

H.264 is covered by patents in some countries. Just Sound does not encode
H.264: it copies the video stream it was given, bit for bit, and re-encodes
only the audio. The x264 entry above is there because the encoder is inside the
bundled binaries, not because this application calls it. AAC is likewise
covered by patents in some countries. The licences above cover the copyright in
that software and nothing else. Patent licensing is a separate matter from the
software licence. If you are redistributing Just Sound commercially or at
scale, take your own advice on what that means where you operate.
