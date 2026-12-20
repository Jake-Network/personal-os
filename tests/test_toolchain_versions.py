"""CI installs from .python-version and frontend/.node-version; the Docker images pin their own tags. Keep them equal."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _image_tags(image: str) -> set[str]:
    tags = set()
    for dockerfile in ROOT.glob("docker/**/Dockerfile"):
        tags |= set(re.findall(rf"^FROM {image}:(\d+\.\d+\.\d+)", dockerfile.read_text(), re.MULTILINE))
    return tags


def test_python_images_match_python_version():
    assert _image_tags("python") == {(ROOT / ".python-version").read_text().strip()}


def test_node_images_match_node_version():
    assert _image_tags("node") == {(ROOT / "frontend" / ".node-version").read_text().strip()}
