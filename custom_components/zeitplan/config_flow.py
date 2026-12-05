from __future__ import annotations

import voluptuous as vol
from homeassistant import config_entries
from homeassistant.helpers import selector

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

    @staticmethod
    def async_get_options_flow(config_entry):
        return ZeitplanOptionsFlow(config_entry)


class ZeitplanOptionsFlow(config_entries.OptionsFlow):
    """Configure the default entity allow-list."""

    def __init__(self, config_entry):
        self.config_entry = config_entry

    async def async_step_init(self, user_input=None):
        if user_input is not None:
            entities = user_input.get("predefined_entities", [])
            return self.async_create_entry(
                title="Entitätsauswahl",
                data={"predefined_entities": entities},
            )

        current = self.config_entry.options.get("predefined_entities", [])
        schema = vol.Schema({
            vol.Optional(
                "predefined_entities",
                default=current,
            ): selector.EntitySelector(
                selector.EntitySelectorConfig(multiple=True)
            ),
        })
        return self.async_show_form(
            step_id="init",
            data_schema=schema,
            description_placeholders={
                "hint": "Diese Entitäten werden standardmäßig angeboten. Weitere Entitäten sind im Editor über Erweitert erreichbar."
            },
        )
