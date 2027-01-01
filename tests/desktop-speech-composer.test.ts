import { afterEach, expect, it, vi } from "vitest";
import { SpeechBuffer, recordSpeech } from "../desktop/renderer-src/views/sessions/speech-audio.js";
import { insertSpeech } from "../desktop/renderer-src/views/sessions/useDictation.js";
import { speechError } from "../desktop/renderer-src/views/sessions/SpeechButton.js";

afterEach(() => vi.unstubAllGlobals());

it("records real 32 ms level samples and caps a take at ten minutes of 16 kHz mono", () => {
  const buffer = new SpeechBuffer();
  const levels: number[] = [];
  const meter = (value: number) => levels.push(value);
  buffer.append(new Float32Array(512), meter);
  for (let i = 0; i < 4; i++) buffer.append(new Float32Array(128).fill(0.05), meter);
  buffer.append(new Float32Array(512).fill(-0.9), meter);
  expect(levels).toEqual([0, expect.any(Number), 1]);
  expect(levels[1]).toBeGreaterThan(0);
  expect(levels[1]).toBeLessThan(1);
  const second = new Float32Array(16000).fill(0.2);
  for (let i = 1; i <= 600; i++) expect(buffer.append(second, meter)).toBe(i === 600);
  expect(buffer.append(second, meter)).toBe(true);
  const pcm = buffer.take();
  expect(pcm.length).toBe(600 * 16000);
  expect(pcm[512]).toBeCloseTo(0.05);
  expect(pcm[1024]).toBeCloseTo(-0.9);
  expect(pcm.at(-1)).toBeCloseTo(0.2);
  expect(buffer.take().length).toBe(0);
});

it("inserts only the finished transcript at the selection and can restore just the unedited dictation", () => {
  const draft = { text: "前文\n选中的内容\n后文", start: 3, end: 8 };
  expect(insertSpeech(draft, { text: "结果。", original: "结果" })).toEqual({
    value: "前文\n结果。\n后文", caret: 6, restore: { value: "前文\n结果\n后文", caret: 5 },
  });
  expect(insertSpeech({ ...draft, end: 3 }, { text: "一句" }).value).toBe("前文\n一句选中的内容\n后文");
  expect(() => insertSpeech(draft, { text: " " })).toThrow(/没有识别/);
  expect(() => insertSpeech({ text: "x".repeat(1_000_000), start: 1, end: 1 }, { text: "x" })).toThrow(/超出/);
});

function media() {
  const stop = vi.fn();
  const track = Object.assign(new EventTarget(), { stop, readyState: "live" });
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const getUserMedia = vi.fn(async () => stream);
  const speech = { arm: vi.fn(async () => {}), disarm: vi.fn(async () => {}) };
  const close = vi.fn(async () => {});
  const processor = { disconnect: vi.fn(), connect: vi.fn(), onaudioprocess: (_: unknown) => {} };
  const options = vi.fn();
  const script = vi.fn(() => processor);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("window", { dashbear: { speech }, setTimeout, clearTimeout });
  const addModule = vi.fn(async (): Promise<void> => { throw Error("file:"); });
  vi.stubGlobal("AudioContext", class {
    constructor(settings: unknown) { options(settings); }
    audioWorklet = { addModule };
    createMediaStreamSource() { return { connect: vi.fn() }; }
    createScriptProcessor = script;
    async resume() {}
    close = close;
  });
  const abort = new AbortController();
  const meter = vi.fn(), error = vi.fn();
  const start = () => recordSpeech(abort.signal, meter, vi.fn(), error);
  return { start, abort, getUserMedia, stream, track, speech, options, processor, script, addModule, meter, error, close };
}

it("prefers the static audio worklet and disconnects its input port on cancellation", async () => {
  const m = media();
  m.addModule.mockResolvedValue(undefined);
  const port = { close: vi.fn(), onmessage: (_: unknown) => {} };
  const disconnect = vi.fn();
  vi.stubGlobal("AudioWorkletNode", class {
    port = port;
    connect() {}
    disconnect = disconnect;
  });
  await m.start();
  expect(m.addModule).toHaveBeenCalledWith(expect.stringContaining("speech-worklet"));
  expect(m.script).not.toHaveBeenCalled();
  for (let i = 0; i < 4; i++) port.onmessage({ data: new Float32Array(128).fill(0.01) });
  expect(m.meter).toHaveBeenCalledOnce();
  m.abort.abort();
  expect(port.close).toHaveBeenCalledOnce();
  expect(disconnect).toHaveBeenCalledOnce();
  expect(m.speech.disarm).toHaveBeenCalledOnce();
  expect(m.track.stop).toHaveBeenCalledOnce();
});

it("uses audio-only permission, keeps a silent file:// fallback and releases the microphone before transcription", async () => {
  const m = media();
  const stop = await m.start();
  expect(m.speech.arm).toHaveBeenCalledBefore(m.getUserMedia);
  expect(m.getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ video: false, audio: expect.objectContaining({ channelCount: 1 }) }));
  expect(m.options).toHaveBeenCalledWith({ sampleRate: 16000 });
  expect(m.script).toHaveBeenCalledWith(512, 1, 1);
  m.processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(512).fill(0.25) } });
  expect(m.meter).toHaveBeenCalledOnce();
  expect(stop()).toEqual(new Float32Array(512).fill(0.25));
  m.abort.abort();
  expect(m.track.stop).toHaveBeenCalledOnce();
  expect(m.close).toHaveBeenCalledOnce();
  expect(m.speech.disarm).not.toHaveBeenCalled();
});

it("closes a late stream if permission returns after the session was cancelled", async () => {
  const m = media();
  let allow!: (stream: typeof m.stream) => void;
  m.getUserMedia.mockImplementation(() => new Promise(resolve => { allow = resolve; }));
  const started = m.start();
  await vi.waitFor(() => expect(m.getUserMedia).toHaveBeenCalledOnce());
  m.abort.abort();
  expect(m.speech.disarm).toHaveBeenCalledOnce();
  allow(m.stream);
  await expect(started).rejects.toMatchObject({ name: "AbortError" });
  expect(m.track.stop).toHaveBeenCalledOnce();
  expect(m.options).not.toHaveBeenCalled();
});

it("releases a late model warmup without requesting microphone access", async () => {
  const m = media();
  const started = m.start();
  m.abort.abort();
  await expect(started).rejects.toMatchObject({ name: "AbortError" });
  expect(m.getUserMedia).not.toHaveBeenCalled();
  expect(m.speech.disarm).toHaveBeenCalledOnce();
});

it("handles unplug, denied permission and empty recordings without keeping the model alive", async () => {
  const m = media();
  await m.start();
  m.track.dispatchEvent(new Event("ended"));
  expect(m.track.stop).toHaveBeenCalledOnce();
  expect(m.error).toHaveBeenCalledWith(expect.stringContaining("麦克风"));
  expect(m.speech.disarm).toHaveBeenCalledOnce();
  const denied = new DOMException("denied", "NotAllowedError");
  m.getUserMedia.mockRejectedValueOnce(denied);
  await expect(m.start()).rejects.toBe(denied);
  expect(speechError(denied)).toContain("权限");
  const stop = await m.start();
  expect(stop().length).toBe(0);
  expect(m.speech.disarm).toHaveBeenCalledTimes(3);
});
