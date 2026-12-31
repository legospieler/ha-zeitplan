"""Static regression tests for Home Assistant theme integration in the Lovelace card."""
from pathlib import Path
import unittest

CARD = (
    Path(__file__).parents[1]
    / "custom_components"
    / "zeitplan"
    / "www"
    / "zeitplan-card.js"
)


class ThemeIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = CARD.read_text(encoding="utf-8")

    def test_semantic_theme_colors_have_legacy_fallbacks(self):
        expected = (
            "--ha-color-fill-primary-loud-resting",
            "--ha-color-fill-primary-normal-resting",
            "--ha-color-fill-success-loud-resting",
            "--ha-color-fill-warning-loud-resting",
            "--ha-color-fill-danger-loud-resting",
            "--ha-color-text-primary",
            "--ha-color-text-secondary",
            "--ha-color-text-disabled",
            "--ha-color-on-primary-loud",
        )
        for token in expected:
            with self.subTest(token=token):
                self.assertIn(token, self.source)
        self.assertIn("--primary-color,#03a9f4", self.source)
        self.assertIn("--success-color,#168447", self.source)
        self.assertIn("--zp-text-on-primary:var(--ha-color-on-primary-loud,var(--text-primary-color,#fff))", self.source)
        self.assertNotIn("--zp-text-on-primary:var(--ha-color-on-primary-normal", self.source)
        self.assertIn("--warning-color,#b7791f", self.source)
        self.assertIn("--error-color,#cf4545", self.source)

    def test_mobile_label_details_layout_stacks_actions_without_overlap(self):
        for rule in (
            ".label-actions{display:block;width:100%;min-width:0}",
            ".label-action-editor{display:flex;flex-direction:column;align-items:stretch;min-width:0}",
            ".label-no-action{display:block;width:100%;max-width:100%;box-sizing:border-box",
            ".label-details{clear:both;position:relative;display:block;width:100%;min-width:0;box-sizing:border-box",
            ".label-details>summary{cursor:pointer;font-weight:600;min-height:36px;display:flex;flex-wrap:wrap",
        ):
            with self.subTest(rule=rule):
                self.assertIn(rule, self.source)

    def test_typography_tokens_cover_body_heading_sizes_and_weights(self):
        expected = (
            "--ha-font-family-body",
            "--ha-font-family-heading",
            "--ha-font-size-xs",
            "--ha-font-size-s",
            "--ha-font-size-m",
            "--ha-font-size-l",
            "--ha-font-size-xl",
            "--ha-font-size-2xl",
            "--ha-font-weight-body",
            "--ha-font-weight-heading",
            "--ha-font-weight-action",
            "--ha-font-weight-normal",
            "--ha-font-weight-medium",
            "--ha-font-weight-bold",
            "--ha-line-height-normal",
            "--ha-line-height-condensed",
        )
        for token in expected:
            with self.subTest(token=token):
                self.assertIn(token, self.source)
        self.assertIn("font-family:var(--zp-font-body)", self.source)
        self.assertIn("font-family:var(--zp-font-heading)", self.source)
        self.assertNotIn("--ha-font-body,var(--ha-font-family-body", self.source)

    def test_domain_state_colors_are_used_by_target_renderers(self):
        expected = (
            "--state-light-active-color",
            "--state-switch-active-color",
            "--state-cover-active-color",
            "--state-fan-active-color",
            "--state-media_player-active-color",
            "--state-lock-locked-color",
            "--state-lock-unlocked-color",
            "--state-inactive-color",
            "--state-climate-heat-color",
            "--state-climate-cool-color",
            "--state-climate-auto-color",
            "--state-climate-dry-color",
            "--state-climate-fan_only-color",
            "--state-climate-heat_cool-color",
            "--state-humidifier-on-color",
            "--state-vacuum-active-color",
            "--state-siren-active-color",
            "--state-valve-active-color",
        )
        for token in expected:
            with self.subTest(token=token):
                self.assertIn(token, self.source)
        self.assertGreaterEqual(self.source.count("domain-'+domain"), 2)
        for selector in (
            ".used-target-value.domain-light",
            ".used-target-value.domain-lock",
            ".domain-climate.hvac-heat",
            ".domain-climate.hvac-cool",
            ".used-target-value.domain-humidifier",
            ".used-target-value.domain-vacuum",
        ):
            with self.subTest(selector=selector):
                self.assertIn(selector, self.source)
        self.assertIn("target-off", self.source)

    def test_dialog_backdrop_uses_theme_token_with_safe_fallback(self):
        self.assertIn("--ha-bottom-sheet-scrim-color", self.source)
        self.assertIn("--mdc-dialog-scrim-color", self.source)
        self.assertNotIn("background:rgba(10,18,30,.58)", self.source)
        self.assertNotIn("background:rgba(0,0,0,.48)", self.source)

    def test_card_surface_tokens_and_classic_fallbacks_remain_available(self):
        expected = (
            "--ha-card-background",
            "--ha-card-border-radius",
            "--ha-card-border-color",
            "--ha-card-border-width",
            "--ha-card-box-shadow",
            "--ha-card-header-color",
            "--ha-card-header-font-family",
            "--ha-card-header-font-size",
            "--ha-card-backdrop-filter",
            "--ha-border-radius-lg",
            "--ha-space-4",
        )
        for token in expected:
            with self.subTest(token=token):
                self.assertIn(token, self.source)
        self.assertIn("--card-background-color,#fff", self.source)
        self.assertIn("--divider-color,#e0e0e0", self.source)


if __name__ == "__main__":
    unittest.main()
