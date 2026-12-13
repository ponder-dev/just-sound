'use strict';

/*
 * The open choices, each in one place.
 *
 * A person walking this tool can flip any of these without new code. Each one
 * is read by the command line, the engine or the window (plan.js takes the
 * value as an argument, because it cannot load another file), and each side
 * has a test. SWITCHES.md lists them with the reasons for the defaults.
 *
 * Plain values, a plain object: the same file loads in node and in the
 * window, and a test can set one to try the other side.
 */
const soundSwitches = {
  /*
   * What --lossless writes the sound as: 'alac' (every container takes it) or
   * 'flac' (mkv and mp4 take it; mov and m4a do not, and fall back to ALAC
   * with a note). The command line's --lossless-codec overrides it per run.
   */
  LOSSLESS_CODEC: 'alac',

  /*
   * What is written when no format was asked for. 'follow': a sound file in
   * gives .m4a, a video in gives .mp4. 'm4a': always .m4a. 'mp4': always .mp4.
   * The command line's --default-output and the window's setting override it.
   */
  DEFAULT_OUTPUT: 'follow',
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = soundSwitches;
} else if (typeof window !== 'undefined') {
  window.JustSoundSwitches = soundSwitches;
}
