"""Fail CI when importing ZeitPlan emits Home Assistant deprecation warnings.

Run this script in an environment with the target Home Assistant Core version
installed. The warning filter is scoped to ZeitPlan so third-party warnings do
not hide integration-owned API usage.
"""
from __future__ import annotations

import importlib
import warnings


MODULES = (
    "custom_components.zeitplan",
    "custom_components.zeitplan.access_control",
    "custom_components.zeitplan.armed_periods",
    "custom_components.zeitplan.automation",
    "custom_components.zeitplan.calendar",
    "custom_components.zeitplan.calendar_cache",
    "custom_components.zeitplan.config_flow",
    "custom_components.zeitplan.const",
    "custom_components.zeitplan.dispatcher",
    "custom_components.zeitplan.event_triggers",
    "custom_components.zeitplan.history",
    "custom_components.zeitplan.model",
    "custom_components.zeitplan.performance",
    "custom_components.zeitplan.scheduler",
    "custom_components.zeitplan.season_days",
    "custom_components.zeitplan.security",
    "custom_components.zeitplan.switch",
)


def main() -> None:
    """Import every integration module with deprecations promoted to errors."""
    warnings.filterwarnings(
        "error",
        category=DeprecationWarning,
        module=r"^custom_components\.zeitplan(?:\.|$)",
    )
    warnings.filterwarnings(
        "error",
        category=PendingDeprecationWarning,
        module=r"^custom_components\.zeitplan(?:\.|$)",
    )

    for module in MODULES:
        importlib.import_module(module)
        print(f"Deprecation check passed: {module}")


if __name__ == "__main__":
    main()
