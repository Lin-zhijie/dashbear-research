const path = require("node:path");

const rate = 16000;
// Decode complete phrases. If there is no pause, use the quietest 100 ms
// near the limit. Never truncate a long dictation at a model window.
function* segments(pcm) {
  let start = 0;
  while (pcm.length - start > 28 * rate) {
    let best = Infinity, split;
    for (let i = start + 28 * rate; i >= start + 18 * rate; i -= 800) {
      let energy = 0;
      for (let j = i - 1600; j < i; j++) energy += pcm[j] ** 2;
      if (energy < best) { best = energy; split = i - 800; }
      if (energy < 0.0001) break;
    }
    yield pcm.subarray(start, split);
    start = split;
  }
  yield pcm.subarray(start);
}

function formatTranscript(parts) {
  return parts.map(s => s.trim()).filter(Boolean).join(" ")
    .replace(/([\u3400-\u9fff，。、；：？！]) +(?=[\u3400-\u9fff，。、；：？！])/gu, "$1")
    .replace(/ +([，。？！、；：])/gu, "$1")
    .replace(/([，。？！、；：]) +/gu, "$1");
}

function load(dir) {
  const { OfflineRecognizer } = require(path.join(dir, "node_modules", "sherpa-onnx-node"));
  const file = name => path.join(dir, "model", name);
  const modelConfig = {
    tokens: file("tokens.txt"), numThreads: 4, provider: "cpu",
    transducer: {
      encoder: file("encoder-epoch-99-avg-1.int8.onnx"),
      decoder: file("decoder-epoch-99-avg-1.onnx"),
      joiner: file("joiner-epoch-99-avg-1.int8.onnx"),
    },
  };
  return new OfflineRecognizer({
    featConfig: { sampleRate: rate, featureDim: 80 }, modelConfig, decodingMethod: "greedy_search",
  });
}

function decode(recognizer, pcm) {
  const parts = [];
  for (const chunk of segments(pcm)) {
    if (!chunk.some(x => Math.abs(x) > 0.001)) continue;
    const stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate: rate, samples: chunk });
    recognizer.decode(stream);
    parts.push(recognizer.getResult(stream).text);
  }
  return formatTranscript(parts);
}

// Native libraries and PCM stay out of the long-lived workbench. No audio files,
// no external servers, no retained model when the user returns to the draft.
if (require.main === module) {
  const recognizer = load(process.argv[2]);
  const chunks = [];
  process.stdin.on("data", chunk => chunks.push(chunk));
  process.stdin.once("end", () => {
    const buf = Buffer.concat(chunks);
    const pcm = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
    process.stdout.write(JSON.stringify(pcm.length ? decode(recognizer, pcm) : ""));
  });
}
module.exports = { load, decode, segments, formatTranscript };
