"""Record the worker's direct dependencies after dots sync prepares the environment."""

import json
import platform
import sys
import tomllib
from importlib import metadata
from pathlib import Path

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name


def main() -> None:
    with Path(__file__).with_name("pyproject.toml").open("rb") as file:
        config = tomllib.load(file)
    descriptions = {
        canonicalize_name(name): description
        for name, description in config["tool"]
        .get("python-repl", {})
        .get("descriptions", {})
        .items()
    }
    packages = []
    for requirement in map(Requirement, config["project"]["dependencies"]):
        if requirement.marker and not requirement.marker.evaluate():
            continue
        name = canonicalize_name(requirement.name)
        package = {"name": name, "version": metadata.version(name)}
        if name in descriptions:
            package["description"] = descriptions[name]
        packages.append(package)
    environment = {
        "executable": sys.executable,
        "version": platform.python_version(),
        "packages": packages,
    }
    manifest = (
        Path(__file__).resolve().parents[5] / ".gen" / "pi" / "python-environment.json"
    )
    manifest.parent.mkdir(parents=True, exist_ok=True)
    temporary = manifest.with_suffix(".json.tmp")
    temporary.write_text(
        json.dumps(environment, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    temporary.replace(manifest)
    print(
        f"Python {environment['version']}: wrote {len(packages)} installed packages to {manifest}"
    )


if __name__ == "__main__":
    main()
