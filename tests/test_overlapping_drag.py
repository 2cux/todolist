import unittest
from pathlib import Path

from playwright.sync_api import sync_playwright


class OverlappingDragTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.playwright = sync_playwright().start()
        cls.addClassCleanup(cls.playwright.stop)
        cls.browser = cls.playwright.chromium.launch()
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        context = self.browser.new_context(viewport={"width": 1100, "height": 960}, reduced_motion="reduce")
        self.addCleanup(context.close)
        self.page = context.new_page()
        self.page.set_default_timeout(6000)
        self.page.goto((Path(__file__).resolve().parents[1] / "index.html").as_uri())

    def card(self, title):
        return self.page.locator(".slot-row").filter(has=self.page.get_by_text(title, exact=True))

    def add(self, title, end, source=None, start="05:00"):
        button = self.card(source).locator(".slot-add") if source else self.page.locator('.time-cell[data-minute="300"]')
        button.click()
        self.page.get_by_role("textbox", name="计划内容", exact=True).fill(title)
        self.page.locator("#kind-period").check()
        self.page.locator("#slot-start").fill(start)
        self.page.locator("#slot-end").fill(end)
        self.page.locator("#save-slot").click()
        self.page.locator("#slot-dialog").wait_for(state="hidden")

    def snapshot(self):
        return self.page.locator(".slot-row").evaluate_all("""rows => Object.fromEntries(rows.map(row => [
            row.querySelector('.slot-title').textContent, {
                key: row.dataset.key,
                saved: JSON.parse(localStorage.getItem(row.dataset.key)),
                range: row.querySelector('.slot-range').textContent,
                tone: row.dataset.tone,
                x: row.offsetLeft, y: row.offsetTop, width: row.offsetWidth, height: row.offsetHeight
            }
        ]))""")

    def drag(self, title, handle, across, target_minute, cancel=False):
        before = self.snapshot()
        columns = sorted(before.values(), key=lambda entry: entry["x"])
        for left, right in zip(columns, columns[1:]):
            self.assertLessEqual(left["x"] + left["width"], right["x"])
        card = self.card(title)
        grip = card.locator(handle).bounding_box()
        other = self.card(across).bounding_box()
        target = self.page.locator(f'.time-cell[data-minute="{target_minute}"]').bounding_box()
        x = other["x"] + other["width"] / 2
        y = target["y"]
        mouse = self.page.mouse
        mouse.move(grip["x"] + grip["width"] / 2, grip["y"] + grip["height"] / 2)
        mouse.down()
        mouse.move(x, y + 18, steps=3)
        mouse.move(x, y, steps=2)
        during = self.snapshot()
        self.assertEqual(self.page.locator(".is-dragging").get_attribute("data-key"), before[title]["key"])
        self.assertEqual(during[title]["key"], before[title]["key"])
        self.assertEqual(during[title]["saved"], before[title]["saved"])
        self.assertNotEqual(during[title]["range"], before[title]["range"])
        if handle != ".slot-edit":
            start, end = during[title]["range"].split(" – ")
            readout = self.page.locator("#ruler-readout > :last-child").text_content()
            self.assertEqual(readout, start if "start" in handle else end)
        if cancel:
            self.page.keyboard.press("Escape")
        mouse.up()
        after = self.snapshot()
        self.assertFalse(self.page.locator("#slot-dialog").is_visible())
        for peer in before.keys() - {title}:
            self.assertEqual(before[peer], during[peer])
            self.assertEqual(before[peer], after[peer])
        if cancel:
            self.assertEqual(before[title]["saved"], after[title]["saved"])
        else:
            for field in ("key", "x", "width", "tone"):
                self.assertEqual(before[title][field], after[title][field])
            saved = after[title]["saved"]
            self.assertEqual(during[title]["range"], f"{saved['start']} – {saved['end']}")
            self.assertEqual(during[title]["range"], after[title]["range"])
        card.evaluate("row => Promise.allSettled(row.getAnimations().map(animation => animation.finished))")
        settled = self.snapshot()
        if cancel:
            self.assertEqual(before, settled)
        return settled

    def test_resize_past_the_other_end(self):
        self.add("跑步", "08:51")
        self.add("起床", "06:43", source="跑步")
        moved = self.drag("起床", '[data-edge="end"]', "跑步", 600)
        self.assertEqual(moved["起床"]["range"], "05:00 – 10:00")
        self.assertEqual(moved["跑步"]["range"], "05:00 – 08:51")
        moved = self.drag("起床", '[data-edge="end"]', "跑步", 390)
        self.assertEqual(moved["起床"]["range"], "05:00 – 06:30")
        moved = self.drag("跑步", '[data-edge="start"]', "起床", 330)
        self.page.reload()
        reopened = self.snapshot()
        for title in moved:
            for field in ("key", "saved", "range", "x", "tone"):
                self.assertEqual(moved[title][field], reopened[title][field])

    def test_identical_ranges_and_cross_column_release(self):
        for title, source in [("一", None), ("二", "一"), ("三", "一")]:
            self.add(title, "08:00", source)
        self.page.emulate_media(reduced_motion="no-preference")
        self.drag("二", ".slot-edit", "三", 450, cancel=True)
        self.drag("一", ".slot-edit", "三", 450)
        self.drag("三", '[data-edge="end"]', "二", 360)

    def test_overlap_transition_reverses_and_survives_release(self):
        self.add("早场", "08:00")
        self.add("晚场", "13:00", source="早场", start="10:00")
        self.page.emulate_media(reduced_motion="no-preference")
        early, late = self.card("早场"), self.card("晚场")
        wide = late.bounding_box()["width"]
        self.page.evaluate("""([early, late]) => {
            window.visibleSize = () => [document.getElementById(late).offsetWidth,
                                        document.getElementById(early).offsetHeight];
            for (const type of ["pointermove", "pointerup"]) {
                document.addEventListener(type, () => window.beforePointer = visibleSize(), true);
                document.addEventListener(type, () => window.afterPointer = visibleSize());
            }
        }""", [early.get_attribute("id"), late.get_attribute("id")])
        mouse = self.page.mouse

        def grab_end():
            edge = early.locator('[data-edge="end"]').bounding_box()
            x = edge["x"] + edge["width"] / 2
            mouse.move(x, edge["y"] + edge["height"] / 2)
            mouse.down()
            return x

        def move_to(minute):
            tick = self.page.locator(f'.time-cell[data-minute="{minute}"]').bounding_box()
            mouse.move(x, tick["y"])

        def wait_for_partial_width():
            self.page.wait_for_function(
                "w => visibleSize()[0] < w * .93 && visibleSize()[0] > w * .55", arg=wide)

        x = grab_end()
        move_to(660)
        wait_for_partial_width()
        move_to(540)
        before, after = self.page.evaluate("[beforePointer, afterPointer]")
        self.assertAlmostEqual(before[0], after[0], delta=2)
        self.page.wait_for_function("w => visibleSize()[0] >= w - 1", arg=wide)
        move_to(660)
        wait_for_partial_width()
        mouse.up()
        before, after = self.page.evaluate("[beforePointer, afterPointer]")
        self.assertAlmostEqual(before[0], after[0], delta=2)
        self.page.wait_for_function("w => visibleSize()[0] <= w / 2", arg=wide)
        self.assertEqual(early.locator(".slot-range").inner_text(), "05:00 – 11:00")
        self.assertEqual(late.locator(".slot-range").inner_text(), "10:00 – 13:00")

        # Dropping a tiny interval animates back to its readable card height.
        x = grab_end()
        move_to(330)
        mouse.up()
        before, after = self.page.evaluate("[beforePointer, afterPointer]")
        self.assertAlmostEqual(before[1], after[1], delta=2)
        self.page.wait_for_function("small => visibleSize()[1] > small + 10", arg=before[1])
        self.assertEqual(early.locator(".slot-range").inner_text(), "05:00 – 05:30")

    def test_three_columns_on_phone_with_reduced_motion(self):
        self.page.set_viewport_size({"width": 390, "height": 780})
        self.add("跑步", "09:00")
        self.add("散步", "09:00", source="跑步")
        self.add("阅读", "14:00", source="跑步", start="11:00")
        before = self.snapshot()
        edge = self.card("阅读").locator('[data-edge="start"]').bounding_box()
        tick = self.page.locator('.time-cell[data-minute="420"]').bounding_box()
        x = edge["x"] + edge["width"] / 2
        self.page.mouse.move(x, edge["y"] + edge["height"] / 2)
        self.page.mouse.down()
        self.page.mouse.move(x, tick["y"])
        during = self.snapshot()
        self.assertEqual(len({entry["x"] for entry in during.values()}), 3)
        self.assertEqual(during["阅读"]["range"], "07:00 – 14:00")
        self.assertTrue(self.card("阅读").evaluate("row => row.classList.contains('is-dragging')"))
        self.assertEqual(self.card("跑步").evaluate("row => row.getAnimations().length"), 0)
        self.page.keyboard.press("Escape")
        self.page.mouse.up()
        self.assertEqual(before, self.snapshot())


if __name__ == "__main__":
    unittest.main()
