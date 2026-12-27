"""White-label brand colours: the five dynamic colours every school portal themes from.

Defaults are the platform defaults for a new school (and for a school with no branding
row yet); a school's own row overrides them. Super Admin edits a school's colours on the
platform API, the school edits its own with settings.manage. There is no separate
platform-default table: changing the defaults here changes new schools only.
"""

import re
from typing import Annotated

from pydantic import AfterValidator

HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

DEFAULT_PRIMARY_COLOR = "#1E40AF"
DEFAULT_GRADIENT_COLOR = "#3B82F6"
DEFAULT_BACKGROUND_COLOR = "#EFF6FF"
DEFAULT_SUCCESS_COLOR = "#10B981"
DEFAULT_WARNING_COLOR = "#F59E0B"

# field name -> default, in display order
BRAND_COLOR_DEFAULTS: dict[str, str] = {
    "primary_color": DEFAULT_PRIMARY_COLOR,
    "gradient_color": DEFAULT_GRADIENT_COLOR,
    "background_color": DEFAULT_BACKGROUND_COLOR,
    "success_color": DEFAULT_SUCCESS_COLOR,
    "warning_color": DEFAULT_WARNING_COLOR,
}


def _color(v: str) -> str:
    if not HEX_COLOR_RE.fullmatch(v):
        raise ValueError("colour must look like #1E40AF")
    return v


Color = Annotated[str, AfterValidator(_color)]
