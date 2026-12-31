import json
import re
import unittest
from pathlib import Path


JS = Path(__file__).parents[1] / "custom_components" / "zeitplan" / "www" / "zeitplan-card.js"


class FrontendContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = JS.read_text(encoding="utf-8")


    def test_automation_has_separate_multi_select_target_and_action_steps(self):
        editor = self.source.split("  openEventEditor(item=null,preset=null)", 1)[1].split(
            "  targetActionsPreset(entityId", 1
        )[0]
        self.assertIn("automation.step_targets", editor)
        self.assertIn("automation.step_actions", editor)
        self.assertIn("actionSection.before(targetSelectionSection)", editor)
        self.assertIn('<details class="zp-target-selection-room">', editor)
        self.assertNotIn("data-target-room", editor)
        self.assertIn("data-target-entity", editor)
        self.assertIn("data-target-label", editor)
        self.assertIn("this.targetActions(item.id).length>0", editor)
        self.assertIn("addSelectedTarget('entity'", editor)
        self.assertIn("addSelectedTarget('label'", editor)
        self.assertIn("refreshTargetSelection()", editor)
        self.assertIn("this.bindActionStepRows(dialog", editor)
        self.assertNotIn("event-add-action", editor)
        self.assertIn("excluded_entity_ids", editor)

    def test_presence_trigger_hides_device_trigger_settings_step(self):
        editor = self.source.split("  openEventEditor(item=null,preset=null)", 1)[1].split(
            "  targetActionsPreset(entityId", 1
        )[0]
        self.assertIn("if(triggerConfigSection)triggerConfigSection.hidden=presenceSelection", editor)
        self.assertIn("const triggerSelectionTree=dialog.querySelector('#event-trigger-selection-tree');if(triggerSelectionTree)triggerSelectionTree.hidden=presenceSelection", editor)
        self.assertIn(":host .zp-target-selection-tree[hidden]{display:none!important}", self.source)
        self.assertIn("const deviceTriggerWizard=trigger.type!=='presence'", editor)
        self.assertIn("if(deviceTriggerWizard)", editor)
        self.assertIn('const ids=isPresenceTrigger?[]:[...selectedEntityValues]', self.source)
        self.assertIn('const isPresenceTrigger=type.value', self.source)

    def test_schedule_filters_include_home_assistant_labels(self):
        integration = (JS.parents[1] / "__init__.py").read_text(encoding="utf-8")
        self.assertIn("this._labelFilter=defaults.label||'*'", self.source)
        self.assertIn("['label','_labelFilter']", self.source)
        self.assertIn("entity_labels", integration)
        self.assertIn('"labels": [', integration)
        self.assertIn('scope.get("allow_label_targets", False)', integration)
        self.assertIn('item["label_id"] in scope.get("labels", [])', integration)
        self.assertIn("label=this._labelFilter||'*'", self.source)

    def test_group_control_can_filter_and_add_entities_by_label(self):
        self.assertIn('id="group-label"', self.source)
        self.assertIn("'group-label'", self.source)
        self.assertIn("(item.labels||[]).includes(label)", self.source)
        self.assertIn("this.t('access.add_all_filtered')", self.source)

    def test_label_registry_cache_avoids_deprecated_device_mapping_access(self):
        integration = (JS.parents[1] / "__init__.py").read_text(encoding="utf-8")
        self.assertIn("device_registry.async_entries_for_config_entry", integration)
        self.assertNotIn("devices.devices.values()", integration)
        self.assertNotIn("devices.devices.get(", integration)
        self.assertIn("EVENT_LABEL_REGISTRY_UPDATED", integration)
        self.assertIn("EVENT_ENTITY_REGISTRY_UPDATED", integration)
        self.assertIn("EVENT_DEVICE_REGISTRY_UPDATED", integration)
        self.assertIn("EVENT_AREA_REGISTRY_UPDATED", integration)
        self.assertIn('if cache.get("value") is None:', integration)
        self.assertIn('cache["value"] = None', integration)

    def test_schedule_editor_exposes_only_repeat_and_once_modes(self):
        editor = self.source.split("  openEditor(existing) {", 1)[1].split("  targetEditor(t)", 1)[0]
        self.assertIn('name="repeat" value="weekly"', editor)
        self.assertIn('name="repeat" value="once"', editor)
        self.assertNotIn('name="repeat" value="annual"', editor)
        self.assertIn("this.t('editor.execution_mode')", editor)
        self.assertLess(editor.index('name="repeat" value="weekly"'), editor.index("this.t('automation.step_actions')"))
        self.assertIn('id="onceDate"', editor)
        self.assertIn("const days=s.weekdays||[0,1,2,3,4,5,6]", editor)
        self.assertIn("d.querySelector('#onceDateField').hidden=!once", editor)
        model = (JS.parents[1] / "model.py").read_text(encoding="utf-8")
        scheduler = (JS.parents[1] / "scheduler.py").read_text(encoding="utf-8")
        self.assertIn('("weekly", "once", "annual")', model)
        self.assertIn('date(2024, month, day)', model)
        self.assertIn('date(day.year, month, month_day)', scheduler)
        self.assertIn('season_day_date(season_day, day.year', scheduler)

    def test_schedule_editor_supports_label_targets(self):
        integration = (JS.parents[1] / "__init__.py").read_text(encoding="utf-8")
        self.assertIn('class="target-kind"', self.source)
        self.assertIn('class="label-pick"', self.source)
        self.assertIn("row.dataset.labelId", self.source)
        self.assertIn("label_actions", self.source)
        self.assertIn("entity_overrides", self.source)
        self.assertIn("this.readLabelEntityOverrides(row)", self.source)
        self.assertIn('target.get("label_id")', integration)
        self.assertIn("homeassistant.turn_on", integration)
        self.assertIn("homeassistant.turn_off", integration)
        self.assertIn("matching_ids", integration)
        self.assertIn("EVENT_LABEL_REGISTRY_UPDATED", integration)

    def test_label_actions_are_selected_per_entity_domain_with_none_and_custom_service(self):
        self.assertIn("renderLabelActions(row)", self.source)
        self.assertIn("target.no_action", self.source)
        self.assertIn("renderLabelActionEditor(panel.querySelector('.label-action-editor')", self.source)
        self.assertIn("readLabelActionEditor(panel.querySelector('.label-action-editor')", self.source)
        self.assertIn("result[panel.dataset.domain]=action||{action:'none'}", self.source)
        self.assertIn("entity_labels", self.source)
        self.assertIn('class="label-details"', self.source)
        self.assertIn("this.targetActions(entityId)", self.source)
        self.assertNotIn("label-custom-json", self.source)
        self.assertNotIn("label-entity-service", self.source)
        model = (JS.parents[1] / "model.py").read_text(encoding="utf-8")
        self.assertIn('clean_target["label_actions"] = clean_label_actions', model)
        self.assertIn('action.get("action") == "none"', model)

    def test_label_actions_respect_full_access_when_role_restrictions_are_disabled(self):
        access = (JS.parents[1] / "access_control.py").read_text(encoding="utf-8")
        self.assertIn('if not roles_enabled:', access)
        self.assertIn('"unrestricted": True', access)
        self.assertIn("access_profile?.unrestricted", self.source)

    def test_label_action_history_records_each_entity_and_outcome(self):
        integration = (JS.parents[1] / "__init__.py").read_text(encoding="utf-8")
        self.assertIn("entity_id=None, label_id=None", integration)
        self.assertIn('entry["entity_id"] = entity_id', integration)
        self.assertIn('entry["label_id"] = label_id', integration)
        self.assertIn('entity_ids.add(entity_id)', integration)
        for status in ('"executed"', '"skipped"', '"error"'):
            self.assertIn(status, integration)
        self.assertIn('label_id=target.get("label_id")', integration)

    def test_label_targets_require_explicit_role_label_grants(self):
        access = (JS.parents[1] / "access_control.py").read_text(encoding="utf-8")
        integration = (JS.parents[1] / "__init__.py").read_text(encoding="utf-8")
        save = integration.split('async def ws_save', 1)[1].split('async def ws_delete', 1)[0]
        self.assertIn('target.get("label_id")', access)
        self.assertIn('scope.get("allow_label_targets", False)', access)
        self.assertIn('label_id in scope.get("labels", [])', access)
        self.assertNotIn("not is_admin(connection)", save)
        self.assertIn("höchstens 500 aktive Entitäten", integration)

    def test_all_seven_lovelace_cards_are_registered(self):
        expected = {
            "zeitplan-roles-card", "zeitplan-groups-card", "zeitplan-season-card",
            "zeitplan-entities-card", "zeitplan-calendar-card", "zeitplan-schedules-card",
            "zeitplan-history-card",
        }
        registered = set(re.findall(
            r"customElements\.define\(['\"]([^'\"]+)['\"]", self.source
        ))
        self.assertTrue(expected.issubset(registered), expected - registered)

    def test_custom_card_metadata_has_no_instance_translation_calls_at_module_scope(self):
        metadata = self.source.split("window.customCards=window.customCards||[];", 1)[1]
        self.assertNotIn("this.t(", metadata)
        self.assertIn("type:'zeitplan-groups-card',name:'Zeitplan – Verwaltung – Gruppen'", metadata)

    def test_frontend_resource_url_matches_manifest_version(self):
        integration = (JS.parents[1] / "__init__.py").read_text(encoding="utf-8")
        manifest = (JS.parents[1] / "manifest.json").read_text(encoding="utf-8")
        version = re.search(r'"version":\s*"([^"]+)"', manifest).group(1)
        self.assertIn(f'CARD_RESOURCE_URL = "/zeitplan/zeitplan-card-{version}.js"', integration)
        self.assertIn("await _async_register_lovelace_resource(hass)", integration)
        self.assertIn("from homeassistant.components.lovelace.const import LOVELACE_DATA", integration)
        self.assertIn("await resources.async_get_info()", integration)
        self.assertIn('{"res_type": "module", "url": CARD_RESOURCE_URL}', integration)
        self.assertIn("await resources.async_create_item(", integration)
        self.assertIn("await resources.async_update_item(", integration)
        self.assertIn("YAML-managed", integration)

    def test_legacy_frontend_resources_are_removed_before_current_resource_is_added(self):
        integration = (JS.parents[1] / "__init__.py").read_text(encoding="utf-8")
        cleanup = integration.index("for legacy_url in (*LEGACY_CARD_RESOURCE_URLS, CARD_RESOURCE_URL):")
        registration = integration.index("await resources.async_create_item(")
        self.assertLess(cleanup, registration)
        self.assertIn('"/zeitplan/zeitplan-card-0.5.6.js"', integration)
        self.assertIn('"/zeitplan/zeitplan-card-0.5.9.js"', integration)
        self.assertIn('"/zeitplan/zeitplan-card-0.5.9-beta.3.js"', integration)
        self.assertIn('"/zeitplan/zeitplan-card-0.5.9-beta.4.js"', integration)
        self.assertIn("remove_extra_js_url(hass, legacy_url)", integration)
        self.assertNotIn("add_extra_js_url(hass, CARD_RESOURCE_URL)", integration)

    def test_advanced_attendance_has_optional_device_tracker_allowlist(self):
        self.assertIn("openAttendanceDevices()", self.source)
        self.assertIn("attendance_device_trackers:next.attendance_device_trackers??null", self.source)
        self.assertIn("this.t('access.trackers_all_available')", self.source)
        self.assertIn("this.t('access.use_all_trackers')", self.source)

    def test_entity_picker_drills_down_from_floor_to_room_before_showing_entities(self):
        picker = self.source.split("function openZeitplanEntityPicker", 1)[1].split(
            "// Track live card instances", 1
        )[0]
        self.assertIn("const currentArea = currentFloor && browseArea !== null", picker)
        self.assertIn("const currentDevice = currentArea && browseDevice !== null", picker)
        self.assertIn("} else if (browseArea === null || !currentArea) {", picker)
        self.assertIn("button('area', roomId, room.name", picker)
        self.assertIn("button('device', deviceId, device.name", picker)
        self.assertIn("entityRows({entities: currentDevice.entities})", picker)
        self.assertIn('data-picker-back="device"', picker)
        self.assertIn('data-picker-back="area"', picker)
        self.assertIn('data-picker-back="floor"', picker)

    def test_trigger_and_target_entrypoints_share_the_hierarchical_entity_picker(self):
        picker = self.source.split("function openZeitplanEntityPicker", 1)[1].split(
            "// Track live card instances", 1
        )[0]
        self.assertIn("function getZeitplanEntityPickerDialog(host, parent = null)", self.source)
        self.assertIn("getZeitplanEntityPickerDialog(this,row.closest('dialog'))", self.source)
        self.assertIn("getZeitplanEntityPickerDialog(this,parent)", self.source)
        self.assertIn("openZeitplanEntityPicker(this,dialog,{", self.source)
        self.assertIn("dialog.querySelector('#event-pick-entities').onclick=()=>this.openTriggerEntityPicker", self.source)
        self.assertIn("#event-pick-entities:not([hidden]){", self.source)
        self.assertIn("dialog.querySelector('#event-pick-entities').hidden=deviceTriggerWizard||presenceSelection", self.source)
        self.assertIn("this.t('automation.trigger_entities')", self.source)
        self.assertNotIn("this.t('automation.trigger_entities')+' ('+values.length+')'", self.source)
        self.assertIn("button.onclick=()=>this.openTargetPicker(row)", self.source)
        self.assertIn("data-picker-floor", picker)
        self.assertIn("data-picker-area", picker)
        self.assertIn("data-picker-device", picker)
        self.assertIn("device_id", picker)
        self.assertIn('"device_name"', (JS.parents[1] / "__init__.py").read_text(encoding="utf-8"))
        self.assertNotIn("allowedDomains", picker)
        self.assertNotIn("wizardCategory;const allowedDomains", self.source)

    def test_schedule_and_automation_target_trees_use_group_filtered_catalogue(self):
        self.assertIn("const available=getZeitplanSelectableEntities(this.data||{},tree.dataset.showAll==='true').map(id=>{", self.source)
        self.assertIn("const entityOptions=getZeitplanSelectableEntities(this.data||{}).map(id=>{", self.source)
        self.assertIn("triggerConfigSection=dialog.ownerDocument.createElement('section');", self.source)
        self.assertIn("triggerConfigSection.className='editor-section trigger-entity-conditions';", self.source)
        self.assertIn("conditionsHeading.textContent='Bedingungen der Auslöseeinheiten';", self.source)
        self.assertIn("if(configContainer)triggerConfigSection.append(configContainer);", self.source)
        self.assertNotIn("if(configContainer)triggerSection.append(configContainer);", self.source)

    def test_action_target_and_trigger_pick_use_the_same_filtered_entity_catalogue(self):
        self.assertIn("function getZeitplanSelectableEntities(data, showAllEntities = false)", self.source)
        self.assertIn("const allowed = getZeitplanSelectableEntities(data, showAllEntities)", self.source)
        self.assertNotIn("title:this.t('automation.trigger_entities')", self.source)

    def test_entity_group_picker_defaults_to_groups_and_exposes_admin_only_all_entities_toggle(self):
        picker = self.source.split("function openZeitplanEntityPicker", 1)[1].split("// Action-target picker", 1)[0]
        action_picker = self.source.split("function openZeitplanActionEntityPicker", 1)[1].split("// Track live card instances", 1)[0]
        integration = (JS.parents[1] / "__init__.py").read_text(encoding="utf-8")
        access = (JS.parents[1] / "access_control.py").read_text(encoding="utf-8")
        self.assertIn("data.all_entities_allowed && !presenceOnly", picker)
        self.assertIn("showAllEntities || includeUngrouped", picker)
        self.assertIn("id=\"picker-show-all-entities\"", picker)
        self.assertIn("getZeitplanSelectableEntities(data, showAllEntities)", action_picker)
        self.assertIn("id=\"zp-action-show-all-entities\"", action_picker)
        self.assertIn("showAllEntities: showAllToggle.checked", action_picker)
        self.assertIn("can_show_all_entities(profile, bool(data[\"access_control\"][\"groups\"]))", integration)
        self.assertIn("profile.get(\"admin\") and groups_configured", access)

    def test_target_picker_all_groups_excludes_ungrouped_entities_unless_no_groups_exist(self):
        self.assertIn("!(data.groups || []).length || (entityGroups[id] || []).length > 0", self.source)
        self.assertIn("groupId === '__none__'", self.source)

    def test_device_sensor_trigger_picker_reuses_target_tree(self):
        picker = self.source.split("function openZeitplanActionEntityPicker", 1)[1].split(
            "// Track live card instances", 1
        )[0]
        trigger_picker = self.source.split("  openTriggerEntityPicker(", 1)[1].split(
            "  openPresenceTrackerPicker(", 1
        )[0]
        self.assertIn("includeReadOnly = false", picker)
        self.assertIn("if (includeReadOnly) return true", picker)
        self.assertIn("includeReadOnly:true", trigger_picker)
        self.assertIn("openZeitplanActionEntityPicker(this,dialog", trigger_picker)


    def test_execution_log_error_and_conflict_statuses_are_red(self):
        self.assertIn('class="history-status', self.source)
        self.assertIn("['error','conflict'].includes(h.status)?'is-critical':''", self.source)
        self.assertIn(".history-status.is-critical{color:var(--zp-error-color)", self.source)

    def test_execution_log_card_has_a_bounded_scroll_area(self):
        self.assertIn(".history-section{max-height:520px;overflow-y:auto", self.source)

    def test_history_is_independent_and_has_retention_and_actor_fields(self):
        integration = (JS.parents[1] / "__init__.py").read_text(encoding="utf-8")
        self.assertIn('"history_retention_days": data["history_retention_days"]', integration)
        self.assertIn('"user_name": actor.get("name")', integration)
        self.assertIn('"entity_ids": sorted(entity_ids)', integration)
        self.assertIn('log(existing, "deleted", "Zeitplan gelöscht"', integration)
        self.assertIn('vol.Required("type"): "zeitplan/history_settings"', integration)
        self.assertIn("ws_season_day_delete, ws_history_settings,", integration)
        self.assertIn("history-retention", self.source)
        self.assertIn("this.t('ui.retention')", self.source)
        self.assertNotIn("Aufbewahrungsdauer", self.source)

    def test_websocket_read_handlers_enforce_view_permission_and_minimize_denied_data(self):
        integration = (JS.parents[1] / "__init__.py").read_text(encoding="utf-8")
        upcoming = integration.split("async def ws_upcoming", 1)[1].split(
            "async def ws_entity_global_toggle", 1
        )[0]
        self.assertIn("get_authorized_upcoming_events(", upcoming)
        self.assertIn("except PermissionError", upcoming)
        self.assertIn('"not_authorized"', upcoming)

        listing = integration.split("async def ws_list", 1)[1].split(
            "async def ws_history_settings", 1
        )[0]
        denied = listing.split('if profile is None or not profile_can(profile, "view"):', 1)[1].split(
            "labels, entity_labels", 1
        )[0]
        for field in ('"zones": []', '"season_days": []', '"season_settings": {}',
                      '"season_preview": []', '"engine_safety": {}', '"areas": []',
                      '"floors": []', '"labels": []'):
            self.assertIn(field, denied)
        self.assertNotIn('data["season_days"]', denied)
        self.assertNotIn('_zone_list(hass)', denied)
        self.assertNotIn('engine.safety_status', denied)

    def test_save_cannot_bypass_toggle_permission(self):
        integration = (JS.parents[1] / "__init__.py").read_text(encoding="utf-8")
        save = integration.split("async def ws_save", 1)[1].split(
            "async def ws_delete", 1
        )[0]
        self.assertIn('state_changed = (', save)
        self.assertIn('not profile_can(profile, "toggle")', save)
        self.assertIn('Aktivierungsstatus nicht ändern', save)

    def test_scoped_list_filters_groups_areas_floors_zones_and_people(self):
        integration = (JS.parents[1] / "__init__.py").read_text(encoding="utf-8")
        listing = integration.split("async def ws_list", 1)[1].split(
            "async def ws_history_settings", 1
        )[0]
        self.assertIn('"entity_groups": {', listing)
        self.assertIn('"zones": _zone_list(hass, allowed_set)', listing)
        self.assertIn('_location_entities(hass, visible_trackers, allowed_set)', listing)
        self.assertIn('"areas": [', listing)
        self.assertIn('"floors": [', listing)

    def test_upcoming_range_is_bounded_in_websocket_and_engine(self):
        integration = (JS.parents[1] / "__init__.py").read_text(encoding="utf-8")
        scheduler = (JS.parents[1] / "scheduler.py").read_text(encoding="utf-8")
        self.assertIn('vol.Range(min=1, max=365)', integration)
        self.assertIn('not 1 <= days <= 400', scheduler)

    def test_generic_homeassistant_services_are_allowlisted_server_side(self):
        model = (JS.parents[1] / "model.py").read_text(encoding="utf-8")
        self.assertIn('ALLOWED_HOMEASSISTANT_SERVICES = {"homeassistant.turn_on", "homeassistant.turn_off"}', model)
        self.assertIn('service not in ALLOWED_HOMEASSISTANT_SERVICES', model)

    def test_schedule_accordion_open_state_is_preserved_across_refreshes(self):
        self.assertIn("captureDisclosureState()", self.source)
        self.assertIn("restoreDisclosureState()", self.source)
        self.assertIn('data-disclosure-key="schedule:', self.source)
        self.assertIn('data-disclosure-key="used-entity:', self.source)
        self.assertIn('data-disclosure-key="used-series:', self.source)

    def test_expanded_schedule_accordion_shows_individual_live_condition_results(self):
        self.assertIn("filtered.map(s=>this.scheduleHtml(s,selected,false,true,true))", self.source)
        self.assertIn("this.liveConditionHtml(s)", self.source)

    def test_expanded_schedule_accordion_keeps_condition_details_visible(self):
        self.assertNotIn(".zp-schedule-accordion-content .zp-condition-block{display:none}", self.source)
        self.assertIn("class=\"zp-condition-block\"", self.source)

    def test_calendar_sun_events_show_lucide_icon_offset_then_actual_time(self):
        self.assertIn("calendarSunIcon(event.time_type)", self.source)
        self.assertIn('class="cal-sun-time"', self.source)
        self.assertIn("'+offset.trim()+'</span> <strong>'+time+'</strong>", self.source)
        self.assertIn("type==='sunrise'||type==='sunset'?'☀️':''", self.source)

    def test_shared_styles_are_scoped_to_all_light_dom_cards(self):
        match = re.search(r"const CARD_HOST_SELECTOR = '([^']+)'", self.source)
        self.assertIsNotNone(match)
        selector = match.group(1)
        for tag in (
            "zeitplan-roles-card", "zeitplan-groups-card", "zeitplan-season-card",
            "zeitplan-entities-card", "zeitplan-calendar-card", "zeitplan-schedules-card",
            "zeitplan-history-card",
        ):
            self.assertIn(tag, selector)
        self.assertIn(".replaceAll(':host([', CARD_HOST_SELECTOR+'[')", self.source)
        self.assertIn(".replaceAll(':host', CARD_HOST_SELECTOR)", self.source)

    def test_shared_design_system_is_always_inside_style_elements(self):
        self.assertNotIn("</style>'+CARD_DESIGN_SYSTEM+'</ha-card>", self.source)
        self.assertGreaterEqual(
            self.source.count("<style>'+CARD_DESIGN_SYSTEM+'</style>"), 3
        )
        self.assertIn("<style>'+CARD_STYLES+CARD_DESIGN_SYSTEM+'</style>", self.source)

    def test_registered_cards_share_the_design_system(self):
        for card in (
            "ZeitplanAccessCard", "ZeitplanSeasonCard",
            "ZeitplanEntitiesCard", "ZeitplanCard",
        ):
            self.assertIn("class " + card, self.source)
        self.assertGreaterEqual(self.source.count("CARD_DESIGN_SYSTEM"), 7)


    def test_label_action_editor_uses_typed_fields_and_omits_generic_fallback(self):
        actions = self.source.split(
            "  targetActionsPreset(entityId, includeGeneric = true) {", 1
        )[1].split("  targetActions(entityId, includeGeneric = true) {", 1)[0]
        label_editor = self.source.split(
            "  renderLabelActions(row) {", 1
        )[1].split("  renderTargetRow", 1)[0]
        save = self.source.split("d.querySelector('#save').onclick", 1)[1].split(
            "const presenceMode=", 1
        )[0]

        self.assertIn("return includeGeneric", actions)
        self.assertIn(": [];", actions)
        self.assertIn("const actions=this.targetActions(entityId)", self.source)
        self.assertIn("this.actionFieldHtml(field,value,'label-value')", self.source)
        self.assertIn("this.bindActionField(valueArea,field,'label-value')", self.source)
        self.assertIn("this.readActionFieldValues(panel.querySelector('.value-area'),action.field,'label-value')", self.source)
        self.assertIn('class="label-entity-mode"', label_editor)
        self.assertIn('class="label-details"', label_editor)
        self.assertIn("renderLabelActionEditor", label_editor)
        self.assertIn("readLabelEntityOverrides(row)", self.source)
        self.assertIn("readLabelExcludedEntityIds(row)", self.source)
        self.assertNotIn("label-custom-json", self.source)
        self.assertNotIn("label-entity-service", self.source)
        self.assertNotIn("label-service-json", self.source)
        self.assertNotIn("JSON.parse(panel.querySelector('.label-custom-json').value||'{}')", save)

    
    def test_label_details_use_native_action_controls_and_keep_no_action_reversible(self):
        editor = self.source.split("  renderLabelActionEditor(", 1)[1].split(
            "  readLabelActionEditor(", 1
        )[0]
        details = self.source.split("  renderLabelActions(row) {", 1)[1].split(
            "  readLabelDomainActions(row)", 1
        )[0]
        self.assertIn("actionArea.hidden=false", editor)
        self.assertIn("(actions.length>1||noAction)", editor)
        self.assertIn("class=\"action-choice-button", editor)
        self.assertIn("this.actionFieldHtml(field,value,'label-value')", editor)
        self.assertIn("this.bindActionField(valueArea,field,'label-value')", editor)
        self.assertIn("this.renderLabelActionEditor(custom.querySelector('.label-action-editor')", details)
        self.assertIn("mode.onchange=()=>{custom.hidden=mode.value!=='custom';}", details)
        self.assertIn("readLabelActionEditor(panel.querySelector('.label-action-editor')", self.source)
        self.assertIn("readLabelEntityOverrides(row)", self.source)
        self.assertIn("readLabelExcludedEntityIds(row)", self.source)

    def test_schedule_and_event_label_targets_serialize_individual_action_data(self):
        schedule_save = self.source.split("d.querySelector('#save').onclick", 1)[1].split(
            "const presenceMode=", 1
        )[0]
        event_save = self.source.split("const actions=[...dialog.querySelectorAll('#targets > .target-edit')]", 1)[1].split(
            "const conditions=", 1
        )[0]
        for save in (schedule_save, event_save):
            self.assertIn("this.readLabelDomainActions(row)", save)
            self.assertIn("this.readLabelEntityOverrides(row)", save)
            self.assertIn("this.readLabelExcludedEntityIds(row)", save)
            self.assertIn("entity_overrides", save)

    def test_label_target_hides_entity_picker_and_generic_entity_actions(self):
        self.assertIn(".target-edit .entity-pick:not([hidden])", self.source)
        self.assertIn(".action-choice:not([hidden])", self.source)
        label_render = self.source.split("renderTargetRow(row, preferredService=null, oldData=null)", 1)[1].split(
            "targetEditor(t)", 1
        )[0]
        self.assertIn("actionArea.hidden=true", label_render)
        self.assertIn("this.renderLabelActions(row)", label_render)

    def test_used_entities_shows_label_exceptions_on_entity_and_action_details(self):
        card = self.source.split("class ZeitplanEntitiesCard", 1)[1]
        self.assertIn("const labelExceptionForEntity=(target,entityId)=>", card)
        self.assertIn("override?.mode==='skip'", card)
        self.assertIn("target.excluded_entity_ids||[]", card)
        self.assertIn("override?.mode==='custom'?override:null", card)
        self.assertIn("const labelExceptionHtml=(target,entityId)=>", card)
        self.assertIn("this.t('entities.not_switched')", card)
        self.assertIn("this.t('entities.individual_action')", card)
        self.assertIn("labelExceptionHtml(target,entityId)", card)
        self.assertIn("const exceptionCount=", card)
        self.assertIn("used-entity-exception-badge", card)
        self.assertIn(".used-label-exception{", card)

    def test_used_entities_keeps_skipped_label_members_visible_as_automation_targets(self):
        card = self.source.split("class ZeitplanEntitiesCard", 1)[1]
        self.assertIn("if((assigned||[]).includes(target.label_id))addAutomationUsage(automationTargets,entityId,automation)", card)
        self.assertNotIn("includes(target.label_id)&&!(target.excluded_entity_ids||[]).includes(entityId)", card)

    def test_used_entities_includes_schedules_reached_through_effective_labels(self):
        card = self.source.split("class ZeitplanEntitiesCard", 1)[1]
        self.assertIn("const effectiveEntityLabels=this.data?.entity_labels||{}", card)
        self.assertIn("if(target.label_id)", card)
        self.assertIn("(assignedLabels||[]).includes(target.label_id)", card)
        self.assertIn("addScheduleForEntity(entityId,schedule)", card)
        self.assertIn("labelScheduleHint(schedule,entityId)", card)
        self.assertIn("Label-Zeitplan: '+esc(labelNames.get(target.label_id)||target.label_id)", card)
        self.assertIn("action.value_label||action.service||'Aktion konfiguriert'", card)
        self.assertIn("Keine Aktion", card)
        self.assertIn(".used-label-schedule-hint{", card)
        self.assertIn("über Label", card)

    def test_label_target_overview_renders_separate_icon_cards_per_domain(self):
        label_render = self.source.split("targetValueHtml(target)", 1)[1].split(
            "liveConditionHtml(schedule)", 1
        )[0]
        self.assertIn("target.label_actions||{}", label_render)
        self.assertIn("configured.map(([actionDomain,action])", label_render)
        self.assertIn('used-label-action-card neutral', label_render)
        self.assertIn("domainIcons[actionDomain]||'⚙️'", label_render)
        self.assertIn("climate:'🌡️'", label_render)
        self.assertIn("light:'💡'", label_render)
        self.assertIn("class=\"used-label-action-cards\"", label_render)
        self.assertIn("Label: '+esc(label?.name||target.label_id)", label_render)
        self.assertIn("this.t('target.no_action')", label_render)
        self.assertNotIn(".join(' · ')", label_render)
        self.assertIn(":host .used-label-action-cards{display:grid;gap:5px}", self.source)



    def test_schedule_name_is_only_suggested_when_name_is_empty(self):
        update = self.source.split("updateSuggestedScheduleName(container=this){", 1)[1].split(
            "bindTargets(container=this){", 1
        )[0]
        self.assertIn("nameInput.value.trim()", update)
        self.assertIn("nameInput.dataset.manuallyEdited==='true'", update)
        self.assertIn("nameInput.value=labelId?", update)

    def test_saving_a_schedule_refreshes_every_connected_zeitplan_card(self):
        self.assertIn("const CARD_INSTANCES = new Set()", self.source)
        refresh_all = self.source.split("async function refreshAllZeitplanCards()", 1)[1].split(
            "const CARD_SUPPORTED_LOCALES", 1
        )[0]
        self.assertIn("card.isConnected && card._hass", refresh_all)
        self.assertIn("Promise.allSettled(cards.map(card => card.refresh()))", refresh_all)
        self.assertIn("CARD_INSTANCES.add(this)", self.source)
        self.assertIn("CARD_INSTANCES.delete(this)", self.source)
        save = self.source.split("this.ws({type:'zeitplan/save',schedule:item})", 1)[1].split(
            "catch(e){alert(this.t('error.save_failed'", 1
        )[0]
        self.assertIn("await refreshAllZeitplanCards()", save)
        self.assertNotIn("await this.refresh()", save)


    def test_entity_picker_filters_individual_entities_by_home_assistant_labels(self):
        picker = self.source.split("function openZeitplanEntityPicker(", 1)[1].split(
            "const CARD_INSTANCES", 1
        )[0]
        self.assertIn('id="picker-label"', picker)
        self.assertIn("const entityLabels = data.entity_labels || {}", picker)
        self.assertIn("labelMatches(id)", picker)
        self.assertIn("label]) control.addEventListener('change', () => { browseFloor = null; browseArea = null; browseDevice = null; applyFilters(); })", picker)


    def test_used_entities_card_can_filter_by_assigned_labels(self):
        card = self.source.split("class ZeitplanEntitiesCard", 1)[1].split(
            "if(!customElements.get('zeitplan-entities-card'))", 1
        )[0]
        self.assertIn('id="used-label"', card)
        self.assertIn("this._usedLabelFilter", card)
        self.assertIn("labels.includes(labelFilter)", card)
        self.assertIn("['used-label','_usedLabelFilter']", card)

    def test_calendar_and_schedules_filters_are_collapsible_and_configurable(self):
        self.assertIn('<details class="filter-disclosure">', self.source)
        self.assertIn("const defaults=this.config.default_filters||{}", self.source)
        self.assertIn("this._filterChangesAllowed=this.config.allow_filter_changes!==false", self.source)
        self.assertIn("disabled=locked?' disabled':''", self.source)
        self.assertIn("config.default_filters={entity:value.filter_entity||'*'", self.source)
        self.assertIn("config.allow_filter_changes=value.allow_filter_changes!==false", self.source)

    def test_card_editor_exposes_filter_defaults_for_calendar_schedules_and_entities_cards(self):
        self.assertIn("configType.includes('zeitplan-calendar-card')", self.source)
        self.assertIn("configType.includes('zeitplan-schedules-card')", self.source)
        self.assertIn("configType.includes('zeitplan-entities-card')", self.source)
        self.assertIn("form.schema.push({type:'expandable'", self.source)
        self.assertIn("name:'filter_label'", self.source)
        self.assertNotIn("default_area", self.source)
        self.assertIn("name:'filter_area'", self.source)
        self.assertIn("filter_area:defaults.area||'*'", self.source)


    def test_role_entity_scopes_are_hidden_when_individual_actions_are_disabled(self):
        self.assertIn('id="role-entity-scope"', self.source)
        self.assertIn("(role.allow_entity_targets===false?'hidden':'')", self.source)
        self.assertIn("dialog.querySelector('#role-entity-scope').hidden=!event.currentTarget.checked", self.source)
        self.assertIn("groups:allowEntityTargets?this.selectedChecks('role-groups'):(role.groups||[])", self.source)
        self.assertIn("floors:allowEntityTargets?this.selectedChecks('role-floors'):(role.floors||[])", self.source)
        self.assertIn("areas:allowEntityTargets?this.selectedChecks('role-areas'):(role.areas||[])", self.source)
        self.assertIn("types:allowEntityTargets?this.selectedChecks('role-types'):(role.types||[])", self.source)


    def test_filter_labels_are_translated_in_cards_picker_and_card_editor(self):
        for locale in ("de", "en"):
            translations = json.loads(
                (JS.parents[0] / "translations" / f"{locale}.json").read_text(encoding="utf-8")
            )
            for key in (
                "filter.entity", "filter.all_entities", "filter.status", "filter.all",
                "filter.type", "filter.all_types", "filter.area", "filter.all_areas",
                "filter.floor", "filter.all_floors", "filter.group", "filter.all_groups",
                "filter.no_group", "picker.category.all", "picker.category.light",
                "picker.category.switch", "picker.category.cover", "picker.category.climate",
                "picker.category.fan", "picker.category.sensor",
                "picker.category.media_player", "picker.category.other",
            ):
                with self.subTest(locale=locale, key=key):
                    self.assertTrue(translations.get(key))

        entities_card = self.source.split("class ZeitplanEntitiesCard", 1)[1].split(
            "if(!customElements.get('zeitplan-entities-card'))", 1
        )[0]
        self.assertIn("this.t('filter.entity')", entities_card)
        self.assertIn("this.t('filter.all_entities')", entities_card)
        self.assertIn("this.t('filter.all_types')", entities_card)
        self.assertNotIn('<label>Entität <select id="used-entity"', entities_card)
        self.assertNotIn('<label>Status <select id="used-status"', entities_card)
        self.assertNotIn('<label>Typ <select id="used-type"', entities_card)
        self.assertIn("host.t('picker.category.light')", self.source)
        self.assertIn("host.t('filter.no_group')", self.source)
        self.assertIn("domainLabel(domain)", self.source)
        self.assertIn("this.domainLabel(value)", self.source)
        self.assertIn("this.domainLabel(v)", entities_card)
        self.assertIn("this._hass?.localize?.(key)", self.source)


    def test_card_editor_translates_filter_domain_names_with_home_assistant_localization(self):
        editor = self.source.split("class ZeitplanCardEditor", 1)[1]
        self.assertIn("this._hass.localize?.(key)", editor)
        self.assertIn("component.'+value+'.entity_component._.name", editor)
        self.assertIn("label:localized&&localized!==key?localized", editor)


    def test_entity_picker_filters_are_collapsed_and_floor_room_navigation_shows_entities_last(self):
        picker = self.source.split("function openZeitplanEntityPicker(", 1)[1].split(
            "const CARD_INSTANCES", 1
        )[0]
        self.assertIn('class="advanced-conditions entity-picker-filters"', picker)
        self.assertIn("host.t('filter.title')", picker)
        for token in ("picker-floor", "picker-area", "picker-category", "picker-status", "picker-group", "picker-label"):
            self.assertIn(token, picker)
        self.assertIn('id="picker-search"', picker)
        self.assertIn('id="picker-entity-list"', picker)
        self.assertIn("const floors = new Map()", picker)
        self.assertIn("const areaNames = new Map", picker)
        self.assertIn("entity-picker-' + kind", picker)
        self.assertIn("entity-picker-room-entities", picker)
        self.assertIn("search.addEventListener('input', () => { browseFloor = null; browseArea = null; browseDevice = null; applyFilters(); })", picker)
        self.assertNotIn("if (selected && !matching.includes(selected)) selected = ''", picker)
        self.assertIn("data-picker-floor", picker)
        self.assertIn("data-picker-area", picker)
        self.assertIn('data-picker-back="floor"', picker)
        self.assertIn('data-picker-back="area"', picker)
        self.assertIn("data-entity-id", picker)
        self.assertIn("state.attributes?.unit_of_measurement", picker)
        self.assertIn("const value = String(state.state ?? '')", picker)
        self.assertIn("entity-picker-radio", picker)
        self.assertIn("areaName.toLocaleLowerCase().includes(term)", picker)
        self.assertIn("floorName.toLocaleLowerCase().includes(term)", picker)
        self.assertIn("picker-selected-summary", picker)
        self.assertIn("aria-pressed", picker)
        self.assertIn("Keep an existing selection while searching/filtering", picker)
        self.assertIn("entity-picker-icon", picker)
        self.assertIn("browseFloor === null || !currentFloor", picker)
        self.assertIn("browseArea === null || !currentArea", picker)
        self.assertIn("entityList.querySelectorAll('[data-picker-area]')", picker)

        automation = self.source.split("openEventEditor(item=null,preset=null)", 1)[1]
        trigger_picker = self.source.split("  openTriggerEntityPicker(", 1)[1].split(
            "  openEventEditor(item=null,preset=null)", 1
        )[0]
        self.assertIn('id="event-pick-entities"', automation)
        self.assertIn('id="event-advanced-selection"', automation)
        self.assertIn("openTriggerEntityPicker(dialog", automation)
        self.assertIn("getZeitplanEntityPickerDialog(this,parent)", trigger_picker)
        self.assertIn("openZeitplanEntityPicker(this,dialog", trigger_picker)
        self.assertIn("dialog.classList.add('entity-picker-dialog')", picker)
        self.assertIn("getZeitplanEntityPickerDialog(this,row.closest('dialog'))", self.source)


    def test_event_automation_editor_exposes_shared_filters_and_simple_advanced_presence(self):
        for token in (
            "picker-status", "picker-category", "picker-area",
            "picker-floor", "picker-group", "picker-label",
            "event-selection-mode", "selection_simple", "selection_advanced",
            "cfg.zone_entity_ids=zones", "filters:{...triggerFilterValues}",
            "openZeitplanEntityPicker(this,dialog",
        ):
            self.assertIn(token, self.source)
        self.assertIn("data.entity_groups || {}", self.source)
        self.assertIn("data.entity_labels || {}", self.source)
        self.assertIn("['person', 'device_tracker'].includes(id.split('.')[0])", self.source)
        self.assertIn("this.data?.zones||[]", self.source)
        self.assertIn("modeSelect.value='simple';", self.source)
        self.assertIn("const declaredOptions=[attrs.options,attrs.state_options,attrs.states]", self.source)
        self.assertNotIn('type="checkbox" name="trigger-entity-choice"', self.source)
        for locale in ("de", "en"):
            translations = json.loads((JS.parents[1] / "www" / "translations" / f"{locale}.json").read_text(encoding="utf-8"))
            for key in ("automation.selection_simple", "automation.selection_advanced", "automation.trigger_entities"):
                self.assertTrue(translations.get(key), (locale, key))


    def test_automation_time_schedule_uses_shared_schedule_editor_and_entity_picker(self):
        automation_card = self.source.split("class ZeitplanAutomationsCard", 1)[1]
        render = automation_card.split("renderAutomations()", 1)[1].split(
            "  async refreshAll()", 1
        )[0]
        self.assertIn('id="automation-create"', render)
        self.assertIn("this.querySelector('#automation-create').onclick=()=>this.openCreationWizard()", render)
        self.assertIn('<dialog id="dialog" class="dialog"></dialog>', render)
        self.assertIn('<dialog id="entityPicker" class="dialog entity-picker-dialog"></dialog>', render)
        self.assertIn("openEditor(existing)", self.source)
        self.assertIn("this.querySelector('#entityPicker')", self.source)
        event_editor = self.source.split("openEventEditor(item=null,preset=null)", 1)[1]
        self.assertIn("this.openTriggerEntityPicker(", event_editor)
        self.assertEqual(render.count('id="entityPicker"'), 1)



    def test_used_entities_automation_usage_supports_legacy_targets_and_viewers(self):
        entities_card = self.source.split("class ZeitplanEntitiesCard", 1)[1].split(
            "if(!customElements.get('zeitplan-entities-card'))", 1
        )[0]
        self.assertIn("action.config?.entity_id", entities_card)
        self.assertIn("profile?.permissions?.view", entities_card)
        self.assertIn("zeitplan/automation/list", entities_card)

    def test_schedule_editor_omits_quickstart_suggestions_and_keeps_live_summary(self):
        self.assertNotIn("data-schedule-preset", self.source)
        for token in ("schedule-summary", "event-live-summary", "updateScheduleSummary", "updateEventSummary"):
            self.assertIn(token, self.source)

    def test_creation_assistant_has_templates_action_guidance_and_optional_conditions(self):
        self.assertNotIn("data-event-preset=\"state\"", self.source)
        for token in ("target.choose_first",
                      "target.what_should_happen", "editor.optional_conditions",
                      "editor.conditions_active", "updateScheduleSummary", "updateEventSummary",
                      "daySummary", "data-event-days", "selectedEntityValues.delete(input.value);renderHouseholdPeople();renderPresenceTrackers();updateTriggerSelection();"):
            self.assertIn(token, self.source)
        for locale in ("de", "en"):
            translations = json.loads((JS.parents[1] / "www" / "translations" / f"{locale}.json").read_text(encoding="utf-8"))
            for key in ("editor.optional_conditions",
                        "editor.conditions_active", "editor.no_conditions", "editor.days_every", "editor.days_weekdays", "editor.days_weekend", "automation.template_state",
                        "target.what_should_happen", "target.choose_first"):
                self.assertTrue(translations.get(key), (locale, key))


    def test_action_picker_uses_curated_device_actions(self):
        card = JS.read_text(encoding="utf-8")
        actions = card.split("  targetActions(entityId, includeGeneric = true) {", 1)[1].split(
            "  actionSummary(container) {", 1
        )[0]
        self.assertIn("this.targetActionsPreset(entityId,includeGeneric)", actions)
        self.assertIn("registered[domain]?.[name]", actions)
        self.assertNotIn("Object.entries(registered)", actions)
        self.assertNotIn("const extra=", actions)
        self.assertIn("actionSelectorHtml(field", card)
        self.assertIn("readActionFieldValues", card)
        self.assertNotIn("type:'json',key:'__service_data'", card)
    def test_home_assistant_selectors_render_native_controls_and_serialize_values(self):
        card = JS.read_text(encoding="utf-8")
        for token in (
            "type==='boolean'", "type==='number'", "type==='select'",
            "type==='entity'", "type==='time'||type==='date'||type==='datetime'",
            "type==='color_rgb'", "type==='duration'", "selector.multiple",
            "item.selectorType==='number'", "item.selectorType==='color_rgb'",
            "this.readActionFieldValues(row,field)",
            "this.readActionFieldValues(panel.querySelector('.value-area'),action.field,'label-value')",
        ):
            self.assertIn(token, card)
        self.assertIn("data-action-field", card)
        self.assertIn("data-duration-part", card)

    def test_action_picker_does_not_append_integration_specific_services(self):
        card = JS.read_text(encoding="utf-8")
        actions = card.split("  targetActions(entityId, includeGeneric = true) {", 1)[1].split(
            "  actionSummary(container) {", 1
        )[0]
        self.assertIn("targetActionsPreset(entityId,includeGeneric)", actions)
        self.assertIn("registered[domain]?.[name]", actions)
        self.assertNotIn("description?.target?.entity", actions)
        self.assertNotIn("description?.fields", actions)
        self.assertNotIn("return [...presets,...extra]", actions)
    def test_live_summaries_describe_selected_actions(self):
        for token in (
            "actionSummary(container)",
            "this.actionSummary(d)",
            "this.actionSummary(dialog)",
            "editor.label_actions_count",
        ):
            self.assertIn(token, self.source)
        for locale in ("de", "en"):
            translations = json.loads((JS.parents[1] / "www" / "translations" / f"{locale}.json").read_text(encoding="utf-8"))
            for key in ("editor.no_actions", "editor.label_actions_count"):
                self.assertTrue(translations.get(key), (locale, key))


    def test_creation_editors_use_inline_apple_home_sections(self):
        card = JS.read_text(encoding="utf-8")
        event = card.split("openEventEditor(item=null,preset=null)", 1)[1].split("async refreshAll()", 1)[0]
        self.assertIn("setupAppleHomeAutomationEditor(dialog, sections)", card)
        self.assertIn("this.setupAppleHomeAutomationEditor(dialog,[triggerSection,...(triggerConfigSection?[triggerConfigSection]:[]),targetSelectionSection,actionSection,weekdaysSection,nameSection,conditionsSection])", event)
        self.assertIn("this.setupGuidedSteps(dialog,guidedSections)", event)
        self.assertIn("const deviceTriggerWizard=trigger.type!=='presence'", event)
        self.assertIn("triggerSection.after(triggerConfigSection)", event)
        self.assertIn("dialog.dataset.hideTriggerKindPicker='true'", event)
        self.assertIn("data-trigger-config-entity", event)
        self.assertIn("event-trigger-selection-tree", event)
        self.assertIn("data-trigger-entity", event)
        self.assertIn("renderTriggerSelectionTree", event)
        tree_renderer=event.split("const renderTriggerSelectionTree=()=>",1)[1].split("const updateTriggerSelection=()=>",1)[0]
        self.assertIn("expandedFloors=new Map", tree_renderer)
        self.assertIn("expandedRooms=new Map", tree_renderer)
        self.assertIn("data-floor-id", tree_renderer)
        self.assertIn("data-room-key", tree_renderer)
        self.assertIn("floorHasSelection", tree_renderer)
        self.assertIn("roomHasSelection", tree_renderer)
        self.assertIn("expandedFloors.get(floor)?'open':'')", tree_renderer)
        self.assertIn("expandedRooms.get(roomKey)?'open':'')", tree_renderer)
        self.assertNotIn('class="zp-target-selection-floor" open', tree_renderer)
        self.assertIn(".zp-target-selection-floor.has-selected-entity>summary b", card)
        self.assertIn(".zp-target-selection-room.has-selected-entity>.zp-target-selection-room-head b", card)
        self.assertNotIn(".zp-target-selection-floor.has-selected-entity{", card)
        self.assertNotIn(".zp-target-selection-room.has-selected-entity>.zp-target-selection-room-head{", card)
        self.assertIn("selectedRoomCount=items.filter(item=>selectedEntityValues.has(item.id)).length", tree_renderer)
        self.assertIn("selectedFloorCount=[...rooms.values()].reduce", tree_renderer)
        self.assertIn("(selectedRoomCount?'<small>'+selectedRoomCount+'</small>':'')", tree_renderer)
        self.assertIn("(selectedFloorCount?'<small>'+selectedFloorCount+'</small>':'')", tree_renderer)
        self.assertNotIn("<small>'+items.length+'</small>", tree_renderer)
        self.assertIn("zp-automation-home-editor", card)
        self.assertIn("zp-trigger-kind-picker", card)
        self.assertNotIn("zp-automation-presets", event)
        self.assertIn("data-home-role", card)
        self.assertIn("event-weekdays", event)
        # Guided navigation is shared by presence and device/sensor event editors.
        for locale in ("de", "en"):
            translations = json.loads((JS.parents[1] / "www" / "translations" / f"{locale}.json").read_text(encoding="utf-8"))
            self.assertTrue(translations.get("wizard.step_progress"), locale)


    def test_guided_creation_wizard_is_the_new_entry_point(self):
        card = JS.read_text(encoding="utf-8")
        start = card.index("  openCreationWizard() {")
        end = card.index("  setupAppleHomeAutomationEditor", start)
        wizard = card[start:end]
        for kind in ("time", "presence", "device"):
            self.assertIn(f"['{kind}'", wizard)
        self.assertNotIn("['sensor'", wizard)
        for token in (
            "this.openEditor()",
            "this.openEventEditor(null,'presence')",
            "this.openEventEditor(null,'device')",
            "id='creation-wizard'",
        ):
            self.assertIn(token, wizard)
        self.assertNotIn('data-create-kind="event"', wizard)
        for locale in ("de", "en"):
            translations = json.loads((JS.parents[1] / "www" / "translations" / f"{locale}.json").read_text(encoding="utf-8"))
            for key in ("title", "intro", "what", "category_time", "category_presence",
                        "category_device"):
                self.assertTrue(translations.get("wizard." + key), (locale, key))

    def test_device_sensor_triggers_allow_independent_multi_entity_rules(self):
        picker = self.source.split("function openZeitplanEntityPicker", 1)[1].split(
            "// Action-target picker", 1
        )[0]
        self.assertIn("multiple = false", picker)
        self.assertIn("currentValues = []", picker)
        self.assertIn("selected = new Set(multiple ? currentValues", picker)
        editor = self.source.split("openEventEditor(item=null,preset=null)", 1)[1].split(
            "async refreshAll()", 1
        )[0]
        self.assertIn('id="event-entity-configs"', editor)
        self.assertIn("renderEntityTriggerConfigs()", editor)
        self.assertIn("readEntityTriggerConfigs()", editor)
        self.assertIn("cfg.entity_configs=readEntityTriggerConfigs()", editor)
        trigger_picker = self.source.split("  openTriggerEntityPicker(", 1)[1].split(
            "  openPresenceTrackerPicker(", 1
        )[0]
        self.assertIn("multiple:true", trigger_picker)
        self.assertIn("includeReadOnly:true", trigger_picker)
        self.assertIn("summaryMode:'names'", trigger_picker)

    def test_entity_trigger_editor_uses_home_assistant_native_controls(self):
        editor = self.source.split("openEventEditor(item=null,preset=null)", 1)[1].split(
            "async refreshAll()", 1
        )[0]
        for token in (
            "Array.isArray(entityTriggerConfigs[id])",
            "triggerAttributeOptions",
            'type="checkbox" data-trigger-state="on"',
            'type="checkbox" data-trigger-numeric-enabled',
            "ha-control-slider",
            "data-trigger-state",
            "data-trigger-brightness-enabled",
            "data-trigger-numeric-enabled",
            "readEntityTriggerConfigs",
            "rules.push({type:'state'",
            "rules.push({type:'numeric_state'",
            "trigger_control_hint",
        ):
            self.assertIn(token, editor)
        self.assertNotIn("ha-control-switch", editor)
        self.assertNotIn("data-trigger-attribute-enabled", editor)
        self.assertNotIn("data-trigger-custom-enabled", editor)
        self.assertNotIn("trigger_watch_property", editor)
        self.assertNotIn("trigger_custom_state", editor)
        self.assertNotIn("attributeRule", editor)
        self.assertNotIn("attributeEnabled", editor)
        self.assertNotIn("data-add-trigger-rule", editor)
        self.assertNotIn("data-rule-kind", editor)
        for locale in ("de", "en"):
            translations = json.loads((JS.parents[1] / "www" / "translations" / f"{locale}.json").read_text(encoding="utf-8"))
            for key in ("trigger_state_controls", "trigger_when_on", "trigger_brightness",
                        "trigger_watch_value", "trigger_control_hint"):
                self.assertTrue(translations.get("automation." + key), (locale, key))

    def test_schedule_card_provides_event_dialog_for_automation_categories(self):
        card = JS.read_text(encoding="utf-8")
        base_start = card.index("class ZeitplanCard extends HTMLElement")
        base_end = card.index("class ZeitplanAccessCard extends HTMLElement")
        base_class = card[base_start:base_end]
        automation_start = card.index("class ZeitplanAutomationsCard extends ZeitplanCard")
        automation_class = card[automation_start:]
        self.assertIn('<dialog id="event-dialog" class="dialog zp-event-dialog"></dialog>', card)
        self.assertIn("const eventDialog=this.querySelector('#event-dialog')", card)
        self.assertIn("this.openEventEditor(null,'presence')", card)
        for method in ("  openTriggerEntityPicker(", "  openPresenceTrackerPicker(", "  openEventEditor("):
            self.assertIn(method, base_class)
            self.assertNotIn(method, automation_class)
        self.assertIn("await refreshAllZeitplanCards();", base_class)

    def test_creation_wizard_has_only_the_four_requested_top_level_categories(self):
        card = JS.read_text(encoding="utf-8")
        start = card.index("  openCreationWizard() {")
        end = card.index("  setupAppleHomeAutomationEditor", start)
        wizard = card[start:end]
        self.assertNotIn("data-create-kind=\"schedule\"", wizard)
        self.assertNotIn("data-create-kind=\"automation\"", wizard)
        for kind in ("time", "presence", "device"):
            self.assertIn(f"['{kind}'", wizard)
        self.assertNotIn("['sensor'", wizard)
        self.assertIn("id=\"automation-create\"", card)
        self.assertIn("this.querySelector('#automation-create').onclick=()=>this.openCreationWizard()", card)


    def test_time_trigger_choices_are_inline_and_show_the_matching_input(self):
        self.assertIn('id="timeTypeChoices"', self.source)
        for time_type in ("fixed", "sunrise", "sunset"):
            self.assertIn(f'value="{time_type}"', self.source)
        self.assertIn("this.openEditor()", self.source)
        self.assertIn("const updateTimeFields=()=>", self.source)
        self.assertIn("d.querySelector('#sunOffsetField').hidden=fixed", self.source)
        self.assertIn("d.querySelector('#fixedTimeField').hidden=!fixed", self.source)


    def test_schedule_editor_offers_repeat_or_once_with_all_weekdays_selected_by_default(self):
        card = JS.read_text(encoding="utf-8")
        editor = card.split("  openEditor(existing) {", 1)[1].split("  targetEditor(t)", 1)[0]
        self.assertIn('name="repeat" value="weekly"', editor)
        self.assertIn('name="repeat" value="once"', editor)
        self.assertNotIn('name="repeat" value="annual"', editor)
        self.assertIn("const days=s.weekdays||[0,1,2,3,4,5,6]", editor)
        self.assertIn("const once=d.querySelector('[name=\"repeat\"]:checked')?.value==='once'", editor)
        self.assertIn("d.querySelector('#onceDateField').hidden=!once", editor)
        self.assertIn("d.querySelector('#customDays').hidden=once", editor)
        self.assertNotIn("intervalWeeksField", editor)
        self.assertNotIn("recurringValidityFields", editor)
        self.assertIn("repeat==='once'?d.querySelector('#onceDate').value", editor)

    def test_dashboard_cards_share_in_flight_list_requests_by_visible_range(self):
        self.assertIn("const ZEITPLAN_LIST_REQUESTS = new WeakMap()", self.source)
        self.assertIn("function requestZeitplanList(hass, message = {type: 'zeitplan/list'})", self.source)
        self.assertIn("const key = JSON.stringify(message)", self.source)
        self.assertIn("pending = new Map()", self.source)
        self.assertIn("pending.get(key)", self.source)
        self.assertIn("hass.callWS(message)", self.source)
        self.assertIn("ZEITPLAN_LIST_REQUESTS.delete(hass)", self.source)
        refresh = self.source.split("  async refresh() {", 1)[1].split("  sortSchedules(", 1)[0]
        self.assertIn("request.calendar_start = range.start", refresh)
        self.assertIn("request.calendar_end = range.end", refresh)
        self.assertIn("request.calendar_only = true", refresh)
        self.assertIn("requestZeitplanList(hass, request)", refresh)
        self.assertNotIn("this.ws({type:'zeitplan/list'})", refresh)

    def test_calendar_request_range_matches_current_view(self):
        range_method = self.source.split("  calendarRequestRange() {", 1)[1].split("  calendarKey(", 1)[0]
        self.assertIn("(this._calendarView || 'month') === 'day'", range_method)
        self.assertIn("this._calendarView === 'week'", range_method)
        self.assertIn("end.setDate(end.getDate() + 42)", range_method)
        self.assertIn("this._calendarRangeKey !== range.key", self.source)
        self.assertIn("this.data = {...(this.data || {}), armed_periods: [], calendar_events: []}", self.source)

    def test_translation_completion_rerenders_existing_data_without_refetching(self):
        translation_loader = self.source.split("  async loadTranslations(", 1)[1].split("  t(key", 1)[0]
        self.assertIn("if (this.data) this.render()", translation_loader)
        self.assertIn("else this.refresh()", translation_loader)


    def test_calendar_waits_for_integration_startup_and_retries_without_error_screen(self):
        refresh = self.source.split("  async refresh() {", 1)[1].split(
            "  sortSchedules(", 1
        )[0]
        self.assertIn("e?.code === 'not_loaded'", refresh)
        self.assertIn("this.scheduleCalendarStartupRetry()", refresh)
        self.assertIn("this.data = this.data || {schedules: [], history: [], upcoming: [], armed_periods: [], calendar_events: []}", refresh)
        self.assertIn("this.render()", refresh)
        self.assertIn("const delays = [1000, 2000, 5000, 10000, 15000]", refresh)
        self.assertIn("if (this.isConnected && this._hass) this.refresh()", refresh)
        self.assertIn("clearTimeout(this._calendarStartupRetryTimer)", self.source)


    def test_calendar_shell_renders_before_websocket_data_and_shows_loading_status(self):
        hass = self.source.split("  set hass(hass) {", 1)[1].split("  connectedCallback()", 1)[0]
        refresh = self.source.split("  async refresh() {", 1)[1].split("  sortSchedules(", 1)[0]
        self.assertIn("this._calendarLoading = true; this.render(); } this.refresh();", hass)
        self.assertIn('id="calendar-loading"', self.source)
        self.assertIn("this.t('calendar.loading')", self.source)
        self.assertIn("this._calendarLoading = false", refresh)
        self.assertIn("loading.hidden = false", refresh)
        for locale in ("de", "en"):
            translations = json.loads((JS.parents[1] / "www" / "translations" / f"{locale}.json").read_text(encoding="utf-8"))
            self.assertTrue(translations.get("calendar.loading"), locale)



    def test_calendar_refreshes_on_mobile_resume_and_queues_stale_requests(self):
        connected = self.source.split("  connectedCallback() {", 1)[1].split(
            "  disconnectedCallback()", 1
        )[0]
        disconnected = self.source.split("  disconnectedCallback()", 1)[1].split(
            "  liveConditionSignature()", 1
        )[0]
        resume = self.source.split("  handlePageResume() {", 1)[1].split(
            "  liveConditionSignature()", 1
        )[0]
        refresh = self.source.split("  async refresh() {", 1)[1].split(
            "  scheduleCalendarStartupRetry()", 1
        )[0]
        self.assertIn("document.addEventListener('visibilitychange'", connected)
        self.assertIn("window.addEventListener('pageshow'", connected)
        self.assertIn("window.addEventListener('focus'", connected)
        self.assertIn("document.removeEventListener('visibilitychange'", disconnected)
        self.assertIn("document.visibilityState !== 'visible'", resume)
        self.assertIn("this.render()", resume)
        self.assertIn("this.refresh()", resume)
        self.assertIn("this._refreshQueued = true", refresh)
        self.assertIn("Promise.resolve().then(() => this.refresh())", refresh)


class ExecutionHistoryContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from pathlib import Path
        cls.source = (Path(__file__).parents[1] / "custom_components/zeitplan/www/zeitplan-card.js").read_text(encoding="utf-8")

    def test_execution_history_is_grouped_by_automation_and_run_timestamp(self):
        self.assertIn("function summarizeExecutionHistory(history)", self.source)
        self.assertIn("(entry.schedule_id || entry.name || 'unknown') + '|' + entry.at", self.source)
        self.assertIn("entry.event_type !== 'execution'", self.source)

    def test_execution_history_exposes_three_summary_states_and_expandable_details(self):
        self.assertIn("executed:'Ausgeführt',partial:'Teilweise ausgeführt',skipped:'Übersprungen'", self.source)
        self.assertIn('<details class="history-run">', self.source)
        self.assertIn("history-run-details", self.source)
        self.assertIn("executionHistoryHtml(executionHistory)", self.source)

if __name__ == "__main__":
    unittest.main()


    def test_role_configurator_separates_individual_and_label_action_grants(self):
        self.assertIn("id=\"role-allow-entity-targets\"", self.source)
        self.assertIn("id=\"role-allow-label-targets\"", self.source)
        self.assertIn("id=\"role-label-grants\"", self.source)
        self.assertIn("labels:this.selectedChecks('role-labels')", self.source)
        self.assertIn("allow_entity_targets:dialog.querySelector('#role-allow-entity-targets').checked", self.source)
        self.assertIn("allow_label_targets:dialog.querySelector('#role-allow-label-targets').checked", self.source)

    def test_used_entities_overview_unifies_automation_types_and_expands_details(self):
        self.assertIn("const scheduleCards=ordered.map(schedule=>", self.source)
        self.assertIn("const automationDetailHtml=(automation)=>", self.source)
        overview = self.source.split("class ZeitplanEntitiesCard", 1)[1].split("class ZeitplanSchedulesCard", 1)[0]
        self.assertIn("Object.entries(c.entity_configs||{})", overview)
        self.assertIn("descriptions.join(' · ')", overview)
        self.assertIn('class=\\"used-entity-series used-automation-series', overview)
        self.assertIn("const targetCards=scheduleCards+automationCards(targets)", self.source)
        self.assertIn("c.entity_configs||{}", self.source)
        self.assertIn("class=\"used-automation-details\"", self.source)
        self.assertIn("section('used-target',this.t('entities.automation_target')", self.source)
        self.assertIn("section('used-trigger',this.t('entities.automation_trigger')", self.source)
        self.assertNotIn("section('used-schedules'", self.source)
        self.assertIn("automation.conditions", self.source)
        self.assertIn("automation.actions||[]", self.source)
        self.assertIn("automation.triggers||[]", self.source)

    def test_used_entities_overview_includes_automation_targets_and_triggers(self):
        self.assertIn("zeitplan/automation/list", self.source)
        self.assertIn("automationTargets", self.source)
        self.assertIn("automationTriggers", self.source)
        self.assertIn("entities.automation_target", self.source)
        self.assertIn("entities.automation_trigger", self.source)
        self.assertIn("c.entity_ids", self.source)
        self.assertIn("action.config?.target", self.source)

    def test_creation_wizard_routes_three_choices_to_the_matching_editor(self):
        start = self.source.index("  openCreationWizard() {")
        end = self.source.index("  setupAppleHomeAutomationEditor", start)
        wizard = self.source[start:end]
        for kind in ("time", "presence", "device"):
            self.assertIn(f"['{kind}'", wizard)
        self.assertNotIn("['sensor'", wizard)
        self.assertIn("this.openEditor()", wizard)
        self.assertIn("this.openEventEditor(null,'presence')", wizard)
        self.assertIn("this.openEventEditor(null,'device')", wizard)


class UsedEntityLabelExceptionMembershipTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from pathlib import Path
        cls.source = (Path(__file__).parents[1] / "custom_components/zeitplan/www/zeitplan-card.js").read_text(encoding="utf-8")

    def test_event_automation_exception_details_require_current_label_membership(self):
        start = self.source.index("const labelExceptionHtml=(target,entityId)=>{")
        end = self.source.index("const addScheduleForEntity", start)
        helper = self.source[start:end]
        membership_guard = "const assignedLabels=effectiveEntityLabels[entityId]||[];\\n      if(!target?.label_id||!assignedLabels.includes(target.label_id))return '';"
        self.assertIn(membership_guard, helper)
        self.assertLess(helper.index("assignedLabels.includes(target.label_id)"), helper.index("labelExceptionForEntity(target,entityId)"))

    def test_multiple_label_actions_only_show_the_matching_label_exception(self):
        start = self.source.index("const actionCards=(automation.actions||[]).map((action,index)=>{")
        end = self.source.index("const conditionNodes=", start)
        action_renderer = self.source[start:end]
        self.assertIn("labelExceptionHtml(target,entityId)", action_renderer)
        self.assertIn("target.label_id?", action_renderer)
        # The shared helper must reject a label that is not assigned to this entity,
        # even when another action in the same automation targets that label.
        helper_start = self.source.index("const labelExceptionHtml=(target,entityId)=>{")
        helper_end = self.source.index("const addScheduleForEntity", helper_start)
        helper = self.source[helper_start:helper_end]
        self.assertIn("!assignedLabels.includes(target.label_id)", helper)

    def test_removed_label_members_do_not_show_stale_skip_or_custom_overrides(self):
        helper_start = self.source.index("const labelExceptionHtml=(target,entityId)=>{")
        helper_end = self.source.index("const addScheduleForEntity", helper_start)
        helper = self.source[helper_start:helper_end]
        self.assertLess(helper.index("!assignedLabels.includes(target.label_id)"), helper.index("labelExceptionForEntity(target,entityId)"))
        self.assertIn("if(!exception)return ''", helper)
        self.assertIn("if(exception.mode==='skip')", helper)
        self.assertIn("this.targetValueHtml({entity_id:entityId", helper)
