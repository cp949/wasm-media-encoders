import { concatBytes } from "../bytes";
import { EncoderError } from "../errors";
import type { AudioFormat, EncodedBytes, EncoderSession, OutputPatch } from "../types";

const format: AudioFormat = {
  mimeType: "audio/webm",
  mimeTypeWithCodecs: 'audio/webm; codecs="opus"',
  extension: "webm",
};
const infoId = 0x1549a966;
const tracksId = 0x1654ae6b;
const cuesId = 0x1c53bb6b;
const packetsPerCluster = 50;
const durationId = 0x4489;
const packetSamples = 960; // Opus WASM은 항상 48 kHz 기준 20 ms 패킷을 내보낸다.

function uint(value: number, width = Math.max(1, Math.ceil(Math.log2(value + 1) / 8))) {
  const bytes = new Uint8Array(width);
  for (let i = width - 1; i >= 0; i--) {
    bytes[i] = value % 256;
    value = Math.floor(value / 256);
  }
  return bytes;
}

function element(id: number, ...parts: EncodedBytes[]): EncodedBytes {
  return elementFromParts(id, parts);
}

function elementFromParts(id: number, parts: readonly EncodedBytes[]): EncodedBytes {
  const size = parts.reduce((total, part) => total + part.length, 0);
  let marker = 128;
  let width = 1;
  while (size >= marker - 1) {
    marker *= 128;
    width++;
  }
  return concatBytes([uint(id), uint(marker + size, width)].concat(parts));
}

function numberElement(id: number, value: number) {
  return element(id, uint(value));
}

function float64(value: number) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, value);
  return bytes;
}

const text = new TextEncoder();
const ebml = element(
  0x1a45dfa3,
  numberElement(0x4286, 1), // EBMLVersion
  numberElement(0x42f7, 1), // EBMLReadVersion
  numberElement(0x42f2, 4), // EBMLMaxIDLength
  numberElement(0x42f3, 8), // EBMLMaxSizeLength
  element(0x4282, text.encode("webm")), // DocType
  numberElement(0x4287, 4), // DocTypeVersion
  numberElement(0x4285, 2), // DocTypeReadVersion
);
// 파일 끝까지 이어지는 Segment. 청크 출력에서도 앞쪽의 Segment 크기를 다시 쓸 필요가 없다.
const prefix = concatBytes([
  ebml,
  uint(0x18538067),
  Uint8Array.of(1, 255, 255, 255, 255, 255, 255, 255),
]);

// 아직 값을 모르는 요소 자리에 동일한 크기의 Void를 두면 패치 전에도 읽을 수 있다.
function reserve(elementSize: number) {
  return element(0xec, new Uint8Array(elementSize - 2));
}

function seekEntry(id: number, position: number) {
  return element(0x4dbb, element(0x53ab, uint(id)), element(0x53ac, uint(position, 8)));
}

function invalidOgg(): never {
  throw new EncoderError("encode-failed", "Cannot mux invalid Ogg Opus output to WebM");
}

// libogg의 출력은 페이지 단위다. 페이지 사이에 걸친 패킷만 다음 호출까지 보관한다.
class OggPackets {
  private parts: EncodedBytes[] = [];

  read(bytes: EncodedBytes, write: (packet: EncodedBytes, endGranule?: number) => void) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let page = 0;
    while (page < bytes.length) {
      if (
        page + 27 > bytes.length ||
        view.getUint32(page) !== 0x4f676753 ||
        bytes[page + 4] !== 0 ||
        Boolean(bytes[page + 5] & 1) !== Boolean(this.parts.length)
      ) {
        invalidOgg();
      }
      const segments = bytes[page + 26];
      let body = page + 27 + segments;
      if (body > bytes.length) invalidOgg();
      const eos = (bytes[page + 5] & 4) !== 0;
      const endGranule = eos
        ? view.getUint32(page + 6, true) + view.getUint32(page + 10, true) * 0x100000000
        : undefined;
      let partStart = body;
      for (let i = 0; i < segments; i++) {
        const length = bytes[page + 27 + i];
        body += length;
        if (body > bytes.length) invalidOgg();
        if (length === 255) continue;
        this.parts.push(bytes.subarray(partStart, body));
        write(concatBytes(this.parts), i === segments - 1 ? endGranule : undefined);
        this.parts = [];
        partStart = body;
      }
      if (partStart < body) this.parts.push(bytes.slice(partStart, body));
      page = body;
    }
  }

  clear() {
    this.parts = [];
  }
}

class WebmMuxer {
  private readonly reader = new OggPackets();
  private readonly cues: EncodedBytes[] = [];
  private blocks: EncodedBytes[] = [];
  private clusterTime = 0;
  private position = 0; // Segment 데이터 시작 기준
  private durationOffset = 0;
  private cuesOffset = 0;
  private packetIndex = 0;
  private headerPackets = 0;
  private preSkip = 0;
  private duration: number | undefined;

  constructor(private readonly patchable: boolean) {}

  private header(head: EncodedBytes) {
    if (head.length !== 19) invalidOgg();
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    if (view.getUint32(0) !== 0x4f707573 || view.getUint32(4) !== 0x48656164) invalidOgg();
    this.preSkip = view.getUint16(10, true);
    const durationSize = element(durationId, float64(0)).length;
    const duration = this.patchable ? [reserve(durationSize)] : [];
    const info = element(
      infoId,
      numberElement(0x2ad7b1, 1000000), // TimestampScale, 1 ms
      element(0x4d80, text.encode("wasm-media-encoders")),
      element(0x5741, text.encode("wasm-media-encoders")),
      ...duration,
    );
    const tracks = element(
      tracksId,
      element(
        0xae, // TrackEntry
        numberElement(0xd7, 1), // TrackNumber
        numberElement(0x73c5, 1), // TrackUID
        numberElement(0x83, 2), // TrackType: audio
        numberElement(0x9c, 0), // FlagLacing
        element(0x86, text.encode("A_OPUS")),
        element(0x63a2, head), // CodecPrivate
        numberElement(0x56aa, Math.round((this.preSkip * 1000000000) / 48000)), // CodecDelay
        numberElement(0x56bb, 80000000), // SeekPreRoll, 80 ms
        element(
          0xe1, // Audio
          element(0xb5, float64(view.getUint32(12, true))), // SamplingFrequency
          numberElement(0x9f, head[9]), // Channels
        ),
      ),
    );
    let seekHead = new Uint8Array();
    if (this.patchable) {
      const cuesEntry = reserve(seekEntry(cuesId, 0).length);
      const size = element(
        0x114d9b74,
        seekEntry(infoId, 0),
        seekEntry(tracksId, 0),
        cuesEntry,
      ).length;
      seekHead = element(
        0x114d9b74,
        seekEntry(infoId, size),
        seekEntry(tracksId, size + info.length),
        cuesEntry,
      );
      this.cuesOffset = prefix.length + size - cuesEntry.length;
      this.durationOffset = prefix.length + size + info.length - durationSize;
    }
    this.position = seekHead.length + info.length + tracks.length;
    return concatBytes([prefix, seekHead, info, tracks]);
  }

  private flushCluster() {
    if (this.patchable) {
      this.cues.push(
        element(
          0xbb, // CuePoint
          numberElement(0xb3, this.clusterTime), // CueTime
          element(0xb7, numberElement(0xf7, 1), numberElement(0xf1, this.position)), // CueTrackPositions
        ),
      );
    }
    const cluster = element(0x1f43b675, numberElement(0xe7, this.clusterTime), ...this.blocks);
    this.position += cluster.length;
    this.blocks = [];
    return cluster;
  }

  write(bytes: EncodedBytes): EncodedBytes[] {
    const chunks: EncodedBytes[] = [];
    this.reader.read(bytes, (packet, endGranule) => {
      if (this.duration !== undefined) invalidOgg();
      if (this.headerPackets < 2) {
        if (this.headerPackets++ === 0) chunks.push(this.header(packet));
        return; // OpusTags는 Ogg 메타데이터다.
      }

      const timestamp = this.packetIndex * 20;
      if (!this.blocks.length) this.clusterTime = timestamp;
      const relative = timestamp - this.clusterTime;
      const blockHeader = Uint8Array.of(
        0x81,
        relative >> 8,
        relative & 255,
        endGranule === undefined ? 0x80 : 0,
      );
      this.packetIndex++;
      if (endGranule === undefined) {
        this.blocks.push(element(0xa3, blockHeader, packet)); // SimpleBlock, 키 프레임
      } else {
        const padding = this.packetIndex * packetSamples - endGranule;
        if (
          !Number.isSafeInteger(endGranule) ||
          endGranule < this.preSkip ||
          padding < 0 ||
          padding > packetSamples
        ) {
          invalidOgg();
        }
        this.duration = (endGranule - this.preSkip) / 48;
        this.blocks.push(
          element(
            0xa0, // BlockGroup
            element(0xa1, blockHeader, packet),
            element(0x75a2, uint(Math.round((padding * 1000000000) / 48000), 4)), // DiscardPadding, signed ns
          ),
        );
      }
      if (this.blocks.length === packetsPerCluster) chunks.push(this.flushCluster());
    });
    return chunks;
  }

  finish(bytes: EncodedBytes) {
    const chunks = this.write(bytes);
    if (this.duration === undefined) invalidOgg();
    if (this.blocks.length) chunks.push(this.flushCluster());
    const patches: OutputPatch[] = [];
    if (this.patchable) {
      patches.push(
        { offset: this.cuesOffset, bytes: seekEntry(cuesId, this.position) },
        { offset: this.durationOffset, bytes: element(durationId, float64(this.duration)) },
      );
      chunks.push(elementFromParts(cuesId, this.cues));
    }
    return { tail: concatBytes(chunks), patches };
  }

  clear() {
    this.reader.clear();
    this.blocks = [];
    this.cues.length = 0;
  }
}

export function wrapOpusWebm(ogg: EncoderSession, patchable: boolean): EncoderSession {
  const muxer = new WebmMuxer(patchable);

  function mux<T>(write: () => T): T {
    try {
      return write();
    } catch (error) {
      ogg.dispose();
      muxer.clear();
      if (error instanceof RangeError) {
        throw new EncoderError("out-of-memory", "Cannot allocate WebM output", { cause: error });
      }
      throw error;
    }
  }

  return {
    ...format,
    encode(pcm) {
      const bytes = ogg.encode(pcm);
      return mux(() => concatBytes(muxer.write(bytes)));
    },
    finish() {
      const { tail } = ogg.finish();
      return mux(() => muxer.finish(tail));
    },
    dispose() {
      muxer.clear();
      ogg.dispose();
    },
  };
}
