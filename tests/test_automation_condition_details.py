from pathlib import Path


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
    assert "node.operator==='and'||node.operator==='or'" in method
    assert "visit(automation?.conditions);" in method
