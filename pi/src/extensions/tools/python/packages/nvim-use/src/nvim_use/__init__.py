"""Use native pynvim and LSP with local Neovim instances from Pi."""

from ._discovery import InstanceInfo, instances
from ._lsp import LspError
from ._session import _configure_worker as _configure_worker
from ._session import current, instance

__all__ = ["InstanceInfo", "LspError", "current", "instance", "instances"]
