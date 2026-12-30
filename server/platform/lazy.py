from collections.abc import Callable
from typing import Any


class _LazyModule:
    def __init__(self, loader: Callable[[], Any]):
        self._loader = loader
        self._module = None

    def __getattr__(self, name: str) -> Any:
        if self._module is None:
            self._module = self._loader()
        return getattr(self._module, name)


class _LazyCallable:
    def __init__(self, module: _LazyModule, name: str):
        self._module = module
        self._name = name

    def __call__(self, *args, **kwargs):
        return getattr(self._module, self._name)(*args, **kwargs)
