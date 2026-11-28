from math import cos, hypot, pi, sin
from pathlib import Path
from struct import pack
from subprocess import run
from unicodedata import normalize
import argparse


SOURCE = Path(__file__).resolve().parent
DESTINATION = SOURCE.parents[1] / "frontend/public/fonts/chronum-display.woff2"
GRID_UNIT = 72
ASCENT, DESCENT = 1120, -295
STROKE = 1.08

ACCENTS = {
    "\u0300": "-1,1.45 0.55,0.15",
    "\u0301": "-0.55,0.15 1,1.45",
    "\u0302": "-1.35,0.1 0,1.45 1.35,0.1",
    "\u0303": "-1.45,0.25 -0.65,1.05 0.65,0.3 1.45,1.1",
    "\u0304": "-1.5,0.65 1.5,0.65",
    "\u0306": "-1.35,1.45 -0.75,0.45 0.75,0.45 1.35,1.45",
    "\u0307": "0,0.65",
    "\u0308": "-1.02,0.65 | 1.02,0.65",
    "\u030a": "0,0.15 -0.75,0.9 0,1.65 0.75,0.9 0,0.15",
    "\u030b": "-1.55,0.15 -0.55,1.45 | 0.5,0.15 1.5,1.45",
    "\u030c": "-1.35,1.45 0,0.1 1.35,1.45",
    "\u0327": "0,0 0,-0.8 0.9,-1.25 0.9,-1.95 -0.7,-1.95",
    "\u0328": "0,0 -0.75,-0.85 -0.75,-1.65 0,-2.15 0.85,-2.15",
}


def routes(description):
    result = []
    for route in description.split("|"):
        points = []
        for point in route.split():
            x, y = point.replace("!", "").split(",")
            points.append((float(x), float(y), "!" in point))
        result.append(points)
    return result


def offset(paths, dx, dy):
    return [[(x + dx, y + dy, node) for x, y, node in path] for path in paths]


def x_center(paths):
    xs = [x for path in paths for x, _, _ in path]
    return (min(xs) + max(xs)) / 2


def glyph_routes():
    glyphs = {"\0": routes("1,0 1,10 7,10 7,0 1,0 | 2.35,2 5.65,8")}
    for line in (SOURCE / "routes.txt").read_text(encoding="utf-8").splitlines():
        if "\t" in line:
            characters, description = line.split("\t", 1)
            for character in characters:
                glyphs[character] = routes(description)

    glyphs.update({
        " ": [], "\u00a0": [], "\u202f": [],
        "Æ": routes("1,0 1,6 3,10 9,10 | 2.45,4 5.4,4 | 6.6,10 6.6,0 9,0 | 6.6,5.15 9,5.15"),
        "æ": glyphs["a"] + offset(glyphs["e"], 5.4, 0),
        "Œ": glyphs["O"] + offset(glyphs["E"], 6, 0),
        "œ": glyphs["o"] + offset(glyphs["e"], 5.65, 0),
        "ß": routes("1,0 1,8.4 2.6,10 4.95,10 6.1,8.85 6.1,7.7 3.45,5.5 3.45,4.7 5.7,3.9 6.55,3.05 6.55,1.2 5.35,0 3,0"),
        "ẞ": routes("1,0 1,10 5.1,10 6.8,8.55 6.8,7.1 4.15,5.35 3.35,5.35 | 5.1,5.35 7,3.85 7,1.45 5.4,0 1,0"),
        "ĸ": glyphs["к"], "ſ": glyphs["f"], "ı": glyphs["i"][:1],
        "Ĳ": glyphs["I"] + offset(glyphs["J"], 5.3, 0),
        "ĳ": glyphs["i"] + offset(glyphs["j"], 2.2, 0),
        "Ŀ": glyphs["L"] + routes("4.3,4.8"), "ŀ": glyphs["l"] + routes("4,4.8"),
        "ŉ": glyphs["'"] + offset(glyphs["n"], 2.45, 0),
        "Ŧ": glyphs["T"] + routes("1.8,6 6.2,6"),
        "ŧ": glyphs["t"] + routes("0.85,3.85 4.7,3.85"),
        "Ł": glyphs["L"] + routes("0,4.2 4.05,6.6"),
        "ł": glyphs["l"] + routes("0,4.2 3.85,6.6"),
        "Đ": glyphs["D"] + routes("0,5 3,5"),
        "đ": glyphs["d"] + routes("4.1,8.4 8,8.4"),
        "Ð": glyphs["D"] + routes("0,5 3,5"),
        "ð": glyphs["o"] + routes("3.65,10.2 6.75,8.05 6.75,5.65 | 3.8,8.1 6.2,10.2"),
        "Ħ": glyphs["H"] + routes("0.15,7.7 7.85,7.7"),
        "ħ": glyphs["h"] + routes("0.15,8.5 3.45,8.5"),
        "Ø": glyphs["O"] + routes("0.3,0 7.7,10"),
        "ø": glyphs["o"] + routes("0.3,0 7.45,7"),
        "Þ": routes("1,0 1,10 | 1,8.1 5.4,8.1 7,6.5 7,4.85 5.4,3.25 1,3.25"),
        "þ": glyphs["p"] + routes("1,7 1,10"),
        "¡": routes("1.4,7 | 1.4,4.35 1.4,-3"),
        "¿": routes("3.5,7 | 3.5,4.25 3.5,2.55 0.6,-0.15 0.6,-1.5 2.1,-3 4.4,-3 6,-1.4"),
        "Ґ": glyphs["Г"] + routes("7,10 7,11.55"),
        "ґ": glyphs["г"] + routes("6,7 6,8.5"),
        "Ӏ": glyphs["I"],
        "Ŋ": glyphs["N"] + routes("7,0 7,-1.65 5.65,-3 4.2,-3"),
        "ŋ": glyphs["n"] + routes("6.6,0 6.6,-1.65 5.25,-3 3.8,-3"),
        "‚": routes("1.65,0.45 0.75,-1.65"),
    })

    targets = (*range(0xC0, 0x180), *range(0x400, 0x460), 0x1E9E,
               *range(0x4D0, 0x500))
    for codepoint in targets:
        character = chr(codepoint)
        if character in glyphs:
            continue
        parts = normalize("NFD", character)
        if len(parts) != 2 or parts[0] not in glyphs or parts[1] not in ACCENTS:
            continue
        base, accent = parts
        body = glyphs[base]
        if base in "iіjј" and accent not in "\u0327\u0328":
            body = body[:1]
        if accent == "\u030c" and base in "dltL":
            right = max(x for path in body for x, _, _ in path)
            body = body + offset(routes("0,0 -0.45,-1.5"), right + 1.3, 10)
        else:
            y = max(y for path in body for _, y, _ in path) + 1.25
            if accent == "\u0327":
                y = 0
            if accent == "\u0328":
                y = 0
                attach_x = {"A": 7, "a": 6.6, "E": 7, "e": 5.35}.get(base, x_center(body))
            else:
                attach_x = x_center(body)
            body = body + offset(routes(ACCENTS[accent]), attach_x, y)
        glyphs[character] = body
    return glyphs


def octagon(x, y, radius):
    return [(x + radius * cos(-step * pi / 4), y + radius * sin(-step * pi / 4))
            for step in range(8)]


def outline(paths):
    # All contours run clockwise. Angled terminal edges and chamfered junctions
    # stay consistent across routes. Gaps in routes.txt remain open at any size.
    contours = []
    half = STROKE / 2
    for path in paths:
        for index, ((ax, ay, _), (bx, by, _)) in enumerate(zip(path, path[1:])):
            length = hypot(bx - ax, by - ay)
            dx, dy = (bx - ax) / length, (by - ay) / length
            nx, ny = -dy * half, dx * half
            start_cut = 0.22 if index == 0 else 0
            end_cut = 0.22 if index == len(path) - 2 else 0
            contours.append([
                (ax + nx + dx * start_cut, ay + ny + dy * start_cut),
                (bx + nx + dx * end_cut, by + ny + dy * end_cut),
                (bx - nx - dx * end_cut, by - ny - dy * end_cut),
                (ax - nx - dx * start_cut, ay - ny - dy * start_cut),
            ])
        for index, (x, y, node) in enumerate(path):
            if node or len(path) == 1 or 0 < index < len(path) - 1:
                radius = 0.73 if node else (0.61 if len(path) == 1 else 0.55)
                contours.append(octagon(x, y, radius))
    return contours


def u16(*values):
    return pack(f">{len(values)}H", *values)


def bounds(points):
    x, y = zip(*points)
    return min(x), min(y), max(x), max(y)


def glyf(character, paths):
    contours = [[(round(x * GRID_UNIT), round(y * GRID_UNIT)) for x, y in contour]
                for contour in outline(paths)]
    points = [point for contour in contours for point in contour]
    if not points:
        return b"", (0, 0, 0, 0), (200 if character == "\u202f" else 320), 0, 0

    x_min, _, x_max, _ = bounds(points)
    ink_width = x_max - x_min
    advance = 670 if character in "0123456789" else ink_width + 132
    shift = (advance - ink_width) // 2 - x_min
    points = [(x + shift, y) for x, y in points]
    box = bounds(points)

    instructions = u16(0)
    contour_ends = []
    count = 0
    for contour in contours:
        count += len(contour)
        contour_ends.append(count - 1)
    flags = bytes([0x41] + [1] * (count - 1))  # ON_CURVE and OVERLAP_SIMPLE
    previous_x = previous_y = 0
    deltas_x, deltas_y = [], []
    for x, y in points:
        deltas_x.append(x - previous_x)
        deltas_y.append(y - previous_y)
        previous_x, previous_y = x, y
    encoded = (pack(">5h", len(contours), *box) + u16(*contour_ends) + instructions + flags
               + pack(f">{count}h", *deltas_x) + pack(f">{count}h", *deltas_y))
    return encoded, box, advance, count, len(contours)


def cmap(characters):
    entries = [(ord(character), glyph_id) for glyph_id, character in enumerate(characters)
               if glyph_id] + [(0xFFFF, 0)]
    count = len(entries)
    shift = count.bit_length() - 1
    search_range = 2 << shift
    codepoints = u16(*(codepoint for codepoint, _ in entries))
    deltas = u16(*((glyph_id - codepoint) & 0xFFFF for codepoint, glyph_id in entries))
    subtable = (u16(4, 16 + count * 8, 0, count * 2, search_range, shift, count * 2 - search_range)
                + codepoints + u16(0) + codepoints + deltas + bytes(count * 2))
    return u16(0, 2) + pack(">HHIHHI", 0, 3, 20, 3, 1, 20) + subtable


def names():
    strings = {
        0: "Copyright 2026 Reppot / SINDARIS. All rights reserved.",
        1: "Chronum Display", 2: "Regular", 3: "Reppot:ChronumDisplay:1.000",
        4: "Chronum Display", 5: "Version 1.000", 6: "ChronumDisplay-Regular",
        8: "Reppot / SINDARIS", 13: "Proprietary. See the project LICENSE.",
    }
    records, storage = b"", b""
    for name_id, value in strings.items():
        encoded = value.encode("utf-16-be")
        records += u16(3, 1, 0x0409, name_id, len(encoded), len(storage))
        storage += encoded
    return u16(0, len(strings), 6 + len(records)) + records + storage


def tables(glyphs):
    characters = sorted(glyphs)
    outlines = [glyf(character, glyphs[character]) for character in characters]
    offsets, lengths = [0], []
    for encoded, *_ in outlines:
        lengths.append(encoded + bytes(-len(encoded) % 4))
        offsets.append(offsets[-1] + len(lengths[-1]))
    xmin = min(box[0] for _, box, *_ in outlines)
    ymin = min(box[1] for _, box, *_ in outlines)
    xmax = max(box[2] for _, box, *_ in outlines)
    ymax = max(box[3] for _, box, *_ in outlines)
    advances = [advance for _, _, advance, _, _ in outlines]
    max_points = max(points for _, _, _, points, _ in outlines)
    max_contours = max(contours for _, _, _, _, contours in outlines)
    min_rsb = min(advance - box[2] for _, box, advance, _, _ in outlines)
    head = pack(">IIIIHHqqhhhhHHhhh", 0x10000, 0x10000, 0, 0x5F0F3CF5, 0x803, 1000,
                3878640000, 3878640000, xmin, ymin, xmax, ymax, 0, 8, 2, 1, 0)
    hhea = pack(">IhhhH11hH", 0x10000, ASCENT, DESCENT, 0, max(advances), xmin, min_rsb,
                xmax, 1, 0, 0, 0, 0, 0, 0, 0, len(outlines))
    os2 = pack(">HhHHH11h10s4I4s3H3h2H2I2h3H", 4, round(sum(advances) / len(advances)),
               400, 5, 0, 650, 600, 0, 70, 650, 600, 0, 350, 54, 280, 0,
               bytes(10), (1 << 0) | (1 << 1) | (1 << 2) | (1 << 9) | (1 << 31),
               (1 << 1) | (1 << 5), 0, 0, b"CHRM", 0xC0, 32, ord(characters[-1]),
               ASCENT, DESCENT, 0, ASCENT, -DESCENT, 7, 0, 504, 720, 0, 32, 2)
    return {
        "OS/2": os2, "cmap": cmap(characters), "glyf": b"".join(lengths), "head": head,
        "hhea": hhea, "hmtx": b"".join(pack(">Hh", advance, box[0])
                                    for _, box, advance, _, _ in outlines),
        "loca": pack(f">{len(offsets)}I", *offsets),
        "maxp": pack(">I", 0x10000) + u16(len(outlines), max_points, max_contours, 0, 0, 1,
                                          0, 0, 0, 0, 0, 0, 0, 0),
        "name": names(), "post": pack(">Iihh5I", 0x30000, 0, -110, 55, 0, 0, 0, 0, 0),
    }


def base128(value):
    payload = [value & 0x7F]
    while value > 0x7F:
        value >>= 7
        payload.insert(0, 0x80 | (value & 0x7F))
    return bytes(payload)


def woff2(font_tables):
    # WOFF2 allows glyf and loca to use the untransformed TrueType encoding.
    directory = b""
    for tag, data in font_tables.items():
        flags = 0xFF if tag in {"glyf", "loca"} else 0x3F
        directory += bytes([flags]) + tag.encode("ascii") + base128(len(data))
    compressed = run(["node", "-e", """
        const fs = require('node:fs');
        const zlib = require('node:zlib');
        process.stdout.write(zlib.brotliCompressSync(fs.readFileSync(0), {
          params: {[zlib.constants.BROTLI_PARAM_QUALITY]: 11},
        }));
    """], input=b"".join(font_tables.values()), capture_output=True, check=True).stdout
    sfnt_size = 12 + 16 * len(font_tables) + sum(len(data) + (-len(data) % 4)
                                               for data in font_tables.values())
    length = 48 + len(directory) + len(compressed)
    padding = bytes(-length % 4)
    header = pack(">4sIIHHIIHHIIIII", b"wOF2", 0x10000, length + len(padding),
                  len(font_tables), 0, sfnt_size, len(compressed), 1, 0, 0, 0, 0, 0, 0)
    return header + directory + compressed + padding


def main():
    parser = argparse.ArgumentParser(description="Build the original Chronum Display WOFF2.")
    parser.add_argument("--check", action="store_true", help="Verify coverage and compare the committed font.")
    arguments = parser.parse_args()
    glyphs = glyph_routes()
    required = set()
    for line in (SOURCE / "coverage.txt").read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#"):
            continue
        first, _, last = line.partition("–")
        required.update(chr(value) for value in range(int(first, 16), int(last or first, 16) + 1))
    missing = required - glyphs.keys()
    if missing:
        raise SystemExit("Missing required characters: " + ", ".join(f"U+{ord(c):04X}" for c in sorted(missing)))
    output = woff2(tables(glyphs))
    if arguments.check:
        if output != DESTINATION.read_bytes():
            raise SystemExit("The committed WOFF2 differs from the generated bytes.")
    else:
        DESTINATION.parent.mkdir(parents=True, exist_ok=True)
        DESTINATION.write_bytes(output)
    print(f"Verified {len(required)} required codepoints. {len(glyphs) - 1} mapped characters, {len(output)} bytes.")


if __name__ == "__main__":
    main()
