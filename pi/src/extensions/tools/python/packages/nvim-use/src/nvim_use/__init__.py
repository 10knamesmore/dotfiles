"""Use native pynvim and LSP with the Neovim instance paired to Pi."""

from ._lsp import LspError
from ._session import _configure_worker as _configure_worker
from ._session import current

__all__ = ["LspError", "current"]
