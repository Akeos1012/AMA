"""In-memory retry backoff for background sweep workers.

A record that keeps failing (for example an expired attempt whose quiz was
deleted) is skipped for a growing delay instead of being retried on every
sweep, so it can neither flood the logs nor crowd healthy records out of the
batch. State is per process and resets on restart, which is fine: a restart
just gives every record one fresh attempt.
"""

import threading
import time
from typing import Callable


class FailureBackoff:
    def __init__(
        self,
        base_delay: float = 30.0,
        max_delay: float = 3600.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._base_delay = base_delay
        self._max_delay = max_delay
        self._clock = clock
        self._failures: dict[str, int] = {}
        self._retry_at: dict[str, float] = {}
        self._lock = threading.Lock()

    def blocked_keys(self) -> set[str]:
        """Keys still waiting for their next retry."""
        now = self._clock()
        with self._lock:
            return {key for key, retry_at in self._retry_at.items() if retry_at > now}

    def record_failure(self, key: str) -> tuple[int, float]:
        """Count a failure; return (failure count, seconds until next retry)."""
        with self._lock:
            count = self._failures.get(key, 0) + 1
            self._failures[key] = count
            delay = min(self._max_delay, self._base_delay * (2 ** (count - 1)))
            self._retry_at[key] = self._clock() + delay
            return count, delay

    def record_success(self, key: str) -> None:
        with self._lock:
            self._failures.pop(key, None)
            self._retry_at.pop(key, None)

    def failure_count(self, key: str) -> int:
        with self._lock:
            return self._failures.get(key, 0)
