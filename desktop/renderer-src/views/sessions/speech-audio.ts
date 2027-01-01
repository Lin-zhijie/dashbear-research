import processorUrl from "./speech-worklet.js?worker&url";

const RATE = 16_000;
const LIMIT = RATE * 600;

// Keep only mono PCM, in one-second blocks. One meter sample represents 32 ms,
// regardless of which Web Audio path delivered the input.
export class SpeechBuffer {
  private blocks: Float32Array[] = [];
  private length = 0;
  private energy = 0;

  append(input: Float32Array, meter: (level: number) => void) {
    const count = Math.min(input.length, LIMIT - this.length);
    for (let i = 0; i < count; i++) {
      if (this.length % RATE === 0) this.blocks.push(new Float32Array(RATE));
      const sample = input[i]!;
      this.blocks[this.blocks.length - 1]![this.length++ % RATE] = sample;
      this.energy += sample * sample;
      if (this.length % 512 === 0) {
        const rms = Math.sqrt(this.energy / 512);
        meter(Math.min(1, Math.sqrt(rms * 7)));
        this.energy = 0;
      }
    }
    return this.length === LIMIT;
  }

  take() {
    const pcm = new Float32Array(this.length);
    this.blocks.forEach((block, i) => pcm.set(block.subarray(0, pcm.length - i * RATE), i * RATE));
    this.blocks = [];
    this.length = this.energy = 0;
    return pcm;
  }
}

export async function recordSpeech(
  signal: AbortSignal,
  meter: (level: number) => void,
  onLimit: () => void,
  onError: (message: string) => void,
) {
  if (!navigator.mediaDevices?.getUserMedia) throw Error("此设备无法访问麦克风。");
  await window.dashbear.speech.arm();
  let stream: MediaStream | undefined;
  const buffer = new SpeechBuffer();
  let context: AudioContext | undefined;
  let processor: AudioWorkletNode | ScriptProcessorNode | undefined;
  let deadline: number | undefined;
  let closed = false;
  const abort = () => close();
  function close(transcribing = false) {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", abort);
    window.clearTimeout(deadline);
    for (const track of stream?.getTracks() ?? []) track.stop();
    if (processor && "port" in processor) processor.port.close();
    processor?.disconnect();
    void context?.close().catch(() => {});
    if (!transcribing) void window.dashbear.speech.disarm().catch(() => {});
  }
  function receive(channel: Float32Array) {
    if (!closed && buffer.append(channel, meter)) onLimit();
  }
  const interrupted = () => {
    if (closed) return;
    close();
    onError("麦克风已断开或录音中断，请检查设备后重试。");
  };
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", abort, { once: true });
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      video: false,
    });
    // The permission prompt may have outlived the originating conversation.
    if (closed) {
      for (const track of stream.getTracks()) track.stop();
      signal.throwIfAborted();
    }
    const track = stream.getAudioTracks()[0];
    if (!track || track.readyState === "ended") throw Error("未找到可用的麦克风。");
    track.addEventListener("ended", interrupted, { once: true });
    context = new AudioContext({ sampleRate: RATE });
    const source = context.createMediaStreamSource(stream);
    try {
      await context.audioWorklet.addModule(processorUrl);
      signal.throwIfAborted();
      const node = new AudioWorkletNode(context, "speech-input", {
        channelCount: 1, channelCountMode: "explicit", outputChannelCount: [1],
      });
      node.port.onmessage = (event: MessageEvent<Float32Array>) => receive(event.data);
      node.onprocessorerror = interrupted;
      processor = node;
    } catch {
      signal.throwIfAborted();
      // Some packaged file:// installations cannot load an AudioWorklet module.
      // Keep the same sample rate and silent output without relaxing the CSP.
      const node = context.createScriptProcessor(512, 1, 1);
      node.onaudioprocess = event => receive(event.inputBuffer.getChannelData(0));
      processor = node;
    }
    source.connect(processor);
    processor.connect(context.destination);
    await context.resume();
    signal.throwIfAborted();
    context.onstatechange = () => { if (context?.state !== "running") interrupted(); };
    deadline = window.setTimeout(onLimit, 600_000);
    return () => {
      const pcm = buffer.take();
      close(pcm.length > 0);
      return pcm;
    };
  } catch (error) {
    close();
    throw error;
  }
}
