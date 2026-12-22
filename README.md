# Just Sound

Makes the audio in a video sound right. Clean the voice up, repair a recording
that landed on one channel, set a loudness the platforms will not quietly
change, and sit music under the speech so it ducks whenever somebody talks.
Everything happens on your machine.

Built because a talking head recorded on an ordinary microphone in an ordinary
room is nearly always fine apart from the sound, and the answers in between
"leave it" and "learn a digital audio workstation" are a website you upload your
footage to or a filter graph you have to get right on the first go.

**This is version 1.0.0.** Builds for Mac, Windows and Linux come from the
releases page once it is out. The pieces below all run from a checkout too.

## What it does

- **Clean the voice up.** A high pass at 85Hz for the rumble, the boxiness a
  small room adds taken out, presence lifted with a deesser riding alongside it,
  the level ridden, and a limiter so none of that clips. Four settings from 0 to
  100 rather than a compressor ratio, because a person can reason about "more
  even" and cannot reason about 3.7:1.
- **Repair a recording that landed on one channel.** A lot of cameras put the
  microphone on the left and leave the right as bleed. This measures both sides
  and copies the live one across only when one is more than 12dB below the
  other, which is a fault rather than a mix.
- **Take out mains hum.** The low buzz at 50 or 60 Hz, and its harmonics, is
  looked for and notched out when it is there; a clean recording is left alone.
  A faint hum under loud sound, or a lone tone with no harmonics, can be missed:
  name the frequency then.
  `--hum 50`, `--hum 60` or `--hum off` on the command line, **Mains hum** in
  the window.
- **Set the loudness** to `I=-14 TP=-1.5 LRA=11`, which is what the video and
  music services normalise to anyway, so nothing gets turned down later.
- **Put music under it**, ducked out of the way whenever somebody speaks, with a
  level, a start time and fades.
- **Write a video, or just the sound.** MP4, MOV, MKV or M4A. The three video
  formats copy the picture through bit for bit and never re-encode it.
- **Take a sound file on its own.** A voice recording in WAV, MP3, M4A and the
  rest goes in as readily as a video, and comes out as M4A with
  `--format m4a`.
- **Take several files, or a folder.** Drop them on the window (on Windows and
  Linux, Choose a folder brings one in) or name them on the command line: each
  is worked on with the same settings, and a folder's results go into a new
  folder beside it.

## What it deliberately does not do

It does not touch the picture. Not one frame is re-encoded: the video stream is
copied straight across, which is fast, lossless, and the only defensible thing
for a tool with no opinion about the picture to do. Cutting, joining, retiming
and reframing live in **Just Cut**, which also takes a video and gives back a
video, so the two chain in either direction:

```sh
justsound "$(justcut clip.mp4 --trim 0:30 --quiet)"
```

It has no timeline, no per-word editing and no way to move anything around in
time. The music bed comes in once and stays.

## Room noise

Tick **Take out room noise** and the slider under it says how much. It uses
[DeepFilterNet](https://github.com/Rikorose/DeepFilterNet)'s `deep-filter`,
which ships with the app, so there is nothing to install. If it will not start,
the noise filter built into ffmpeg (`arnndn`) with a small model that also
ships with the app does the job instead. On the command line, `--noise 80`
turns it on (0 is off), and a run without `--noise` leaves the room as
recorded. `THIRD-PARTY-NOTICES.md` has the licences of both.

## The command line

```sh
justsound <file>... [options]

justsound clip.mp4
justsound clip.mp4 --music bed.mp3 --music-volume 0.25 --fade-out 3
justsound clip.mp4 --format m4a --quiet
justsound voice.wav --format m4a
justsound a.mp4 b.mov                  # several, each worked on its own
justsound "Holiday"                     # a folder, its subfolders too, into "Holiday (sound)"
justsound "Holiday" --beside            # a folder, each saved beside its original as name-sound
cat job.json | justsound --job - --dry-run --json
```

`--help` lists everything, and `--describe` says the same as JSON for a script
or the tool belt. It follows the family's command-line contract:

- The finished path goes to stdout so it pipes, and progress goes to stderr.
- `--json` prints JSON lines on stdout instead: a `result` line (with `path`,
  `format`, `enhanced` and `notes`) or an `error` line, then a `done` line.
  Every error is a JSON line under `--json`, bad options included. With
  `--progress` as well, progress comes as JSON lines on stderr.
- `--job` reads the same job object the window uses, from a file or from
  stdin with `-`, so a saved job can be re-run against another video without
  editing the file. Stdin is never read otherwise.
- With no format asked for, each file is written as its own kind: the same
  container when Sound can write it (`.mp4` in gives MP4, `.mov` MOV, `.mkv`
  MKV, `.m4a` M4A), otherwise M4A for another sound file and MP4 for another
  video. In the window, **Remember my choice** holds a pick for every file; the
  command line saves nothing. `--default-output follow|m4a|mp4` sets it for one
  run, and `--format` or an `-o` extension always wins. `--lossless-codec flac` makes
  `--lossless` write FLAC where the container takes it. See `SWITCHES.md`.
- `--lossless` writes the sound as ALAC instead of aac, for a file another
  tool will work on next. The picture is copied either way.
  In the app it is the Save tab's "Keep the sound lossless" box, with ALAC or
  FLAC to choose from; the file comes out much bigger.
- The output is `name-sound.mp4` beside the input, then `name-sound 2.mp4`
  if that is taken.
- Several files, or a folder, are each worked on with the same settings, one
  after another. Files named on their own are saved beside their originals.
  A folder's results go into a new folder beside it, `Holiday (sound)`, with
  its subfolders mirrored and each file named `name-sound.mp4`, and the folder
  itself is left as it was; done again, they go into `Holiday (sound) 2`.
  `--beside` (in the app, Save next to the originals instead) saves each beside
  its original instead. In a folder it takes the videos and sound files, and
  passes over hidden files, the `._name` files a Mac leaves on other disks, and
  its own earlier results (`name-sound.mp4` and the `(sound)` folders), so a
  folder done twice is not worked on top of itself. `-o` takes one file only.
  Every file gets its own JSON line under `--json`, and one that fails does not
  stop the rest.
- Exit status: 0 done, 1 failed, 2 usage (nothing was started), 3 several
  files where some were done and some failed (1 when every one failed), and 129, 130
  or 143 when stopped by a signal, with nothing left behind.

The command line uses whatever ffmpeg is on your PATH if there is no bundled
copy beside it. The app never does: someone downloading a finished application
should not then be told to install a video encoder. The app carries its
command line too, and run from inside the app it uses the app's own ffmpeg.

### For Claude and other assistants

The package carries an agent skill, `agents/skills/justsound/SKILL.md`, that
tells an AI assistant when to reach for Just Sound and how to drive it.
Installing the command line with `npm install -g` links it in for the
assistants set up on the machine: into Claude Code's skills folder
(`~/.claude/skills/justsound`, or under `$CLAUDE_CONFIG_DIR`), and into
`~/.agents/skills/justsound`, the shared folder that Codex, Gemini CLI, Copilot,
Cursor, OpenCode, Amp and Goose read. Updating the package updates the skill
with it. It never replaces a folder or a link that is already there, and
`npm install -g --ignore-scripts` skips it. After uninstalling, remove the
leftover links with `rm ~/.claude/skills/justsound ~/.agents/skills/justsound`.

## Your files are only ever read

This job reads two files, the video and the music, and somebody's music library
is exactly as irreplaceable as their footage. Neither is ever written to. The
finished file goes beside the video under a new name (a folder's go into a new
folder beside it), and it is never a name that is already taken.

That is enforced three times: `plan.js` decides the name and refuses an unsafe
one, `engine.cjs` asserts it again before it spawns anything, and `cli.cjs`
refuses outright before it measures anything. All three compare paths without
regard to case, because macOS and Windows both treat `CLIP.MP4` and `clip.mp4`
as one file. ffmpeg writes to a hidden temporary file in the destination folder
and it is renamed into place at the end, so a run that is interrupted leaves
nothing half finished where a good file used to be. The one time a part file
stays is when something else takes the name while the run is going: the
finished file is kept beside it and its path is said, rather than written over
what appeared. A finished file also always carries its format's extension: the
engine adds one to a name that has none, and refuses a name that says another
format. Only a known extension counts: a dot inside a name ("Dr. Smith
interview", "holiday v2.final cut") is part of the name and the format's
extension is added, a trailing dot is dropped, and a sound or video extension
the tool cannot write (`voice.wav`) is refused. The window, the engine and the
command line apply the same rule, and the window says so as soon as the name is
picked.

A job file is read the way the flags are, with two differences worth knowing.
Its relative `video` and `music` paths are taken from where you run the
command, not from the folder the job file sits in; and its numbers are pulled
back into range rather than refused, so a music `volume` of 25 is full level
there, where `--music-volume 25` is a quarter.

**Nothing is uploaded and nothing can be.** There is no network code in the app:
`test/safety.test.cjs` reads `src/plan.js` and `src/engine.cjs` back as text and
fails if the vocabulary of a network call appears in either. No updater, no
telemetry, no version check. The one thing that leaves this machine is a browser
being told to open ponderdev.com, from a handler that takes no arguments.

## Running it from a checkout

```sh
nvm use                  # Node 22, from .nvmrc
npm install
npx install-electron     # Electron 43 dropped its postinstall, so npm install fetches no binary
npm run fetch-ffmpeg     # into vendor/ffmpeg, checked before it is kept (--all for every platform)
npm start
```

```sh
npm test                 # the arithmetic, the graph, the promise, the command line, the contract
npm run test:window      # boots the real window offscreen
npm run icon             # build/icon.svg, then the PNGs, then the icns
npm run licences         # rebuilds the credits screen from the notices
./scripts/install-hooks.sh   # once per checkout: refuses to move a tag already pushed
```

## How it is put together

`src/plan.js` decides, `src/engine.cjs` does, `src/main.cjs` wires, and
`src/renderer/` shows. The first two know nothing about Electron, which is why
`src/cli.cjs` is a wrapper rather than a second implementation and why the app
and the command line cannot disagree.

`plan.js` in particular has no requires at all, no filesystem and no way to
reach one, so it loads in node and in the renderer from a plain script tag, and
it cannot break the promise above even by accident. `engine.cjs` splits along
the line that matters for testing: `buildProcess` is pure and returns the exact
ffmpeg arguments, which is the one thing worth pinning character for character,
because a wrong filter does not throw. It produces a file where the music never
gets out of the way, and the only way to catch that is to read what was actually
asked of ffmpeg.

## Licence

Built with kit 1.5.0, the parts every Just tool shares (the start screen, the
run, the footer, the folder intake), from PonderDev's shared kit. The app's
licences page and `justsound --describe` (`"kit"`) say the same.

GPL-3.0-or-later. See `LICENSE`, and `THIRD-PARTY-NOTICES.md` for everything it
carries and under what terms. The notices are also readable inside the app,
from the footer, because that promise is to whoever has the binary rather than
to whoever finds the repository.
