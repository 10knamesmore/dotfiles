"""Report the dispatch boundary separately from application state."""

from contextlib import contextmanager
from dataclasses import dataclass
from typing import Literal


@dataclass(frozen=True)
class Receipt:
    operation: str
    pid: int
    window_id: int
    foreground: bool
    status: Literal[
        "pre_dispatch_refusal", "dispatched_unverified", "indeterminate", "verified"
    ]
    steps: tuple[tuple[str, int], ...]
    pending: str | None
    events: int
    observed: int | float | tuple[int, int] | None

    @property
    def retry_safe(self):
        return self.status == "pre_dispatch_refusal"


class _Record:
    def __init__(self, route):
        self._route = route
        self.steps = []
        self.pending = None
        self.observed = None
        self.verified = False

    def post(self, step, send, *args):
        before = self._route.posted
        try:
            self.dispatch(step, send, *args)
        except BaseException:
            if self._route.posted == before:
                self.pending = None
            raise

    def dispatch(self, step, send, *args):
        # AX can time out after the app has already handled a request.
        self.pending = step
        send(*args)
        if self.steps and self.steps[-1][0] == step:
            self.steps[-1] = (step, self.steps[-1][1] + 1)
        else:
            self.steps.append((step, 1))
        self.pending = None

    def confirm(self, observed=None):
        self.observed = observed
        self.verified = True


@contextmanager
def action(target, operation):
    window = target.window
    record = _Record(target._route)
    start = target._route.posted
    error = None
    try:
        yield record
    except BaseException as exc:
        error = exc
        raise
    finally:
        events = target._route.posted - start
        if error is None:
            status = "verified" if record.verified else "dispatched_unverified"
        elif events or record.steps or record.pending:
            status = "indeterminate"
        else:
            status = "pre_dispatch_refusal"
            record.pending = None
        record.receipt = Receipt(
            operation,
            window.pid,
            window.id,
            target.foreground,
            status,
            tuple(record.steps),
            record.pending,
            events,
            record.observed,
        )
        window._session.last_receipt = record.receipt
        if error is not None:
            error.receipt = record.receipt
            error.add_note(
                f"{record.receipt!r}; retry_safe={record.receipt.retry_safe}"
            )
