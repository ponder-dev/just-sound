// Rebuilds models/rnnoise-orig.rnnn from the RNNoise source it came from.
//
//   node scripts/convert-rnnoise-model.mjs path/to/rnn_data.c models/rnnoise-orig.rnnn
//
// ffmpeg's arnndn reads the text model format, and the original RNNoise network
// is published as C arrays (src/rnn_data.c, Xiph RNNoise v0.1.1). This writes
// those same numbers, layer by layer, in the text format. Nothing is retrained
// or changed. See THIRD-PARTY-NOTICES.md for the source and the licence.

import fs from 'node:fs';

const [src, dest] = process.argv.slice(2);
if (!src || !dest) {
  console.error('usage: node scripts/convert-rnnoise-model.mjs rnn_data.c out.rnnn');
  process.exit(2);
}
const text = fs.readFileSync(src, 'utf8');

function array(name) {
  const m = new RegExp(`rnn_weight ${name}\\[\\d+\\] = \\{([\\s\\S]*?)\\};`).exec(text);
  if (!m) throw new Error(`${name} not found in ${src}`);
  return m[1].replace(/\/\*[\s\S]*?\*\//g, '').match(/-?\d+/g).join(' ');
}

// Activations as the text format numbers them: tanh 0, sigmoid 1, relu 2.
const lines = ['rnnoise-nu model file version 1'];
const dense = (name, inputs, outputs, activation) => {
  lines.push(`${inputs} ${outputs} ${activation}`, array(`${name}_weights`), array(`${name}_bias`));
};
const gru = (name, inputs, outputs, activation) => {
  lines.push(`${inputs} ${outputs} ${activation}`, array(`${name}_weights`), array(`${name}_recurrent_weights`), array(`${name}_bias`));
};
dense('input_dense', 42, 24, 0);
gru('vad_gru', 24, 24, 2);
gru('noise_gru', 90, 48, 2);
gru('denoise_gru', 114, 96, 2);
dense('denoise_output', 96, 22, 1);
dense('vad_output', 24, 1, 1);
fs.writeFileSync(dest, lines.join('\n') + '\n');
