import unittest
from pathlib import Path

from playwright.sync_api import sync_playwright


class TimePointTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.playwright = sync_playwright().start()
        cls.addClassCleanup(cls.playwright.stop)
        cls.browser = cls.playwright.chromium.launch()
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        self.page = self.browser.new_page(viewport={"width": 1000, "height": 900}, reduced_motion="reduce")
        self.addCleanup(self.page.close)
        self.page.set_default_timeout(5000)
        self.page.goto((Path(__file__).resolve().parents[1] / "index.html").as_uri())

    def tick(self, minute):
        return self.page.locator(f'.time-cell[data-minute="{minute}"] .tick-label')

    def row(self, title):
        return self.page.locator(".slot-row").filter(has=self.page.get_by_text(title, exact=True))

    def saved(self, title):
        return self.row(title).evaluate("row => JSON.parse(localStorage.getItem(row.dataset.key))")

    def save(self, title):
        self.page.get_by_role("textbox", name="计划内容", exact=True).fill(title)
        self.page.locator("#save-slot").click()
        self.assertTrue(self.page.locator("#slot-dialog").is_hidden())

    def drag_point_to(self, title, minute):
        grip = self.row(title).locator(".slot-edit").bounding_box()
        x, y = grip["x"] + 7, grip["y"] + grip["height"] / 2
        self.page.mouse.move(x, y)
        self.page.mouse.down()
        self.page.mouse.move(x, self.tick(minute).bounding_box()["y"], steps=5)
        self.page.mouse.up()

    def seed_day(self, events):
        self.page.evaluate("""events => {
            const date = "2026-11-27";
            history.replaceState({plannerDate: date}, "");
            events.forEach(([title, start, end, note], index) => {
                localStorage.setItem("rixu.slot.v1/" + date + "/" + index, JSON.stringify({title, start, end, note}));
            });
        }""", events)
        self.page.reload()

    def test_click_and_move_one_time(self):
        self.tick(390).click()
        self.assertTrue(self.page.locator("#kind-point").is_checked())
        self.assertEqual(self.page.get_by_label("发生时间").input_value(), "06:30")
        self.assertTrue(self.page.locator("#slot-end").is_hidden())
        self.assertTrue(self.page.locator("#slot-end").is_disabled())
        self.assertEqual(self.page.get_by_role("textbox", name="备注").count(), 0)
        self.save("起床")
        self.page.reload()
        point = self.row("起床")
        self.assertEqual(point.locator(".slot-range").inner_text(), "06:30")
        self.assertEqual(point.locator(".slot-edge").count(), 0)
        self.assertIsNone(self.saved("起床")["end"])
        self.assertEqual(self.page.locator(".has-plan").count(), 0)

        self.drag_point_to("起床", 480)
        saved = self.saved("起床")
        self.assertEqual((saved["start"], saved["end"]), ("08:00", None))
        self.assertNotIn("note", saved)
        self.assertEqual(point.get_by_role("checkbox", include_hidden=True).count(), 0)

    def test_edit_event_with_legacy_note(self):
        self.seed_day([("晨读", "07:00", "08:00", "带上书")])
        row = self.row("晨读")
        edit = row.locator(".slot-edit")
        self.assertNotIn("带上书", row.text_content())
        self.assertNotIn("带上书", edit.get_attribute("title"))
        edit.click()
        self.assertEqual(self.page.get_by_role("textbox", name="备注").count(), 0)
        self.save("读书")
        self.assertEqual(self.saved("读书")["note"], "带上书")

    def test_first_click_at_confirm_edge_creates_and_edits(self):
        self.page.emulate_media(reduced_motion="no-preference")
        self.tick(390).click()
        title = self.page.get_by_role("textbox", name="计划内容", exact=True)
        confirm = self.page.locator("#save-slot")
        title.fill("晨读")
        confirm.click(position={"x": 40, "y": 4}, delay=120)
        self.assertTrue(self.page.locator("#slot-dialog").is_hidden())
        row = self.row("晨读")
        key = row.get_attribute("data-key")

        row.locator(".slot-edit").click()
        title.fill("读书")
        confirm.click(position={"x": 40, "y": confirm.bounding_box()["height"] - 4}, delay=120)
        self.assertTrue(self.page.locator("#slot-dialog").is_hidden())
        self.page.reload()
        self.assertEqual(self.page.locator(".slot-row").count(), 1)
        self.assertEqual(self.row("读书").get_attribute("data-key"), key)

    def test_confirm_keeps_rescheduled_event_in_view(self):
        self.page.set_viewport_size({"width": 960, "height": 390})
        self.page.emulate_media(reduced_motion="no-preference")
        self.seed_day([("阅读", "01:00", None)])
        row = self.row("阅读")
        row.locator(".slot-edit").click()
        self.page.locator("#slot-start").fill("23:00")
        self.save("阅读")
        self.assertEqual(self.saved("阅读")["start"], "23:00")
        self.assertTrue(row.evaluate("card => card.contains(document.activeElement)"))
        row.evaluate("card => Promise.all(card.getAnimations().map(animation => animation.finished))")
        card = row.bounding_box()
        view = self.page.locator("#timeline-scroll").bounding_box()
        self.assertLess(card["y"], view["y"] + view["height"])
        self.assertGreater(card["y"] + card["height"], view["y"])

    def test_add_menu_and_optional_end(self):
        self.page.locator("#day-menu-toggle").click()
        self.page.locator("#add-slot").click()
        self.assertTrue(self.page.locator("#kind-point").is_checked())
        self.page.locator("#kind-period").check()
        self.page.locator("#slot-start").fill("23:45")
        self.assertEqual(self.page.locator("#slot-end").input_value(), "00:15")
        self.assertTrue(self.page.locator("#time-hint").is_visible())
        self.page.locator("#slot-end").fill("00:20")
        self.page.locator("#slot-start").fill("23:50")
        self.assertEqual(self.page.locator("#slot-end").input_value(), "00:20")
        self.page.locator("#kind-point").check()
        self.assertTrue(self.page.locator("#time-hint").is_hidden())
        self.save("关灯")
        self.assertIsNone(self.saved("关灯")["end"])
        self.assertEqual(self.page.locator(".has-plan").count(), 0)

    def test_drag_selection_and_convert_in_both_directions(self):
        first, last = self.tick(360).bounding_box(), self.tick(390).bounding_box()
        x = first["x"] + first["width"] / 2
        self.page.mouse.move(x, first["y"] + 2)
        self.page.mouse.down()
        self.page.mouse.move(x, last["y"] + last["height"] / 2, steps=5)
        self.page.mouse.up()
        self.assertTrue(self.page.locator("#kind-period").is_checked())
        self.assertEqual(self.page.get_by_label("开始时间").input_value(), "06:00")
        self.assertEqual(self.page.get_by_label("结束时间").input_value(), "07:00")
        self.save("阅读")

        self.row("阅读").locator(".slot-edit").click()
        self.page.locator("#kind-point").check()
        self.save("打开书")
        self.assertIsNone(self.saved("打开书")["end"])
        self.row("打开书").locator(".slot-edit").click()
        self.page.locator("#kind-period").check()
        self.page.locator("#slot-end").fill("07:15")
        self.save("阅读")
        self.assertEqual(self.row("阅读").locator(".slot-range").inner_text(), "06:00 – 07:15")
        self.assertEqual(self.row("阅读").get_by_role("checkbox", include_hidden=True).count(), 0)

    def test_time_fields_reverse_from_the_visible_layout(self):
        self.page.emulate_media(reduced_motion="no-preference")
        for width in (850, 320):
            with self.subTest(width=width):
                self.page.set_viewport_size({"width": width, "height": 800})
                self.tick(390).click()
                sample = self.page.evaluate("""() => {
                    const timing = document.getElementById('event-timing');
                    const end = document.getElementById('end-field');
                    const dimension = innerWidth < 350 ? 'height' : 'width';
                    const size = () => end.getBoundingClientRect()[dimension];
                    const animations = () => timing.getAnimations({subtree: true});
                    function seek(progress) {
                        for (const animation of animations()) {
                            animation.pause();
                            animation.currentTime = animation.effect.getTiming().duration * progress;
                        }
                    }
                    document.getElementById('kind-period').click();
                    size();
                    seek(.45);
                    const opening = size();
                    document.getElementById('kind-point').click();
                    const reversed = size();
                    const disabled = document.getElementById('slot-end').disabled && end.inert;
                    for (const animation of animations()) animation.finish();
                    return {opening, reversed, disabled, closed: size()};
                }""")
                self.assertGreater(sample["opening"], 5)
                self.assertAlmostEqual(sample["reversed"], sample["opening"], delta=1)
                self.assertTrue(sample["disabled"])
                self.assertAlmostEqual(sample["closed"], 0, delta=1)
                self.page.keyboard.press("Escape")

    def test_converted_row_crossfades_after_confirmation(self):
        self.page.emulate_media(reduced_motion="no-preference")
        self.seed_day([("起床", "06:30", None)])
        for mode in ("period", "point"):
            self.row("起床").locator(".slot-edit").click()
            self.page.locator(f"#kind-{mode}").check()
            self.page.evaluate("""() => {
                window.cardBlend = null;
                const old = document.getElementById('slot-fades');
                old.addEventListener('animationstart', () => {
                    const live = document.querySelector('#slot-list .slot-row');
                    window.cardBlend = {
                        visibleTimeline: !document.getElementById('slot-dialog').open,
                        wasPoint: old.firstElementChild.classList.contains('slot-point'),
                        isPoint: live.classList.contains('slot-point'),
                        blending: live.getAnimations().some(a => a.transitionProperty === 'opacity'),
                        interactiveRows: document.querySelectorAll('#slot-list .slot-row').length
                    };
                }, {once: true});
            }""")
            self.save("起床")
            self.page.wait_for_function("window.cardBlend && !document.querySelector('#slot-fades > *')")
            self.assertEqual(self.page.evaluate("window.cardBlend"), {
                "visibleTimeline": True, "wasPoint": mode == "period", "isPoint": mode == "point",
                "blending": True, "interactiveRows": 1,
            })

    def test_boundary_point_leaves_successive_periods_in_one_lane(self):
        self.page.set_viewport_size({"width": 390, "height": 640})
        self.seed_day([("错题", "08:00", "11:00"), ("晨练", "06:30", "08:30"), ("提醒", "08:00", None)])
        self.row("晨练").locator(".slot-edit").click()
        self.page.locator("#slot-end").fill("08:00")
        self.save("晨练")

        first, second, pin = (self.row(title).bounding_box() for title in ("晨练", "错题", "提醒"))
        self.assertEqual(first["x"], second["x"])
        self.assertEqual(first["width"], second["width"])
        self.assertLess(first["y"] + first["height"], second["y"])
        self.assertLessEqual(pin["x"] + pin["width"], first["x"])

    def test_stacked_points_beside_a_period_on_mobile(self):
        self.page.set_viewport_size({"width": 360, "height": 780})
        self.seed_day([("晨间安排", "06:00", "07:00"), ("起床", "06:30", None), ("喝水", "06:31", None)])
        self.row("起床").locator(".slot-add").click()
        self.assertTrue(self.page.locator("#kind-point").is_checked())
        self.assertEqual(self.page.locator("#slot-start").input_value(), "06:30")
        self.save("拉开窗帘")
        first, second, third = (self.row(t).bounding_box() for t in ["起床", "拉开窗帘", "喝水"])
        period = self.row("晨间安排").bounding_box()
        self.assertAlmostEqual(first["y"] + first["height"] / 2, self.tick(390).bounding_box()["y"], delta=1)
        self.assertEqual(first["x"], second["x"])
        self.assertLessEqual(first["y"] + first["height"], second["y"] + 0.1)
        self.assertLessEqual(second["y"] + second["height"], third["y"] + 0.1)
        self.assertLessEqual(first["x"] + first["width"], period["x"])
        self.assertLessEqual(period["x"] + period["width"], 360)
        self.row("拉开窗帘").locator(".slot-edit").click()
        self.assertEqual(self.page.locator("#slot-start").input_value(), "06:30")
        self.page.keyboard.press("Escape")
        self.drag_point_to("拉开窗帘", 480)
        self.assertEqual(self.saved("拉开窗帘")["start"], "08:00")
        self.assertEqual(self.saved("起床")["start"], "06:30")

    def test_midnight_points_and_legacy_periods(self):
        self.seed_day([("零点", "00:00", None), ("全天", "00:00", "00:00"),
                       ("日终", "23:59", None), ("值班", "23:45", "00:15")])
        self.assertEqual(self.row("零点").locator(".slot-range").inner_text(), "00:00")
        self.assertEqual(self.row("全天").locator(".slot-range").inner_text(), "00:00 – 24:00")
        first, last = self.row("零点").bounding_box(), self.row("日终").bounding_box()
        self.assertGreaterEqual(first["y"], self.page.locator("#time-grid").bounding_box()["y"])
        self.assertLessEqual(last["y"] + last["height"], self.page.locator("#timeline-end").bounding_box()["y"] + 1)
        self.page.locator("#day-menu-toggle").click()
        self.page.locator("#next-day").click()
        self.assertEqual(self.page.locator(".slot-row").count(), 1)
        self.assertEqual(self.row("值班").locator(".slot-range").inner_text(), "前一天 23:45 – 00:15")
