# Just Sound: the switches

Every open choice, built to the recommended default and flippable without new
code. The constants live in `src/switches.js`; plan.js takes each value as an
argument (it cannot load another file), and the command line, main and the
window read the constant.

## 1. What `--lossless` writes: ALAC or FLAC

- **Question:** the lossless sound is ALAC. Plan decision 4 turned lossless
  audio down (it said no to wav); should FLAC be the one instead?
- **Options:** `alac` or `flac`. FLAC fits mkv and mp4 only. mov and m4a cannot
  hold it, so there it falls back to ALAC and a note says so.
- **Default: `alac`.** It is the only lossless codec all four containers take,
  with no second set of container options, so the decision's own reasoning (one
  encoder path, nothing format-specific) still holds. See PLAN.md decision 4.
- **Flip:** `LOSSLESS_CODEC` in `src/switches.js` (the starting value of both),
  `--lossless-codec alac|flac` for one run, or the Save tab's "Keep the sound
  lossless" box and its ALAC or FLAC choice, which are kept between runs. FLAC
  picked with MOV or M4A says beside the choice that ALAC is what is written,
  and the done card says which codec was written.
- **Tests (`test/switches.test.cjs`):** the codec table for every format and both
  codecs; the engine's arguments for both; a real run in all four containers
  with FLAC (flac in mkv and mp4, alac with a note in mov and m4a); a real run
  with no codec named (alac) and `--describe` reporting the default; a bad name
  is a usage error. `window.test.cjs` covers the Save tab's box and choice
  (ALAC by default, the FLAC note with MOV, the job carrying it, the done card). `test/contract.test.cjs` still covers ALAC in every container.

## 2. What is written when no format was asked for

- **Question:** a sound file used to come out as an `.mp4` holding only sound,
  and later every file was written in one kind. What should the default be?
- **Decided:** each file starts on its own kind. The same container as the
  input when Sound can write it (`.mp4` gives MP4, `.mov` MOV, `.mkv` MKV,
  `.m4a` M4A). Otherwise by kind: another sound file (`.wav`, `.mp3`, `.flac`
  and so on) gives M4A, and another video gives MP4. A file counts as sound by
  its extension, so it is known before anything is measured. Asking for a
  format (`--format`, an `-o` extension, a job file's `output.format`, or the
  window's format menu) always wins over the default.
- **In the window:** the menu's first choice names what it follows, for example
  "Same as the file: MOV video", and says "Same as each file" for several. A pick
  for one file does not carry to the next. The **Remember my choice** box beside
  the menu holds the pick for every file until it is changed or unticked; the
  box and the pick are kept between runs. The menu is never blank.
- **Command line:** the default follows the input the same way. `--default-output
  follow|m4a|mp4` changes it for one run (`m4a` and `mp4` are the fixed
  choices). Nothing is saved on the command line. `DEFAULT_OUTPUT` in
  `src/switches.js` is the starting value of the follow choice.
- **Tests:** `switches.test.cjs` covers the follow rule for mp4, mov, mkv, m4a,
  wav, mp3 and others, the command line for a `.mov` in and for each override,
  a folder of mixed files, and a real sound file coming out as `.m4a`.
  `window.test.cjs` covers the menu never blank, a second file of another kind
  getting its own format when the box is unticked, the pick holding when it is
  ticked, and the box and pick surviving a restart.

## 3. The room noise control without the program

- **Question:** `deep-filter` is not bundled and its model weights have no
  licence of their own, so what should the room noise control do without it?
- **Decided:** it always shows and always works. The owner's note was that the
  control must work without an extra program, so a hidden control was ruled
  out. Room noise is taken out by ffmpeg's own `arnndn` filter, which every
  bundled ffmpeg build contains, reading the original RNNoise network carried
  in `models/` (BSD 3-Clause, from Xiph). The slider is the filter's `mix`, so
  100 is all of the cleaned sound and 0 is off. `deep-filter` stays an optional
  better engine: if it is found it is used as before, and nothing says so when
  it is missing.
- **Changed, 2026-12-11:** upstream now licenses DeepFilterNet's model weights
  with its code (MIT or Apache-2.0), so the desktop app carries `deep-filter`
  on every platform and it is the room noise engine. The slider is its
  attenuation limit. `arnndn` with the RNNoise model is the fallback, used only
  if `deep-filter` will not run, and the result says so. The command line from
  npm carries no binaries, so there `arnndn` does the job unless `deep-filter`
  is installed.
- **Why that filter:** on a real voice with fan, hum and broadband noise added,
  `arnndn` took the noise down about 30 dB with the speech level within 0.1 dB,
  where `afftdn` managed about 7 dB and `anlmdn` about 3 (numbers in the commit
  message). Community models were rejected because no licence text covers them.
- **On by choice:** a tick box, "Take out room noise", unticked for a new person,
  which enables the slider (default 80). A tick box is plainer than a slider
  that sits at a position and does nothing until moved. On the command line,
  room noise is taken out only when `--noise N` is given (0 is off).
- **Tests:** `plan.test.cjs` (the filter at 0, the default and 100, with and
  without `deep-filter`), `engine.test.cjs` (the bundled ffmpeg over a noisy
  clip: the quiet stretch falls by a set number of dB and the speech holds),
  `window.test.cjs` (the control on a machine without `deep-filter`).

## 4. Where the Mac x64 ffmpeg comes from

No change. The fetch retries and caches. Nothing was built and the fetch
scripts and the rehearse cache are untouched.
