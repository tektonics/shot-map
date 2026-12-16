// A small reader for Mapbox vector tiles (the shapes inside the PMTiles map files): one layer's
// features, with their properties and their rings in tile coordinates.

class Reader {
  constructor(buf) { this.buf = buf; this.pos = 0; }
  varint() {
    let result = 0, mul = 1, byte;
    do {
      byte = this.buf[this.pos++];
      result += (byte & 0x7f) * mul;
      mul *= 128;
    } while (byte >= 0x80);
    return result;
  }
  bytes() {
    const n = this.varint();
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  skip(type) {
    if (type === 0) this.varint();
    else if (type === 1) this.pos += 8;
    else if (type === 2) this.pos += this.varint();
    else if (type === 5) this.pos += 4;
    else throw new Error("not a map tile: unknown field type " + type);
  }
  *fields(end = this.buf.length) {
    while (this.pos < end) {
      const key = this.varint();
      yield [key >> 3, key & 7];
    }
  }
}

const text = new TextDecoder();

function readValue(buf) {
  const r = new Reader(buf), view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (const [field, type] of r.fields()) {
    if (field === 1) return text.decode(r.bytes());
    if (field === 2) { const v = view.getFloat32(r.pos, true); r.pos += 4; return v; }
    if (field === 3) { const v = view.getFloat64(r.pos, true); r.pos += 8; return v; }
    if (field === 4 || field === 5) return r.varint();
    if (field === 6) { const n = r.varint(); return n % 2 ? -(n + 1) / 2 : n / 2; }
    if (field === 7) return Boolean(r.varint());
    r.skip(type);
  }
  return null;
}

function packed(buf) {
  const r = new Reader(buf), out = [];
  while (r.pos < buf.length) out.push(r.varint());
  return out;
}

// Rings of a feature's geometry: [[x0, y0, x1, y1, ...], ...] in tile units (0 to extent).
function readRings(cmds) {
  const rings = [];
  let x = 0, y = 0, ring = null;
  for (let i = 0; i < cmds.length;) {
    const cmd = cmds[i++], id = cmd & 7, count = cmd >> 3;
    if (id === 7) { if (ring) rings.push(ring); ring = null; continue; }
    for (let k = 0; k < count; k++) {
      const dx = cmds[i++], dy = cmds[i++];
      x += (dx >>> 1) ^ -(dx & 1);
      y += (dy >>> 1) ^ -(dy & 1);
      if (id === 1) { if (ring) rings.push(ring); ring = [x, y]; } else ring.push(x, y);
    }
  }
  if (ring) rings.push(ring);
  return rings;
}

// Signed area in tile units: above 0 for an outer ring, below 0 for a hole (the tile format's rule).
export function ringArea(ring) {
  let sum = 0;
  for (let i = 0, n = ring.length; i < n; i += 2) {
    const j = (i + 2) % n;
    sum += ring[i] * ring[j + 1] - ring[j] * ring[i + 1];
  }
  return sum / 2;
}

// The tile, unpacked if it came gzip-packed. The map-pictures service always packs its tiles and says so in a header
// (Content-Encoding) that makes the browser unpack them. Where something on the way drops that header, the
// packed bytes arrive as they are: read as a tile, they give "unknown field type 3" (the 3 is gzip's "made on
// Unix" byte). No map tile starts with gzip's first two bytes, so they tell the two apart.
export async function unpacked(arrayBuffer) {
  const head = new Uint8Array(arrayBuffer, 0, Math.min(2, arrayBuffer.byteLength));
  if (head[0] !== 0x1f || head[1] !== 0x8b) return arrayBuffer;
  return new Response(new Blob([arrayBuffer]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

// Features of one layer: { extent, features: [{ type, properties, rings }] }, or null if the tile hasn't it.
export function readLayer(arrayBuffer, wanted) {
  const tile = new Reader(new Uint8Array(arrayBuffer));
  for (const [field, type] of tile.fields()) {
    if (field !== 3 || type !== 2) { tile.skip(type); continue; }
    const layer = new Reader(tile.bytes());
    let name = "", extent = 4096;
    const keys = [], values = [], raw = [];
    for (const [f, t] of layer.fields()) {
      if (f === 1) name = text.decode(layer.bytes());
      else if (f === 2) raw.push(layer.bytes());
      else if (f === 3) keys.push(text.decode(layer.bytes()));
      else if (f === 4) values.push(readValue(layer.bytes()));
      else if (f === 5) extent = layer.varint();
      else layer.skip(t);
    }
    if (name !== wanted) continue;
    const features = raw.map((buf) => {
      const r = new Reader(buf);
      let tags = [], kind = 0, geometry = [];
      for (const [f, t] of r.fields()) {
        if (f === 2) tags = packed(r.bytes());
        else if (f === 3) kind = r.varint();
        else if (f === 4) geometry = packed(r.bytes());
        else r.skip(t);
      }
      const properties = {};
      for (let i = 0; i < tags.length; i += 2) properties[keys[tags[i]]] = values[tags[i + 1]];
      return { type: kind, properties, rings: readRings(geometry) };
    });
    return { extent, features };
  }
  return null;
}
