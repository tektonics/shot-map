#!/usr/bin/env python3
"""Compares two map tiles (PNG) pixel by pixel, with Python's standard library only.

    tile-diff.py <expected.png> <actual.png> [--max-changed 0.01] [--diff diff.png]

A pixel counts as changed when any of its channels (red, green, blue, alpha) differs by more than CHANNEL_SLACK
out of 255. Fails (exit 1) when more than --max-changed of the pixels changed. --diff writes a picture of the
changes: changed pixels red, the rest the actual tile, faded.

Why these numbers: tests/smoke/README.md (measured on tile 12/1235/1523 of the test map).
"""
import argparse
import struct
import sys
import zlib

CHANNEL_SLACK = 32


def read_png(path):
    """(width, height, rows of RGBA bytes) for an 8-bit, non-interlaced PNG."""
    with open(path, "rb") as f:
        data = f.read()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"{path}: not a PNG")
    pos, idat, palette, alpha = 8, [], None, b""
    while pos < len(data):
        length, kind = struct.unpack(">I4s", data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + length]
        pos += 12 + length
        if kind == b"IHDR":
            width, height, depth, colour, _, _, interlace = struct.unpack(">IIBBBBB", body)
        elif kind == b"PLTE":
            palette = [body[i:i + 3] for i in range(0, len(body), 3)]
        elif kind == b"tRNS":
            alpha = body
        elif kind == b"IDAT":
            idat.append(body)
        elif kind == b"IEND":
            break
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[colour]
    if depth != 8 or interlace:
        raise ValueError(f"{path}: only 8-bit, non-interlaced PNGs (this one: {depth}-bit, interlace {interlace})")
    raw = zlib.decompress(b"".join(idat))
    stride = width * channels
    rows, prev = [], bytearray(stride)
    for y in range(height):
        start = y * (stride + 1)
        kind, line = raw[start], bytearray(raw[start + 1:start + 1 + stride])
        for i in range(stride):
            a = line[i - channels] if i >= channels else 0
            b = prev[i]
            c = prev[i - channels] if i >= channels else 0
            if kind == 1:
                line[i] = (line[i] + a) & 255
            elif kind == 2:
                line[i] = (line[i] + b) & 255
            elif kind == 3:
                line[i] = (line[i] + (a + b) // 2) & 255
            elif kind == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[i] = (line[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        rows.append(bytes(_rgba(line, colour, palette, alpha)))
        prev = line
    return width, height, rows


def _rgba(line, colour, palette, alpha):
    if colour == 6:
        return line
    out = bytearray()
    if colour == 2:
        for i in range(0, len(line), 3):
            out += line[i:i + 3] + b"\xff"
    elif colour == 3:
        for i in line:
            out += palette[i] + bytes([alpha[i] if i < len(alpha) else 255])
    elif colour == 0:
        for v in line:
            out += bytes([v, v, v, 255])
    elif colour == 4:
        for i in range(0, len(line), 2):
            out += bytes([line[i]] * 3 + [line[i + 1]])
    return out


def write_png(path, width, height, rows):
    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))
    raw = b"".join(b"\x00" + row for row in rows)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
                + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("expected")
    ap.add_argument("actual")
    ap.add_argument("--max-changed", type=float, default=0.01, help="most pixels that may change, 0-1 (0.01: 1%%)")
    ap.add_argument("--diff", help="write a picture of the changes here")
    args = ap.parse_args()
    w1, h1, expected = read_png(args.expected)
    w2, h2, actual = read_png(args.actual)
    if (w1, h1) != (w2, h2):
        sys.exit(f"FAIL: the tile is {w2}x{h2}, expected {w1}x{h1}")
    changed, total_diff, diff_rows = 0, 0, []
    for row_e, row_a in zip(expected, actual):
        out = bytearray()
        for i in range(0, len(row_e), 4):
            d = max(abs(row_e[i + k] - row_a[i + k]) for k in range(4))
            total_diff += sum(abs(row_e[i + k] - row_a[i + k]) for k in range(4))
            if d > CHANNEL_SLACK:
                changed += 1
                out += b"\xff\x00\x00\xff"
            else:
                out += bytes(128 + v // 2 for v in row_a[i:i + 3]) + b"\xff"
        diff_rows.append(bytes(out))
    pixels = w1 * h1
    share = changed / pixels
    print(f"{changed} of {pixels} pixels changed ({share:.3%}; limit {args.max_changed:.3%}), "
          f"mean difference {total_diff / (pixels * 4):.3f} of 255 per channel")
    if args.diff:
        write_png(args.diff, w1, h1, diff_rows)
    if share > args.max_changed:
        sys.exit("FAIL: the tile doesn't match " + args.expected)
    print("OK: the tile matches " + args.expected)


if __name__ == "__main__":
    main()
