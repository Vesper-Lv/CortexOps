import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_only_http_transport_invokes_curl_directly():
    offenders = []
    for path in sorted((ROOT / "scripts/lib").glob("*.py")):
        if path.name == "http_transport.py":
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and node.value == "curl":
                offenders.append(f"{path.relative_to(ROOT)}:{node.lineno}")
    assert not offenders, f"Direct curl calls outside http_transport.py: {offenders}"


def test_atomic_write_has_single_definition():
    defs = []
    for path in sorted((ROOT / "scripts").rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.FunctionDef) and node.name == "atomic_write":
                defs.append(str(path.relative_to(ROOT)))
    assert defs == ["scripts/lib/daily_sources.py"], f"Unexpected atomic_write definitions: {defs}"
