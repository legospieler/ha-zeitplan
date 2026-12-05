from __future__ import annotations

import voluptuous as vol
from homeassistant import config_entries

from .const import DOMAIN


class ZeitplanConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    """Handle a config flow for Zeitplan."""

    VERSION = 1

    async def async_step_user(self, user_input=None):
        """Set up the integration from the UI."""
        if self._async_current_entries():
            return self.async_abort(reason="already_configured")

        if user_input is not None:
            return self.async_create_entry(title="Zeitplan", data={})

        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema({}),
        )
