#!/usr/bin/env python3
"""Build the symbol font "AE Emoji" from symbols/noto and symbols/own.

App and website show emoji characters with this font instead of the system
emoji font, so the symbols look the same on every device and do not change
with Android updates. The font contains every SVG in symbols/noto
(emoji_u<codepoint>.svg) and every own symbol listed in symbols/symbols.json
(symbols/own/<key>.svg, code point in the Private Use Area).

Each glyph is stored twice:
  - as PNG bitmap (CBDT/CBLC tables) for Chrome, Android WebView and Edge,
  - as SVG (SVG table) for Firefox and Safari.

Output:
  www/fonts/ae-emoji.ttf          website
  app/public/fonts/ae-emoji.ttf   app
and the @font-face block (with unicode-range) between the markers
"ae-emoji:start" and "ae-emoji:end" in www/stylesheets/base.css and
app/src/styles.css.

Requirements: python3-fonttools, python3-pil, rsvg-convert (librsvg2-bin).

Usage (in the project folder):
    python3 deploy/build-symbols.py
"""
import io
import json
import pathlib
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import newTable
from fontTools.ttLib.tables.S_V_G_ import SVGDocument
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
SYM = ROOT / "symbols"
FAMILY = "AE Emoji"

# Bitmap strike: square image IMG x IMG, padded left and right to IMG_W
# (proportions as in Noto Color Emoji: 136 x 128 at 109 ppem).
IMG = 96
IMG_W = round(IMG * 136 / 128)
PPEM = round(IMG * 109 / 128)
ASC_PX = round(IMG * 101 / 128)
DESC_PX = ASC_PX - IMG             # negative
UPEM = 2048
UNIT = UPEM / PPEM                 # font units per bitmap pixel
ADVANCE = round(IMG_W * UNIT)
ASCENT = round(ASC_PX * UNIT)
DESCENT = round(DESC_PX * UNIT)

OUT_FONTS = [ROOT / "www" / "fonts" / "ae-emoji.ttf", ROOT / "app" / "public" / "fonts" / "ae-emoji.ttf"]
CSS_FILES = [(ROOT / "www" / "stylesheets" / "base.css", "../fonts/ae-emoji.ttf"),
             (ROOT / "app" / "src" / "styles.css", "/fonts/ae-emoji.ttf")]


def collect():
    """[(codepoint, svg path)] sorted by code point"""
    items = {}
    for p in sorted((SYM / "noto").glob("emoji_u*.svg")):
        m = re.fullmatch(r"emoji_u([0-9a-f]+)\.svg", p.name)
        if m:  # single code points only (no sequences, no flags)
            items[int(m.group(1), 16)] = p
    conf = json.loads((SYM / "symbols.json").read_text(encoding="utf-8"))
    for key, hexcp in conf.get("own", {}).items():
        p = SYM / "own" / f"{key}.svg"
        if not p.exists():
            sys.exit(f"missing: {p}")
        items[int(hexcp, 16)] = p
    own_files = {p.stem for p in (SYM / "own").glob("*.svg")}
    for key in sorted(own_files - set(conf.get("own", {}))):
        print(f"note: symbols/own/{key}.svg has no code point in symbols.json, skipped")
    return sorted(items.items())


def render_png(svg_path):
    with tempfile.NamedTemporaryFile(suffix=".png") as tmp:
        subprocess.run(["rsvg-convert", "-w", str(IMG), "-h", str(IMG), "-o", tmp.name, str(svg_path)],
                       check=True)
        src = Image.open(tmp.name).convert("RGBA")
    out = Image.new("RGBA", (IMG_W, IMG), (0, 0, 0, 0))
    out.paste(src, ((IMG_W - IMG) // 2, 0))
    # Palette with alpha keeps the files small; Noto symbols have few colours
    pal = out.quantize(colors=256, method=Image.Quantize.FASTOCTREE)
    buf = io.BytesIO()
    pal.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


SVG_NS = "http://www.w3.org/2000/svg"
XLINK_NS = "http://www.w3.org/1999/xlink"
NUM_RE = re.compile(r"-?\d+\.\d{3,}(?:[eE][-+]?\d+)?")


def _round(text):
    """Shorter numbers: two decimals are plenty on a 128 grid"""
    text = NUM_RE.sub(lambda m: f"{float(m.group(0)):.2f}".rstrip("0").rstrip("."), text)
    return re.sub(r"\s+", " ", text).strip()


def _clean(el):
    """Remove editor data (Illustrator, Affinity): elements and attributes
    outside the SVG and XLink namespaces, foreignObject, metadata"""
    for child in list(el):
        tag = child.tag if isinstance(child.tag, str) else ""
        ns = tag[1:].split("}")[0] if tag.startswith("{") else ""
        local = tag.split("}")[-1]
        if ns != SVG_NS or local in ("foreignObject", "metadata", "title", "desc"):
            el.remove(child)
            continue
        _clean(child)
        if local == "switch":
            # Illustrator: <switch><foreignObject/><g>…</g></switch> → children
            idx = list(el).index(child)
            el.remove(child)
            for k, sub in enumerate(list(child)):
                el.insert(idx + k, sub)
    for key in list(el.attrib):
        ns = key[1:].split("}")[0] if key.startswith("{") else ""
        if ns not in ("", XLINK_NS) and key != "{http://www.w3.org/XML/1998/namespace}space":
            del el.attrib[key]
        elif key in ("enable-background",):
            del el.attrib[key]
        else:
            el.attrib[key] = _round(el.attrib[key])


def svg_doc(svg_path, gid):
    """SVG document for the SVG table: content moved into the glyph's em box"""
    ET.register_namespace("", SVG_NS)
    ET.register_namespace("xlink", XLINK_NS)
    try:
        root = ET.fromstring(svg_path.read_bytes())
    except ET.ParseError as err:
        sys.exit(f"{svg_path}: {err}")
    vb = root.get("viewBox")
    x, y, w, h = map(float, vb.replace(",", " ").split()) if vb else (0, 0, 128, 128)
    style = root.get("style", "")
    style = ";".join(p for p in style.split(";") if p.strip() and "enable-background" not in p)
    _clean(root)
    s = IMG * UNIT / max(w, h)
    tx = (IMG_W - IMG) / 2 * UNIT - x * s
    ty = -ASCENT - y * s
    g = ET.Element(f"{{{SVG_NS}}}g", {"id": f"glyph{gid}", "transform": f"translate({tx:.2f} {ty:.2f}) scale({s:.5f})"})
    if style:
        g.set("style", style)
    for child in list(root):
        g.append(child)
    doc = ET.Element(f"{{{SVG_NS}}}svg")
    doc.append(g)
    text = ET.tostring(doc, encoding="unicode")
    if "xlink:" in text and "xmlns:xlink" not in text.split(">", 1)[0]:
        text = text.replace("<svg ", f'<svg xmlns:xlink="{XLINK_NS}" ', 1)
    return re.sub(r">\s+<", "><", text)


def bitmap_ttx(names, pngs, first_gid, last_gid):
    glyphs = []
    for name, png in zip(names, pngs):
        glyphs.append(
            f'<cbdt_bitmap_format_17 name="{name}"><SmallGlyphMetrics>'
            f'<height value="{IMG}"/><width value="{IMG_W}"/><BearingX value="0"/>'
            f'<BearingY value="{ASC_PX}"/><Advance value="{IMG_W}"/></SmallGlyphMetrics>'
            f"<rawimagedata>{png.hex()}</rawimagedata></cbdt_bitmap_format_17>")
    line = (f'<ascender value="{ASC_PX}"/><descender value="{DESC_PX}"/><widthMax value="{IMG_W}"/>'
            '<caretSlopeNumerator value="0"/><caretSlopeDenominator value="0"/><caretOffset value="0"/>'
            f'<minOriginSB value="0"/><minAdvanceSB value="0"/><maxBeforeBL value="{ASC_PX}"/>'
            f'<minAfterBL value="{DESC_PX}"/><pad1 value="0"/><pad2 value="0"/>')
    locs = "".join(f'<glyphLoc name="{n}"/>' for n in names)
    return (
        '<?xml version="1.0" encoding="UTF-8"?><ttFont>'
        '<CBLC><header version="3.0"/><strike index="0"><bitmapSizeTable>'
        f'<sbitLineMetrics direction="hori">{line}</sbitLineMetrics>'
        f'<sbitLineMetrics direction="vert">{line}</sbitLineMetrics>'
        f'<colorRef value="0"/><startGlyphIndex value="{first_gid}"/><endGlyphIndex value="{last_gid}"/>'
        f'<ppemX value="{PPEM}"/><ppemY value="{PPEM}"/><bitDepth value="32"/><flags value="1"/>'
        '</bitmapSizeTable>'
        f'<eblc_index_sub_table_1 imageFormat="17" firstGlyphIndex="{first_gid}" lastGlyphIndex="{last_gid}">'
        f"{locs}</eblc_index_sub_table_1></strike></CBLC>"
        '<CBDT><header version="3.0"/><strikedata index="0">' + "".join(glyphs) +
        "</strikedata></CBDT></ttFont>")


def unicode_range(cps):
    """Code points as compact unicode-range list"""
    out, start, prev = [], None, None
    for cp in cps:
        if start is None:
            start = prev = cp
        elif cp == prev + 1:
            prev = cp
        else:
            out.append((start, prev))
            start = prev = cp
    if start is not None:
        out.append((start, prev))
    return ", ".join(f"U+{a:X}" if a == b else f"U+{a:X}-{b:X}" for a, b in out)


def write_css(cps):
    for css, url in CSS_FILES:
        text = css.read_text(encoding="utf-8")
        block = ("/* ae-emoji:start (generated by deploy/build-symbols.py, do not edit) */\n"
                 "@font-face {\n"
                 f'  font-family: "{FAMILY}";\n'
                 f'  src: url("{url}") format("truetype");\n'
                 "  font-display: block;\n"
                 f"  unicode-range: {unicode_range(cps)};\n"
                 "}\n"
                 "/* ae-emoji:end */")
        new, n = re.subn(r"/\* ae-emoji:start.*?/\* ae-emoji:end \*/", lambda _m: block, text, flags=re.S)
        if n == 0:
            sys.exit(f"markers ae-emoji:start / ae-emoji:end missing in {css}")
        if new != text:
            css.write_text(new, encoding="utf-8")


def main():
    items = collect()
    if not items:
        sys.exit("no symbols found")
    cps = [cp for cp, _ in items]
    names = [f"u{cp:04X}" for cp in cps]
    order = [".notdef"] + names
    gid = {n: i for i, n in enumerate(order)}

    fb = FontBuilder(UPEM, isTTF=True)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap(dict(zip(cps, names)))
    empty = TTGlyphPen(None).glyph()
    fb.setupGlyf({n: empty for n in order})
    fb.setupHorizontalMetrics({n: (ADVANCE, 0) for n in order})
    fb.setupHorizontalHeader(ascent=ASCENT, descent=DESCENT)
    fb.setupNameTable({"familyName": FAMILY, "styleName": "Regular",
                       "copyright": "Noto Emoji: Copyright Google Inc., Apache License 2.0. "
                                    "Own symbols: see symbols/README.md"})
    fb.setupOS2(sTypoAscender=ASCENT, sTypoDescender=DESCENT, sTypoLineGap=0,
                usWinAscent=ASCENT, usWinDescent=-DESCENT)
    fb.setupPost()

    pngs = [render_png(p) for _, p in items]
    with tempfile.NamedTemporaryFile("w", suffix=".ttx", encoding="utf-8") as tmp:
        tmp.write(bitmap_ttx(names, pngs, gid[names[0]], gid[names[-1]]))
        tmp.flush()
        fb.font.importXML(tmp.name)

    svg = newTable("SVG ")
    svg.docList = [SVGDocument(svg_doc(p, gid[n]), gid[n], gid[n], compressed=True)
                   for n, (_, p) in zip(names, items)]
    fb.font["SVG "] = svg

    for out in OUT_FONTS:
        out.parent.mkdir(parents=True, exist_ok=True)
        fb.font.save(str(out))
    write_css(cps)
    size = OUT_FONTS[0].stat().st_size
    print(f"{len(items)} symbols, font {size // 1024} KB -> " + ", ".join(str(o.relative_to(ROOT)) for o in OUT_FONTS))
    return 0


if __name__ == "__main__":
    sys.exit(main())
