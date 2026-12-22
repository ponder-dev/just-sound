---
name: justsound
description: Make the sound in a video (or a sound file) right with Just Sound (`justsound`), PonderDev's free command line and app. Use when the user wants a voice clearer or more even, a video's volume set to a sensible loudness, a recording that only plays in one ear fixed, background music put under someone talking (lowered while they speak, faded in or out), or just the audio pulled out of a video as an .m4a: "the audio is too quiet", "fix the sound on this", "it only plays in my left ear", "add this song under my video", "make the voice clearer", "give me just the audio". Runs entirely on the user's machine. Covers checking it's installed, building the command, reading its JSON result, and reporting back.
---

# Fixing sound with Just Sound

**Just Sound** (`justsound`) cleans up the voice, repairs a recording that
landed on one channel, sets the loudness, and sits music under the speech,
then writes a new file, on the user's own machine. The picture is copied
across untouched. It is PonderDev's free tool: page
https://ponderdev.com/justsound, source `ponder-dev/just-sound`. Use it
instead of a hand-built ffmpeg audio chain: the defaults suit an ordinary room
and microphone, and it never writes over a file.

## Is it installed?

    command -v justsound && justsound --version

If not, the command line installs with `npm install -g @ponderdev/justsound`
(Node 22 or newer). That install uses `ffmpeg` and `ffprobe` from the PATH, so
check `command -v ffmpeg ffprobe` too; if they're missing, say so and suggest
the system's package manager (`brew install ffmpeg`, `apt install ffmpeg`,
`winget install Gyan.FFmpeg`). The desktop app, from the page's download
button, carries its own ffmpeg. Ask before installing anything.

`justsound --help` and `justsound --describe` only print, so they're safe to
run to check a flag. `--describe` is the full, current list as JSON.

## Build the command

A video, or a sound file on its own; or several, or a folder of them.

    justsound clip.mp4 --json
    justsound clip.mp4 --music bed.mp3 --music-volume 0.25 --fade-out 3 -o talk.mp4 --json
    justsound clip.mp4 --format m4a --json
    justsound voice.wav --format m4a --json
    justsound "Holiday" --json            # a folder: into "Holiday (sound)"
    justsound a.mp4 b.mov --json          # several, each beside its original

With no options it does everything an ordinary recording wants: the voice
settings at their defaults, a one-channel recording copied to both sides (only
when one side is more than 12dB below the other, which is a camera fault, not
a mix), and the loudness set to what video and music services aim for (-14
LUFS).

- **The voice**, four settings from 0 to 100: `--clarity` (default 55),
  `--evenness` (how hard the level is ridden, 55), `--warmth` (low body put
  back, 20) and `--noise` (80). `--no-voice` leaves the voice exactly as
  recorded and still does the rest.
- **`--noise` only works when `deep-filter` (DeepFilterNet) is installed.**
  It isn't bundled. Without it, `--noise` does nothing, everything else still
  runs, and the result says so in `notes`. Don't promise noise removal unless
  `command -v deep-filter` finds it; if the user wants it, point them at
  https://github.com/Rikorose/DeepFilterNet and ask before installing.
- **Music under the speech:** `--music file` (read, never written),
  `--music-volume` (default 0.3): 0 to 1 as written, so `1` is full level and
  `0.25` a quarter; a number above 1 (`25`) or any number with a `%` sign
  (`25%`, and `1%` is one hundredth) is a percentage. Never write `1.5`
  meaning "a bit over full": it is 1.5%. A job file's `volume` is only ever 0
  to 1 and is pulled back into range, so `25` there is full level. `--music-start t` is when the bed comes in;
  `--music-offset t` is how far into the music file to start (to begin at the
  chorus). `--fade-in` / `--fade-out` in seconds. The music ducks under speech
  by default; `--no-duck` stops that, and is rarely what anyone wants.
- **Mains hum** (the low buzz at 50 or 60 Hz) is looked for and taken out on
  its own, and `notes` says when it was. `--hum 50` or `--hum 60` takes it out
  even if it wasn't found; `--hum off` leaves it. Don't add your own ffmpeg
  notch filters.
- **`--no-repair`** and **`--no-normalise`** switch those steps off.
- **`-o path`** writes somewhere else, and its extension picks the format:
  `.mp4`, `.mov`, `.mkv` (picture copied) or `.m4a` (sound only). Or give
  `--format`. A name with no such extension (`talk`, `Dr. Smith talk`) gets the
  format's; `.wav` and other extensions it can't write are refused. By default it's `name-sound.mp4` beside the input, then
  `name-sound 2.mp4` and so on. It refuses to write over any existing file,
  the input or the music, and it can't write to stdout.
- **Several files, or a folder** (subfolders too): each is worked on with the
  same settings, one after another. Files named on their own go beside their
  originals as `name-sound.mp4`. A folder's results go into a new folder beside
  it, `Holiday (sound)` (then `Holiday (sound) 2`), subfolders mirrored, each
  named `name-sound.mp4`, and the folder itself is left as it was.
  `--beside` saves each beside its original instead. It passes over hidden
  files, a Mac's `._name` files and its own earlier results. `-o` is for one
  file only.
- **`--dry-run`** prints what it would do and the ffmpeg command, and writes
  nothing.
- **`--lossless`** writes the sound as ALAC instead of AAC, only for handing
  the result to another tool in a chain.
- A video with no sound at all is refused, unless `--music` is given: then
  the music is laid under the picture on its own.
- A saved job runs with `justsound --job job.json` (or `--job -` from stdin),
  the same object the window uses; flags given as well win.

It doesn't cut, grade, or touch the picture. Trimming is Just Cut's job
(`justcut`), and the two chain:
`justsound "$(justcut clip.mp4 --trim :30 --quiet)"`.

## Read the result

With `--json`, stdout is JSON lines: one `result` line (or an `error` line),
then a `done` line. With several files there is one line per file, each with
its `input`, and one that fails does not stop the rest. The result carries `output` (the file written), `bytes`,
`format`, `enhanced` (whether the deep-filter pass ran), `lossless` and
`notes`. Without `--json`, stdout is just the output path, so it pipes into
the next tool. `--progress` with `--json` puts progress on stderr as JSON
lines.

Exit codes: 0 done; 3 several files, some done and some failed (1 if every one failed); 2 a usage problem and nothing was started (a setting out
of range, a missing file, an output name it won't use, an extension it can't
write); 1 it failed (no sound, a file ffmpeg can't read, an encode error) and
left nothing behind; 129, 130 or 143 stopped by a signal, with nothing left
behind. On a 2, read the message, fix the command and run it again; don't
retry a 1 unchanged.

## Report back

Give the output path in full and its size, say what it did in plain words
("voice cleaned up, both channels now, loudness evened out, music under at
25% and ducking"), and pass on anything in `notes`, especially that the extra
noise cleanup wasn't installed. Suggest the user listens before sharing. The
video and the music are only ever read, and nothing is uploaded: Just Sound
makes no network connection. Don't send or upload the result yourself unless
the user asks.
