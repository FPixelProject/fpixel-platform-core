import zlib from "node:zlib";

export const enum NbtTagType {
  End = 0,
  Byte = 1,
  Short = 2,
  Int = 3,
  Long = 4,
  Float = 5,
  Double = 6,
  ByteArray = 7,
  String = 8,
  List = 9,
  Compound = 10,
  IntArray = 11,
  LongArray = 12,
}

export type NbtValue =
  | number
  | bigint
  | string
  | Buffer
  | number[]
  | bigint[]
  | NbtValue[]
  | { [key: string]: NbtValue };

export interface NbtCompound {
  [key: string]: NbtValue;
}

export interface ParsedNbtRoot {
  name: string;
  value: NbtCompound;
}

class BufferReader {
  private offset = 0;

  constructor(private readonly buf: Buffer) {}

  readUInt8(): number {
    const val = this.buf.readUInt8(this.offset);
    this.offset += 1;
    return val;
  }

  readInt8(): number {
    const val = this.buf.readInt8(this.offset);
    this.offset += 1;
    return val;
  }

  readInt16BE(): number {
    const val = this.buf.readInt16BE(this.offset);
    this.offset += 2;
    return val;
  }

  readUInt16BE(): number {
    const val = this.buf.readUInt16BE(this.offset);
    this.offset += 2;
    return val;
  }

  readInt32BE(): number {
    const val = this.buf.readInt32BE(this.offset);
    this.offset += 4;
    return val;
  }

  readInt64BE(): bigint {
    const val = this.buf.readBigInt64BE(this.offset);
    this.offset += 8;
    return val;
  }

  readFloatBE(): number {
    const val = this.buf.readFloatBE(this.offset);
    this.offset += 4;
    return val;
  }

  readDoubleBE(): number {
    const val = this.buf.readDoubleBE(this.offset);
    this.offset += 8;
    return val;
  }

  readBytes(len: number): Buffer {
    const slice = this.buf.subarray(this.offset, this.offset + len);
    this.offset += len;
    return Buffer.from(slice);
  }

  readString(): string {
    const len = this.readUInt16BE();
    const slice = this.buf.subarray(this.offset, this.offset + len);
    this.offset += len;
    return slice.toString("utf8");
  }
}

function readTagPayload(reader: BufferReader, tagType: number): NbtValue {
  switch (tagType) {
    case NbtTagType.Byte:
      return reader.readInt8();
    case NbtTagType.Short:
      return reader.readInt16BE();
    case NbtTagType.Int:
      return reader.readInt32BE();
    case NbtTagType.Long:
      return reader.readInt64BE();
    case NbtTagType.Float:
      return reader.readFloatBE();
    case NbtTagType.Double:
      return reader.readDoubleBE();
    case NbtTagType.ByteArray: {
      const len = reader.readInt32BE();
      return reader.readBytes(len);
    }
    case NbtTagType.String:
      return reader.readString();
    case NbtTagType.List: {
      const elemType = reader.readUInt8();
      const len = reader.readInt32BE();
      const list: NbtValue[] = [];
      for (let i = 0; i < len; i += 1) {
        list.push(readTagPayload(reader, elemType));
      }
      return list;
    }
    case NbtTagType.Compound: {
      const obj: NbtCompound = {};
      while (true) {
        const nextType = reader.readUInt8();
        if (nextType === NbtTagType.End) {
          break;
        }
        const key = reader.readString();
        obj[key] = readTagPayload(reader, nextType);
      }
      return obj;
    }
    case NbtTagType.IntArray: {
      const len = reader.readInt32BE();
      const arr: number[] = [];
      for (let i = 0; i < len; i += 1) {
        arr.push(reader.readInt32BE());
      }
      return arr;
    }
    case NbtTagType.LongArray: {
      const len = reader.readInt32BE();
      const arr: bigint[] = [];
      for (let i = 0; i < len; i += 1) {
        arr.push(reader.readInt64BE());
      }
      return arr;
    }
    default:
      throw new Error(`Unsupported NBT tag type: ${tagType}`);
  }
}

export function maybeGunzip(raw: Buffer): Buffer {
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    return zlib.gunzipSync(raw);
  }
  return raw;
}

export function parseNbtBuffer(rawBuffer: Buffer): ParsedNbtRoot {
  const decompressed = maybeGunzip(rawBuffer);
  const reader = new BufferReader(decompressed);
  const rootType = reader.readUInt8();
  if (rootType !== NbtTagType.Compound) {
    throw new Error(`Expected root NBT Compound (10), got ${rootType}`);
  }
  const name = reader.readString();
  const value = readTagPayload(reader, NbtTagType.Compound) as NbtCompound;
  return { name, value };
}

export function nbtToJsonCompatible(value: NbtValue): unknown {
  if (typeof value === "bigint") {
    return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString(10);
  }
  if (Buffer.isBuffer(value)) {
    return Array.from(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => nbtToJsonCompatible(item));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = nbtToJsonCompatible(v);
    }
    return out;
  }
  return value;
}

// --- Binary NBT Encoder (used for test fixtures & lossless raw_nbt_base64 serialization) ---

export type EncodableNbtEntry =
  | { type: "byte"; value: number }
  | { type: "short"; value: number }
  | { type: "int"; value: number }
  | { type: "long"; value: bigint }
  | { type: "float"; value: number }
  | { type: "double"; value: number }
  | { type: "string"; value: string }
  | { type: "compound"; value: Record<string, EncodableNbtEntry> }
  | { type: "list"; elementType: NbtTagType; value: EncodableNbtEntry[] };

function writeString(chunks: Buffer[], str: string): void {
  const utf8 = Buffer.from(str, "utf8");
  const len = Buffer.allocUnsafe(2);
  len.writeUInt16BE(utf8.length, 0);
  chunks.push(len, utf8);
}

function writePayload(chunks: Buffer[], entry: EncodableNbtEntry): void {
  switch (entry.type) {
    case "byte": {
      const b = Buffer.allocUnsafe(1);
      b.writeInt8(entry.value, 0);
      chunks.push(b);
      break;
    }
    case "short": {
      const b = Buffer.allocUnsafe(2);
      b.writeInt16BE(entry.value, 0);
      chunks.push(b);
      break;
    }
    case "int": {
      const b = Buffer.allocUnsafe(4);
      b.writeInt32BE(entry.value, 0);
      chunks.push(b);
      break;
    }
    case "long": {
      const b = Buffer.allocUnsafe(8);
      b.writeBigInt64BE(entry.value, 0);
      chunks.push(b);
      break;
    }
    case "float": {
      const b = Buffer.allocUnsafe(4);
      b.writeFloatBE(entry.value, 0);
      chunks.push(b);
      break;
    }
    case "double": {
      const b = Buffer.allocUnsafe(8);
      b.writeDoubleBE(entry.value, 0);
      chunks.push(b);
      break;
    }
    case "string":
      writeString(chunks, entry.value);
      break;
    case "compound":
      for (const [k, v] of Object.entries(entry.value)) {
        chunks.push(Buffer.from([entryTagCode(v)]));
        writeString(chunks, k);
        writePayload(chunks, v);
      }
      chunks.push(Buffer.from([NbtTagType.End]));
      break;
    case "list": {
      const header = Buffer.allocUnsafe(5);
      header.writeUInt8(entry.elementType, 0);
      header.writeInt32BE(entry.value.length, 1);
      chunks.push(header);
      for (const item of entry.value) {
        writePayload(chunks, item);
      }
      break;
    }
  }
}

function entryTagCode(entry: EncodableNbtEntry): NbtTagType {
  switch (entry.type) {
    case "byte":
      return NbtTagType.Byte;
    case "short":
      return NbtTagType.Short;
    case "int":
      return NbtTagType.Int;
    case "long":
      return NbtTagType.Long;
    case "float":
      return NbtTagType.Float;
    case "double":
      return NbtTagType.Double;
    case "string":
      return NbtTagType.String;
    case "compound":
      return NbtTagType.Compound;
    case "list":
      return NbtTagType.List;
  }
}

export function encodeNbtCompound(name: string, root: Record<string, EncodableNbtEntry>): Buffer {
  const chunks: Buffer[] = [Buffer.from([NbtTagType.Compound])];
  writeString(chunks, name);
  writePayload(chunks, { type: "compound", value: root });
  return Buffer.concat(chunks);
}

export function gzipNbtCompound(name: string, root: Record<string, EncodableNbtEntry>): Buffer {
  return zlib.gzipSync(encodeNbtCompound(name, root));
}
