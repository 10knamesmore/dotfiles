"""Screen regions in terminal grid coordinates."""

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class Rect:
    x: int
    y: int
    width: int
    height: int

    def __post_init__(self) -> None:
        if self.x < 0 or self.y < 0 or self.width <= 0 or self.height <= 0:
            raise ValueError(
                "Rect requires nonnegative coordinates and positive dimensions"
            )

    def as_dict(self) -> dict[str, int]:
        return {"x": self.x, "y": self.y, "width": self.width, "height": self.height}


RectInput = Rect | dict[str, int] | tuple[int, int, int, int] | list[int]


def rectangle(value: RectInput | None) -> dict[str, int] | None:
    if value is None:
        return None
    if isinstance(value, Rect):
        return value.as_dict()
    if isinstance(value, dict):
        return Rect(**value).as_dict()
    return Rect(*value).as_dict()


def project_region(
    screen: dict[str, Any], rect: dict[str, int] | None
) -> tuple[int, int, int, int]:
    cols, rows = screen["full_size"]["cols"], screen["full_size"]["rows"]
    requested = rect or {"x": 0, "y": 0, "width": cols, "height": rows}
    x, y = min(requested["x"], cols), min(requested["y"], rows)
    width = min(requested["width"], cols - x)
    height = min(requested["height"], rows - y)
    screen["rect"] = {
        "requested": requested,
        "effective": {"x": x, "y": y, "width": width, "height": height},
    }
    cursor = screen["cursor"]
    inside = x <= cursor["x"] < x + width and y <= cursor["y"] < y + height
    cursor.update(
        inside_rect=inside,
        relative_x=cursor["x"] - x if inside else None,
        relative_y=cursor["y"] - y if inside else None,
    )
    return x, y, width, height
