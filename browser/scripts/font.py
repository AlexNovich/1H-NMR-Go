"""Resolve the print font from the validated Matplotlib wheel."""
import json
from pathlib import Path
import matplotlib
from matplotlib.ft2font import FT2Font

root = Path(matplotlib.get_data_path()) / "fonts/ttf"
font = root / "DejaVuSans.ttf"
print(json.dumps({
    "font": str(font),
    "license": str(root / "LICENSE_DEJAVU"),
    "glyphs": sorted(FT2Font(str(font)).get_charmap()),
}))
