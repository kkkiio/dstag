from io import BytesIO
from pathlib import Path
from subprocess import check_output
from xml.etree import ElementTree as ET

from PIL import Image

public = Path(__file__).resolve().parents[1] / "public"
ET.register_namespace("", "http://www.w3.org/2000/svg")
logo = ET.parse(public / "logo.svg").getroot()
plum = logo.find(".//{*}rect").get("fill")


def render(svg, size):
    png = check_output(
        ["rsvg-convert", "-w", str(size), "-h", str(size)],
        input=ET.tostring(svg),
    )
    return Image.open(BytesIO(png))


for name, size, padding in [
    ("icon-192", 192, 0),
    ("icon-512", 512, 0),
    ("apple-touch-icon", 180, 0),
    ("icon-maskable-512", 512, 64),
]:
    icon = Image.new("RGB", (size, size), plum)
    mark = render(logo, size - 2 * padding)
    icon.paste(mark, (padding, padding), mark)
    icon.save(public / f"{name}.png", optimize=True)

logo[0].set("stroke-width", "36")
for eye, x in zip(logo[2][1], (250, 330)):
    eye.attrib.update(x=str(x), width="36", rx="18")
logo.insert(0, ET.Element("rect", width="480", height="480", rx="100", fill=plum))
ET.indent(logo)
(public / "favicon.svg").write_text(ET.tostring(logo, encoding="unicode") + "\n")
sizes = [16, 32, 48]
render(logo, 192).save(public / "favicon.ico", sizes=[(s, s) for s in sizes])
