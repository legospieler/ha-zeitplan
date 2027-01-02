"""Shared execution dispatcher for ZeitPlan automations."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Awaitable, Callable


@dataclass(frozen=True, slots=True)
class DispatchResult:
    automation_id: str
    trigger_id: str
    status: str
    message: str = ""


class AutomationDispatcher:
    """Serialize automation runs and apply cooldown/cooperative-abort controls."""

    def __init__(
        self, *, resolve_automation: Callable[[str], Any | None],
        evaluate_conditions: Callable[[Any, datetime], Awaitable[tuple[bool, str]]],
        execute_actions: Callable[[Any, str, datetime, dict[str, Any]], Awaitable[bool | None]],
        log: Callable[[str, str, str, datetime], Awaitable[None]],
        max_concurrent: int = 1, monotonic: Callable[[], float] | None = None,
        execution_limits: dict[str, dict[str, Any]] | None = None,
        persist_execution_limits: Callable[[], Awaitable[None]] | None = None,
        update_limit_log: Callable[[str, str, datetime, int], Awaitable[None]] | None = None,
    ) -> None:
        if type(max_concurrent) is not int or max_concurrent < 1:
            raise ValueError("max_concurrent must be a positive integer")
        self._resolve_automation = resolve_automation
        self._evaluate_conditions = evaluate_conditions
        self._execute_actions = execute_actions
        self._log = log
        self._semaphore = asyncio.Semaphore(max_concurrent)
        self._active: set[str] = set()
        self._abort_events: dict[str, asyncio.Event] = {}
        self._cooldowns: dict[str, float] = {}
        self._monotonic = monotonic
        self._execution_limits = execution_limits if execution_limits is not None else {}
        self._persist_execution_limits = persist_execution_limits
        self._update_limit_log = update_limit_log
        self._stopped = False

    def _now(self) -> float:
        return self._monotonic() if self._monotonic is not None else asyncio.get_running_loop().time()

    @property
    def active_automation_ids(self) -> frozenset[str]:
        return frozenset(self._active)

    @property
    def stopped(self) -> bool:
        return self._stopped

    def reset_cooldown(self, automation_id: str | None = None) -> None:
        """Reset one automation cooldown, or all cooldowns."""
        if automation_id is None:
            self._cooldowns.clear()
        else:
            self._cooldowns.pop(automation_id, None)

    @staticmethod
    def _period_key(when: datetime, period: str) -> str:
        if period == 'minute':
            return when.strftime('%Y-%m-%dT%H:%M')
        if period == 'hour':
            return when.strftime('%Y-%m-%dT%H')
        if period == 'day':
            return when.strftime('%Y-%m-%d')
        return when.strftime('%Y-%m')

    def abort(self, automation_id: str) -> bool:
        """Request cooperative abort; returns false if no run is active."""
        event = self._abort_events.get(automation_id)
        if event is None:
            return False
        event.set()
        return True

    async def async_dispatch(self, automation_id: str, trigger_id: str,
                             triggered_at: datetime,
                             payload: dict[str, Any] | None = None) -> DispatchResult:
        if self._stopped:
            return DispatchResult(automation_id, trigger_id, "stopped", "Dispatcher stopped")
        if not isinstance(automation_id, str) or not automation_id:
            raise ValueError("automation_id is required")
        if not isinstance(trigger_id, str) or not trigger_id:
            raise ValueError("trigger_id is required")
        if not isinstance(triggered_at, datetime):
            raise TypeError("triggered_at must be a datetime")
        if automation_id in self._active:
            await self._log(automation_id, "skipped", "Duplicate trigger ignored while active", triggered_at)
            return DispatchResult(automation_id, trigger_id, "skipped", "Automation is already active")

        abort_event = asyncio.Event()
        self._abort_events[automation_id] = abort_event
        self._active.add(automation_id)
        try:
            async with self._semaphore:
                if self._stopped:
                    return DispatchResult(automation_id, trigger_id, "stopped", "Dispatcher stopped")
                if abort_event.is_set():
                    await self._log(automation_id, "aborted", "Execution aborted before start", triggered_at)
                    return DispatchResult(automation_id, trigger_id, "aborted", "Execution aborted")
                automation = self._resolve_automation(automation_id)
                if automation is None:
                    message = "Automation no longer exists"
                    await self._log(automation_id, "skipped", message, triggered_at)
                    return DispatchResult(automation_id, trigger_id, "skipped", message)
                if not automation.enabled:
                    message = "Automation is disabled"
                    await self._log(automation_id, "skipped", message, triggered_at)
                    return DispatchResult(automation_id, trigger_id, "skipped", message)
                if not any(item.id == trigger_id for item in automation.triggers):
                    message = "Trigger does not belong to this automation"
                    await self._log(automation_id, "skipped", message, triggered_at)
                    return DispatchResult(automation_id, trigger_id, "skipped", message)
                remaining = self._cooldowns.get(automation_id, 0.0) - self._now()
                if remaining > 0:
                    message = f"Cooldown active for {remaining:.1f} more seconds"
                    await self._log(automation_id, "skipped", message, triggered_at)
                    return DispatchResult(automation_id, trigger_id, "cooldown", message)
                conditions_match, reason = await self._evaluate_conditions(automation, triggered_at)
                if abort_event.is_set():
                    await self._log(automation_id, "aborted", "Execution aborted during condition evaluation", triggered_at)
                    return DispatchResult(automation_id, trigger_id, "aborted", "Execution aborted")
                if not conditions_match:
                    message = f"Condition not met: {reason}"
                    await self._log(automation_id, "skipped", message, triggered_at)
                    return DispatchResult(automation_id, trigger_id, "skipped", message)
                latest = self._resolve_automation(automation_id)
                if latest is None:
                    message = "Automation was deleted while conditions were evaluated"
                    await self._log(automation_id, "skipped", message, triggered_at)
                    return DispatchResult(automation_id, trigger_id, "skipped", message)
                if latest != automation:
                    message = "Automation changed while conditions were evaluated"
                    await self._log(automation_id, "skipped", message, triggered_at)
                    return DispatchResult(automation_id, trigger_id, "skipped", message)
                execution = getattr(latest, 'execution', {}) or {}
                time_window = execution.get('time_window')
                if time_window:
                    current_time = triggered_at.time().replace(tzinfo=None)
                    start_time = datetime.strptime(time_window['start'], '%H:%M').time()
                    end_time = datetime.strptime(time_window['end'], '%H:%M').time()
                    inside_window = (
                        start_time <= current_time < end_time
                        if start_time < end_time
                        else current_time >= start_time or current_time < end_time
                    )
                    if not inside_window:
                        message = f"Outside execution time window ({time_window['start']}–{time_window['end']})"
                        await self._log(automation_id, "skipped", message, triggered_at)
                        return DispatchResult(automation_id, trigger_id, "time_window", message)
                max_runs = execution.get('max_runs')
                period = execution.get('period')
                if max_runs is not None:
                    period_key = self._period_key(triggered_at, period)
                    usage = self._execution_limits.get(automation_id, {})
                    used = usage.get('count', 0) if usage.get('period_key') == period_key else 0
                    if used >= max_runs:
                        message = f"Execution limit reached ({max_runs} per {period})"
                        if self._update_limit_log is not None:
                            await self._update_limit_log(automation_id, message, triggered_at, used)
                        else:
                            await self._log(automation_id, "skipped", message, triggered_at)
                        return DispatchResult(automation_id, trigger_id, "limit", message)
                    self._execution_limits[automation_id] = {"period_key": period_key, "count": used + 1}
                    if self._persist_execution_limits is not None:
                        await self._persist_execution_limits()
                run_payload = dict(payload or {})
                run_payload["_abort_event"] = abort_event
                executed = await self._execute_actions(latest, trigger_id, triggered_at, run_payload)
                if abort_event.is_set():
                    await self._log(automation_id, "aborted", "Execution stopped cooperatively; completed service calls were not rolled back", triggered_at)
                    return DispatchResult(automation_id, trigger_id, "aborted", "Execution aborted")
                if executed is False:
                    return DispatchResult(automation_id, trigger_id, "skipped", "No action was executed")
                cooldown = float(getattr(latest, "execution", {}).get("cooldown_seconds", 0))
                if cooldown:
                    self._cooldowns[automation_id] = self._now() + cooldown
                return DispatchResult(automation_id, trigger_id, "executed")
        finally:
            self._active.discard(automation_id)
            self._abort_events.pop(automation_id, None)

    def stop(self) -> None:
        """Reject new work and request cooperative abort of active runs."""
        self._stopped = True
        for event in self._abort_events.values():
            event.set()
