"""Contract tests for the shared ZeitPlan automation management card."""
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CARD = ROOT / "custom_components" / "zeitplan" / "www" / "zeitplan-card.js"
TRANSLATIONS = ROOT / "custom_components" / "zeitplan" / "www" / "translations"


class AutomationManagementCardTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = CARD.read_text(encoding="utf-8")

    def test_shared_automation_card_is_registered_and_uses_existing_schedule_editor(self):
        self.assertIn("class ZeitplanAutomationsCard extends ZeitplanCard", self.source)
        self.assertIn("customElements.define('zeitplan-automations-card',ZeitplanAutomationsCard)", self.source)
        self.assertIn("type:'zeitplan-automations-card'", self.source)
        self.assertIn("onclick=()=>this.openEditor()", self.source)
        self.assertIn("onclick=()=>this.openEditor(schedules.find", self.source)

    def test_event_editor_exposes_state_sensor_and_presence_triggers(self):
        editor = self.source.split("openEventEditor(item=null,preset=null)", 1)[1].split("async refreshAll()", 1)[0]
        for trigger_type in ("state", "presence"):
            with self.subTest(trigger_type=trigger_type):
                self.assertIn('value="'+trigger_type+'"', editor)
        self.assertIn("type.value==='numeric_state'?'state':type.value", editor)
        self.assertNotIn("data-trigger-custom-from", editor)
        self.assertNotIn("data-trigger-custom-to", editor)
        self.assertNotIn("data-trigger-attribute-enabled", editor)
        self.assertNotIn("data-trigger-custom-enabled", editor)
        self.assertIn("cfg.entity_configs=readEntityTriggerConfigs()", editor)
        self.assertIn("data-state-value", editor)
        self.assertIn("hysteresis:0", editor)
        self.assertIn("cfg.event=", editor)
        self.assertIn("cfg.zone_entity_id=", editor)
        self.assertIn("const showSensorNames=['state','numeric_state'].includes(type.value)&&values.length===1", editor)
        self.assertIn("selectedNames.join(', ')", editor)

    def test_sensor_state_options_use_live_enum_values_and_ignore_empty_or_invalid_entries(self):
        editor = self.source.split("openEventEditor(item=null,preset=null)", 1)[1].split(
            "async refreshAll()", 1
        )[0]
        self.assertIn("const declaredOptions=[attrs.options,attrs.state_options,attrs.states]", editor)
        self.assertIn(".find(options=>Array.isArray(options)&&options.length>0)", editor)
        self.assertIn("value!==null&&value!==undefined&&String(value).trim()!==''", editor)
        self.assertIn(".map(value=>String(value))", editor)
        self.assertIn("if(domain==='binary_sensor')return ['on','off'];", editor)
        # Ordinary numeric sensors do not get an invented finite state list.
        self.assertIn("return choices[domain]||[];", editor)

    def test_action_target_uses_hierarchical_picker_and_trigger_keeps_shared_picker(self):
        self.assertIn("function openZeitplanEntityPicker(host, dialog", self.source)
        self.assertIn("function openZeitplanActionEntityPicker(host, dialog", self.source)
        target = self.source.split("  openTargetPicker(row){", 1)[1].split("  targetEditor(t)", 1)[0]
        trigger = self.source.split("  openTriggerEntityPicker(", 1)[1].split("  openEventEditor(item=null,preset=null)", 1)[0]
        self.assertIn("openZeitplanActionEntityPicker(this,dialog", target)
        self.assertIn("openZeitplanEntityPicker(this,dialog", trigger)
        self.assertIn("selectedValues.clear();", trigger)
        self.assertIn("selectedValues.add(entity);", trigger)
        self.assertNotIn("sensor", trigger)
        self.assertNotIn("trigger-picker-native", self.source)
        self.assertNotIn("trigger-entity-choice", self.source)
        self.assertIn('id="event-advanced-selection" hidden', self.source)
        self.assertIn("modeSelect.value='simple';", self.source)

    def test_state_transition_controls_use_buttons_sliders_or_unbounded_numeric_inputs(self):
        editor = self.source.split("openEventEditor(item=null,preset=null)", 1)[1].split("async refreshAll()", 1)[0]
        self.assertIn("data-state-value", editor)
        self.assertIn('type="range"', editor)
        self.assertIn("attrs.min!==undefined", editor)
        self.assertIn("attrs.max!==undefined", editor)
        self.assertIn('type="number" step="any"', editor)
        self.assertIn("type.value==='numeric_state'?'state':type.value", editor)
        self.assertIn("dialog.querySelector('#event-numeric-fields').hidden=true", editor)
        self.assertIn("readEntityTriggerConfigs()", editor)
        self.assertIn("hysteresis:0", editor)

    def test_event_editor_uses_admin_websocket_api_and_shared_refresh(self):
        self.assertIn("zeitplan/automation/list", self.source)
        self.assertIn("zeitplan/automation/save", self.source)
        self.assertIn("zeitplan/automation/delete", self.source)
        self.assertIn("await this.refreshAll()", self.source)
        self.assertIn("await refreshAllZeitplanCards()", self.source)

    def test_event_editor_uses_requested_four_step_order_and_unNumbered_conditions(self):
        editor = self.source.split("openEventEditor(item=null,preset=null)", 1)[1].split(
            "async refreshAll()", 1
        )[0]
        self.assertIn("eventTitle.after(triggerSection)", editor)
        self.assertIn("triggerSection.after(actionSection)", editor)
        self.assertIn("actionSection.after(weekdaysSection)", editor)
        self.assertIn("weekdaysSection.after(nameSection)", editor)
        self.assertIn("nameSection.after(conditionsSection)", editor)
        self.assertIn("this.t('automation.step_trigger')", editor)
        self.assertIn("this.t('automation.step_actions')", editor)
        self.assertIn("this.t('automation.step_weekdays')", editor)
        self.assertIn("this.t('automation.step_name')", editor)
        self.assertIn("this.t('editor.optional_conditions')", editor)
        self.assertIn("configuredWeekdays=Array.isArray(c.weekdays)?c.weekdays:[0,1,2,3,4,5,6]", editor)
        for day in ("mon", "tue", "wed", "thu", "fri", "sat", "sun"):
            self.assertIn(f"automation.weekday.{day}", editor)
        self.assertIn("checkbox.checked=configuredWeekdays.includes(index)", editor)
        self.assertIn("nameSection.append(nameHeading,nameLabel,nameInput)", editor)
        self.assertIn("if(enabledLabel)nameSection.append(enabledLabel)", editor)
        self.assertIn("const name=enteredName||autoName", editor)
        self.assertIn("weekdays:[...dialog.querySelectorAll('#event-weekdays input:checked')]", editor)

    def test_state_transition_any_option_is_labeled_and_selected_by_default(self):
        editor = self.source.split("openEventEditor(item=null,preset=null)", 1)[1].split(
            "async refreshAll()", 1
        )[0]
        self.assertIn("option.value===''?!selectedValue", editor)
        # Free-form numeric and text state values also expose a selected Any option.
        self.assertGreaterEqual(editor.count("data-clear-state aria-pressed"), 3)
        self.assertIn("clear.onclick=()=>{input.value='';control.dataset.selected='false'", editor)
        self.assertIn("clear.setAttribute('aria-pressed',String(!selected))", editor)
        for language, expected in (("de", "Beliebig"), ("en", "Any")):
            with self.subTest(language=language):
                translations = json.loads(
                    (TRANSLATIONS / f"{language}.json").read_text(encoding="utf-8")
                )
                self.assertEqual(translations["automation.no_state_filter"], expected)

    def test_event_editor_exposes_the_same_condition_types_as_time_editor(self):
        editor = self.source.split("openEventEditor(item=null,preset=null)", 1)[1].split(
            "async refreshAll()", 1
        )[0]
        for token in (
            "event-presence-enabled",
            "event-presence-mode",
            "event-presence-condition-fields",
            "event-presence-rows",
            "event-vacation",
            "event-binary-enabled",
            "event-calendar-enabled",
            "event-season-enabled",
            "existingSeason?.invert",
            "buildEventConditions",
            "type:'vacation'",
            "type:'binary'",
            "type:'calendar'",
            "type:'season'",
            "zone_entity_ids:zoneIds",
        ):
            with self.subTest(token=token):
                self.assertIn(token, editor)

    def test_event_actions_reuse_schedule_target_editor_and_all_picker_filters(self):
        section = self.source.split("class ZeitplanCard extends HTMLElement", 1)[1].split("class ZeitplanAccessCard", 1)[0]
        automation_section = self.source.split("class ZeitplanAutomationsCard", 1)[1]
        for token in ("this.targetEditor(", "this.bindActionStepRows(dialog", "this.renumberTargets(dialog)"):
            self.assertIn(token, section)
        self.assertNotIn("data-action-up", section)
        self.assertNotIn("data-action-down", section)
        self.assertIn('<dialog id="entityPicker" class="dialog entity-picker-dialog"></dialog>', automation_section)
        self.assertIn("this.querySelector('#automation-create').onclick=()=>this.openCreationWizard()", automation_section)
        for token in ('id="picker-floor"', 'id="picker-area"', 'id="picker-category"', 'id="picker-status"', 'id="picker-group"', 'id="picker-label"'):
            self.assertIn(token, self.source)
        self.assertIn("label_actions", section)
        self.assertIn("config:{target:", section)
        self.assertNotIn('id="event-domain"', section)
        self.assertNotIn('id="event-service"', section)

    def test_native_event_trigger_is_written_to_execution_history(self):
        integration = (ROOT / "custom_components" / "zeitplan" / "__init__.py").read_text(encoding="utf-8")
        for detail in (
            'log(\n                audit_context, "executed", f"Auslöser: {trigger_description}"',
            'Zustandsänderung bei {entity_name}',
            '{entity_name} {direction} den Grenzwert {threshold}',
            '{entity_name} kam nach Hause',
            '{entity_name} verließ das Zuhause',
            '{entity_name} betrat die Zone',
            '{entity_name} verließ die Zone',
        ):
            with self.subTest(detail=detail):
                self.assertIn(detail, integration)

    def test_native_event_backend_expands_label_targets_and_keeps_legacy_actions(self):
        integration = (ROOT / "custom_components" / "zeitplan" / "__init__.py").read_text(encoding="utf-8")
        self.assertIn('target = config.get("target")', integration)
        self.assertIn('resolve_label_target_action(target, entity_id)', integration)
        self.assertIn('Dem Label {label_id} sind keine aktiven Entitäten zugeordnet', integration)
        self.assertIn('Ein Label darf höchstens 500 aktive Entitäten schalten', integration)
        self.assertNotIn('data-action-up', self.source)
        self.assertIn('continue_on_error:row.dataset.continueOnError', self.source)
        self.assertIn('Backward compatibility for automations saved by 0.7.0b1', integration)
        self.assertIn('normalized_actions.append({"id": action.id, "type": action.type, "config": normalized_config})', integration)

    def test_event_label_targets_support_dynamic_exclusions_and_area_tree_picker(self):
        integration = (ROOT / "custom_components" / "zeitplan" / "__init__.py").read_text(encoding="utf-8")
        picker = self.source.split("function openZeitplanActionEntityPicker", 1)[1].split(
            "// Track live card instances", 1
        )[0]
        self.assertIn("validate_label_entity_overrides(target)", integration)
        self.assertIn('excluded_entity_ids = target["excluded_entity_ids"]', integration)
        self.assertIn("entity_id not in excluded_set", integration)
        self.assertIn("entity_id not in excluded_ids", integration)
        self.assertIn("openZeitplanActionEntityPicker(this,dialog", self.source)
        self.assertIn('class="label-details"', self.source)
        self.assertIn("readLabelExcludedEntityIds(row)", self.source)
        self.assertNotIn("openLabelExclusionPicker", self.source)
        self.assertNotIn("label-exclusion-pick", self.source)
        self.assertIn("data-excluded-entity-ids", self.source)
        self.assertIn("entity_overrides},continue_on_error", self.source)
        self.assertIn("data-entity-overrides", self.source)
        self.assertIn("readLabelEntityOverrides(row)", self.source)
        self.assertIn("target.excluded_entity_ids||[]", self.source)
        self.assertIn("zp-action-tree-floor", picker)
        self.assertIn("zp-action-tree-room", picker)
        self.assertIn("stateText(state)", picker)
        self.assertIn("multiple ? 'checkbox' : 'radio'", picker)

    def test_label_exclusion_translations_exist_in_all_locales(self):
        for language in ("de", "en"):
            messages = json.loads((TRANSLATIONS / f"{language}.json").read_text(encoding="utf-8"))
            for key in (
                "target.choose_label", "target.action_picker_help", "target.exclusion_picker_help",
                "target.exclusions_selected", "target.excluded_entities", "target.exclusions_help",
                "target.add_exclusion", "target.no_exclusions", "target.remove_exclusion",
                "target.entity_missing",
            ):
                self.assertTrue(messages.get(key), f"{language}: missing {key}")

    def test_beta_version_matches_frontend_resource_url(self):
        manifest = json.loads((ROOT / "custom_components" / "zeitplan" / "manifest.json").read_text(encoding="utf-8"))
        version = manifest["version"]
        self.assertRegex(version, r"^0\.7\.0(?:b[0-9]+|-beta\.[0-9]+)$")
        integration = (ROOT / "custom_components" / "zeitplan" / "__init__.py").read_text(encoding="utf-8")
        self.assertIn(f'zeitplan-card-{version}.js', integration)

    def test_supported_locales_have_matching_automation_translations(self):
        de = json.loads((TRANSLATIONS / "de.json").read_text(encoding="utf-8"))
        en = json.loads((TRANSLATIONS / "en.json").read_text(encoding="utf-8"))
        self.assertEqual(set(de), set(en))
        section = self.source.split("class ZeitplanAutomationsCard", 1)[1]
        referenced = set()
        for marker, quote in (("this.t('", "'"), ('this.t("', '"')):
            for fragment in section.split(marker)[1:]:
                referenced.add(fragment.split(quote, 1)[0])
        self.assertFalse(referenced - set(de), sorted(referenced - set(de)))
        for key in referenced:
            self.assertTrue(de[key].strip())
            self.assertTrue(en[key].strip())


    def test_automation_creator_uses_inline_apple_home_flow_without_five_step_wizard(self):
        editor = self.source.split("openEventEditor(item=null,preset=null)", 1)[1].split(
            "async refreshAll()", 1
        )[0]
        self.assertIn("this.setupAppleHomeAutomationEditor(dialog,[triggerSection,...(triggerConfigSection?[triggerConfigSection]:[]),targetSelectionSection,actionSection,weekdaysSection,nameSection,conditionsSection])", editor)
        self.assertIn("this.setupGuidedSteps(dialog,guidedSections)", editor)
        self.assertIn("triggerSection.after(triggerConfigSection)", editor)
        self.assertIn("dialog.dataset.hideTriggerKindPicker='true'", editor)
        self.assertIn("zp-trigger-kind-picker", self.source)
        self.assertIn("button.dataset.triggerKind=value", self.source)
        self.assertNotIn("zp-automation-presets", editor)
        self.assertNotIn("data-event-preset", editor)
        self.assertNotIn("data-presence-preset", editor)
        self.assertIn("event-weekdays", editor)
        self.assertIn("data-home-role", self.source)
        # Keep the existing shared entity picker and service-action editor.
        self.assertIn("this.openTriggerEntityPicker(dialog,selectedEntityValues", editor)
        self.assertIn("this.targetEditor(", editor)

    def test_schedule_and_event_editors_use_apple_home_inspired_responsive_surface(self):
        schedule = self.source.split("openEditor(existing)", 1)[1].split("targetActions(entityId", 1)[0]
        event = self.source.split("openEventEditor(item=null,preset=null)", 1)[1].split("async refreshAll()", 1)[0]
        self.assertIn("d.classList.add('zp-home-editor')", schedule)
        self.assertIn("dialog.classList.add('zp-home-editor')", event)
        for token in (
            ".zp-home-editor.dialog{",
            "border-radius:28px",
            "backdrop-filter:blur(5px)",
            ".zp-home-editor .editor-section",
            "prefers-reduced-motion:reduce",
            "safe-area-inset-bottom",
        ):
            with self.subTest(token=token):
                self.assertIn(token, self.source)
        # Both automation types keep their original data paths and shared controls.
        self.assertIn("this.openEditor()", self.source)
        self.assertIn("this.openEventEditor(null,'presence')", self.source)
        self.assertIn('style.textContent=(":host .zp-creation-wizard', self.source)
        self.assertIn("mainDialog.classList.remove('zp-home-editor')", self.source)
        self.assertIn("this.querySelector('#dialog').classList.remove('zp-home-editor')", self.source)
        self.assertIn("this.openTriggerEntityPicker(dialog,selectedEntityValues", event)
        self.assertIn("this.targetEditor(", event)

    def test_time_schedule_editor_uses_device_selection_as_step_two_and_actions_as_step_three(self):
        editor = self.source.split("openEditor(existing)", 1)[1].split("targetActionsPreset(entityId", 1)[0]
        self.assertIn("schedule-target-selection", editor)
        self.assertIn('id="schedule-target-tree"', editor)
        self.assertIn("this.setupScheduleTargetSelection(d,s)", editor)
        self.assertIn("this.setupGuidedSteps(d,[...d.querySelectorAll(':scope > section.editor-section')", editor)
        self.assertIn("automation.step_targets", editor)
        self.assertIn("automation.step_actions", editor)
        selection = self.source.split("setupScheduleTargetSelection(dialog, schedule)", 1)[1].split("targetEditor(t)", 1)[0]
        for token in ("data-schedule-entity", "data-schedule-label",
                      "selectedLabels", "excluded_entity_ids", "this.bindActionStepRows(dialog",
                      "const actions=this.targetActions(id)", '<details class="zp-target-selection-room">',
                      "a[0]==='__no_floor__'?1:b[0]==='__no_floor__'?-1"):
            with self.subTest(token=token):
                self.assertIn(token, selection)
        self.assertNotIn("data-schedule-room", selection)
        self.assertNotIn("syncRoomChecks", selection)
        self.assertIn("navigation.style.cssText='position:sticky;bottom:0", self.source)
        self.assertIn("dialog.append(navigation)", self.source)
        # Time trigger configuration and the legacy schedule save path remain intact.
        self.assertIn("type:'zeitplan/save',schedule:item", editor)
        self.assertIn("time_type:d.querySelector('#type').value", editor)
        self.assertIn("repeat_type:repeat", editor)

    def test_time_schedule_label_exclusions_are_applied_during_legacy_execution(self):
        integration = (ROOT / "custom_components" / "zeitplan" / "__init__.py").read_text(encoding="utf-8")
        execution = integration.split("async def execute_legacy_actions", 1)[1].split(
            "def resolve_automation", 1
        )[0]
        self.assertIn('excluded_entity_ids = set(configured_target.get("excluded_entity_ids", []))', execution)
        self.assertIn("entity_id not in excluded_entity_ids", execution)

    def test_schedule_editor_uses_shared_action_step_and_removable_targets(self):
        editor = self.source.split("openEditor(existing)", 1)[1].split("targetActions(entityId", 1)[0]
        self.assertNotIn("addTarget", editor)
        self.assertNotIn("editor.add_action", editor)
        self.assertIn("this.bindActionStepRows(d,row=>", editor)
        self.assertIn("this.updateSuggestedScheduleName(d)", editor)
        shared = self.source.split("bindActionStepRows(container,onRemove)", 1)[1].split("targetEditor(t)", 1)[0]
        self.assertIn("remove.hidden=false", shared)
        self.assertIn("remove.onclick=()=>onRemove?.(row)", shared)
        self.assertIn("bindTargets(container=this)", self.source)
        self.assertIn("renumberTargets(container=this)", self.source)

    def test_step_three_action_headings_use_entity_or_label_names(self):
        renumber = self.source.split("  renumberTargets(container=this){", 1)[1].split(
            "  openTargetPicker(row){", 1
        )[0]
        self.assertIn("this.stateName(entityId)", renumber)
        self.assertIn("label?.name||labelId", renumber)
        self.assertIn("this.t('editor.select_entity')", renumber)
        self.assertNotIn("editor.action_number", renumber)
        self.assertIn("this.renumberTargets(row.closest('#targets')||this)", self.source)

    def test_step_three_uses_curated_device_actions_not_all_integration_services(self):
        actions = self.source.split("  targetActions(entityId, includeGeneric = true) {", 1)[1].split(
            "  actionSummary(container) {", 1
        )[0]
        self.assertIn("this.targetActionsPreset(entityId,includeGeneric)", actions)
        self.assertIn("registered[domain]?.[name]", actions)
        self.assertNotIn("Object.entries(registered)", actions)
        self.assertNotIn("const extra=", actions)
        # Integration-specific actions such as TV art modes must not leak into
        # the everyday device action selector.
        self.assertIn("Integration-specific services", actions)
        self.assertIn("targetActionsPreset(entityId", self.source)

    def test_schedule_action_editor_markup_matches_target_binding_contract(self):
        editor_markup = self.source.split("targetEditor(t) {", 2)[2].split("\n  }", 1)[0]
        for token in ('class="target-edit"', 'class="entity-pick"', 'class="target-kind"', 'class="service"', 'class="remove"'):
            self.assertIn(token, editor_markup)



    def test_all_arrival_and_departure_triggers_offer_people_and_optional_device_trackers(self):
        editor = self.source.split("openEventEditor(item=null,preset=null)", 1)[1].split(
            "async refreshAll()", 1
        )[0]
        for token in (
            "event-household-people",
            "event-household-search",
            "event-household-list",
            "event-presence-trackers",
            "event-presence-tracker-list",
            "event-presence-extra-trackers",
            "event-add-presence-tracker",
            "arrivalAbsenceEvents=['arrival','departure','first_arrival','last_departure','zone_change','any_arrival','any_departure']",
            "(this.data?.location_entities||[]).filter(item=>item.domain==='person')",
            "(this.data?.location_entities||[]).filter(item=>item.domain==='device_tracker')",
            "selectedEntityValues.add(input.value)",
            "entities.splice(0,entities.length,...people,...trackers)",
            "entity_ids:entities",
            "entityZones[id].arrival_zone_entity_id",
            "entityZones[id].leave_zone_entity_id",
            "automation.any_zone",
        ):
            with self.subTest(token=token):
                self.assertIn(token, editor)
        self.assertIn("selectedValues.add(entity)", self.source)
        self.assertIn("presenceDomains:['device_tracker']", self.source)
        self.assertIn("presenceAllEntities:true", self.source)
        self.assertIn("automation.presence_people", self.source)
        self.assertIn("automation.presence_trackers", self.source)
        self.assertIn("automation.add_tracker", self.source)

    def test_presence_person_picker_uses_location_catalogue_and_tracker_picker_uses_all_entities(self):
        picker = self.source.split("function openZeitplanEntityPicker", 1)[1].split(
            "// Track live card instances", 1
        )[0]
        self.assertIn("(presenceAllEntities ? (data.all_entities || []) : (data.location_entities || []).map(item => item.entity_id))", picker)
        self.assertIn("includeUngrouped || presenceOnly || !(data.groups || []).length", picker)
        self.assertIn("presenceDomains.includes(id.split('.')[0])", picker)


    def test_device_sensor_trigger_picker_reuses_target_tree_and_includes_read_only_entities(self):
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
        self.assertIn("excludeDomains:['person','device_tracker','zone','sun','persistent_notification']", trigger_picker)

    def test_creation_wizard_lists_three_trigger_families_and_routes_to_matching_editor(self):
        wizard = self.source.split("  openCreationWizard() {", 1)[1].split(
            "  setupAppleHomeAutomationEditor", 1
        )[0]
        for kind in ("time", "presence", "device"):
            with self.subTest(kind=kind):
                self.assertIn(f"['{kind}'", wizard)
        self.assertNotIn("['sensor'", wizard)
        self.assertIn("this.openEditor()", wizard)
        self.assertIn("this.openEventEditor(null,'presence')", wizard)
        self.assertIn("this.openEventEditor(null,'device')", wizard)
        self.assertNotIn("this.openEventEditor(null,'sensor')", wizard)
        self.assertIn("preset==='presence'?'presence':'state'", self.source)
        self.assertNotIn("preset==='sensor'?'sensor':''", self.source)

    def test_presence_zone_change_ui_uses_general_event_and_per_entity_zone_selectors(self):
        editor = self.source.split("openEventEditor(item=null,preset=null)", 1)[1].split(
            "async refreshAll()", 1
        )[0]
        self.assertNotIn("<h4>'+esc(this.t('automation.presence_general'))+'</h4>", editor)
        self.assertNotIn("<label>'+esc(this.t('automation.trigger_entities'))+'</label>", editor)
        self.assertNotIn("<small>'+esc(item.entity_id)+'</small>", editor)
        self.assertIn("['zone_change','automation.zone_change']", editor)
        self.assertIn("automation.any_zone", editor)
        self.assertIn("automation.arrival_zone", editor)
        self.assertIn("automation.leave_zone", editor)
        self.assertIn("data-presence-zone-entity", editor)
        self.assertIn("entityZones[id].arrival_zone_entity_id", editor)
        self.assertIn("entityZones[id].leave_zone_entity_id", editor)
        self.assertIn("cfg.entity_zones[id]", editor)
        self.assertIn("zp-target-selection-floor", editor)
        self.assertIn("zp-target-selection-room", editor)


    def test_label_actions_use_native_controls_and_keep_entity_exceptions_in_details(self):
        self.assertIn("renderLabelActionEditor", self.source)
        self.assertGreaterEqual(self.source.count("this.renderLabelActionEditor("), 2)
        self.assertIn("this.actionFieldHtml(field,value,'label-value')", self.source)
        self.assertIn("this.readLabelDomainActions(row)", self.source)
        self.assertIn("this.readLabelEntityOverrides(row)", self.source)
        self.assertIn("this.readLabelExcludedEntityIds(row)", self.source)
        self.assertIn('class="label-details"', self.source)
        self.assertIn("this.t('target.label_details')", self.source)
        self.assertNotIn("label-custom-service", self.source)
        self.assertNotIn("label-entity-service", self.source)
        self.assertNotIn("label-entity-json", self.source)
        self.assertNotIn("label-exclusion-pick", self.source)
        self.assertNotIn('class="label-exclusions"', self.source)




if __name__ == "__main__":
    unittest.main()
