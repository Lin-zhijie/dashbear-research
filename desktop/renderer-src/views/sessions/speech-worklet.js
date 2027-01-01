// AudioContext supplies 16 kHz mono. Send each render quantum, including the
// last one before stop. The output stays silent so the microphone never echoes.
class SpeechInput extends AudioWorkletProcessor {
  process(inputs) {
    const mono = inputs[0]?.[0];
    if (mono?.length) this.port.postMessage(mono);
    return true;
  }
}
registerProcessor("speech-input", SpeechInput);
