from pathlib import Path
import shutil
import subprocess

import unittest


WWW = Path(__file__).parents[1] / "custom_components/zeitplan/www"


def test_automation_details_render_condition_tree():
    card = (WWW / "zeitplan-card.js").read_text(encoding="utf-8")
    assert "const conditionRoot=automation.conditions;" in card
    assert "this.conditionLabel(conditionRoot)" in card
    assert "const conditionCards=conditionText?" in card


def test_automation_condition_badges_walk_nested_conditions():
    card = (WWW / "zeitplan-card.js").read_text(encoding="utf-8")
    start = card.index("  conditionBadgesForAutomation(automation) {")
    end = card.index("\n  conditionBadges(schedule)", start)
    method = card[start:end]
    assert "const visit=node=>" in method
    assert "const operator=node.operator||" in method
    assert "visit(automation?.conditions);" in method



def test_calendar_automation_details_use_shared_condition_tree_renderer():
    card = (WWW / "zeitplan-card.js").read_text(encoding="utf-8")
    start = card.index("  showAutomationPeriodDetails(period,automation,selectedDate) {")
    end = card.index("\n  renderCalendar() {", start)
    method = card[start:end]
    assert "const conditionRoot=automation.conditions;" in method
    assert "this.conditionLabel(conditionRoot)" in method
    assert "used-event-condition-card" in method
    assert "used-event-condition-list" in method
    assert "Keine zusätzlichen Bedingungen" in method
    assert "const conditionNodes=" not in method



def test_condition_label_covers_real_automation_condition_types_and_legacy_arrays():
    card = (WWW / "zeitplan-card.js").read_text(encoding="utf-8")
    start = card.index("  conditionLabel(node) {")
    end = card.index("\n  conditionBadgesForAutomation(automation)", start)
    method = card[start:end]
    for condition_type in (
        "home", "away", "zone", "state", "numeric_state", "template",
        "time", "sun", "calendar", "vacation", "binary", "season",
    ):
        assert f"type==='{condition_type}'" in method
    assert "if(Array.isArray(node))" in method
    assert "node.state==='off'" in method
    assert "node.equal!==undefined" in method
    assert "season[side+'_anchor']" in method


def test_automation_condition_badges_cover_calendar_vacation_and_season():
    card = (WWW / "zeitplan-card.js").read_text(encoding="utf-8")
    start = card.index("  conditionBadgesForAutomation(automation) {")
    end = card.index("\n  conditionBadges(schedule)", start)
    method = card[start:end]
    for condition_type in ("calendar", "vacation", "season"):
        assert f"type==='{condition_type}'" in method
    for badge in ("badge.calendar", "badge.vacation", "badge.season"):
        assert badge in method



class ConditionRendererRuntimeTests(unittest.TestCase):
    def test_condition_renderer_runtime_fixtures(self):
        node = shutil.which("node")
        if node is None:
            self.skipTest("Node.js is required for frontend condition renderer fixtures")
        script = Path(__file__).with_name("test_condition_renderer.js")
        result = subprocess.run([node, str(script)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
