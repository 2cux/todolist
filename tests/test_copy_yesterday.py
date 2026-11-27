import unittest
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


class CopyYesterdayTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        playwright = sync_playwright().start()
        cls.addClassCleanup(playwright.stop)
        cls.browser = playwright.chromium.launch()
        cls.addClassCleanup(cls.browser.close)

    def planner(self, **options):
        context = self.browser.new_context(locale="zh-CN", **options)
        self.addCleanup(context.close)
        page = context.new_page()
        page.goto((Path(__file__).resolve().parents[1] / "index.html").as_uri())
        page.evaluate("""() => {
            history.replaceState({plannerDate: '2024-03-01'}, '');
            for (const [date, id, title, start, end] of [
                ['2024-02-28', 'old', '前晚值班', '23:00', '06:00'],
                ['2024-02-29', 'point', '起床', '07:00', null],
                ['2024-02-29', 'period', '晨读', '07:00', '08:00'],
                ['2024-02-29', 'night', '夜班', '22:00', '06:00'],
            ]) {
                localStorage.setItem('rixu.slot.v1/' + date + '/' + id,
                    JSON.stringify({title, start, end, done: true, note: '旧备注'}));
            }
            localStorage.setItem('rixu.comment.v1/2024-02-29/2024-02-29T12:00:00Z/a', '昨天的评论');
            localStorage.setItem('rixu.comment.v1/2024-03-01/2024-03-01T12:00:00Z/b', '今天的评论');
        }""")
        page.reload()
        return page

    def records(self, page, date):
        return page.evaluate("""date => Object.entries(localStorage)
            .filter(([key]) => key.startsWith('rixu.slot.v1/' + date + '/'))
            .map(([, value]) => JSON.parse(value)).sort((a, b) => a.title.localeCompare(b.title))""", date)

    def test_copies_events_starting_yesterday_as_independent_plans(self):
        page = self.planner()
        copy = page.get_by_role("button", name="和昨天的作息一样")
        originals = self.records(page, "2024-02-29")
        expect(page.locator("#slot-list .slot-range")).to_have_text("前一天 22:00 – 06:00")
        expect(copy).to_be_enabled()
        copy.click(delay=80)
        expect(page.locator("#slot-list .slot-row")).to_have_count(4)
        expect(copy).to_be_hidden()
        page.reload()
        expect(copy).to_be_hidden()
        self.assertEqual(self.records(page, "2024-03-01"), [dict(slot, done=False) for slot in originals])

        page.get_by_role("button", name="编辑时间点 07:00 起床").click()
        page.get_by_role("textbox", name="计划内容").fill("今天晚起")
        page.locator("#save-slot").click()
        self.assertEqual(self.records(page, "2024-02-29"), originals)
        page.locator("#day-menu-toggle").click()
        expect(page.locator("#comment-list p")).to_have_text("今天的评论")

    def test_new_day_and_deliberately_cleared_day_on_phone(self):
        page = self.planner(viewport={"width": 390, "height": 667}, is_mobile=True,
                            has_touch=True, reduced_motion="reduce")
        copy = page.get_by_role("button", name="和昨天的作息一样")
        page.locator("#day-menu-toggle").tap()
        page.locator("#next-day").tap()
        expect(copy).to_be_visible()
        expect(copy).to_be_disabled()
        page.locator("#previous-day").tap()
        expect(copy).to_be_enabled()
        menu = page.locator("#day-menu").bounding_box()
        self.assertLessEqual(menu["y"] + menu["height"], copy.bounding_box()["y"])
        page.locator("#add-slot").tap()
        page.get_by_role("textbox", name="计划内容").fill("临时安排")
        page.locator("#save-slot").tap()
        expect(copy).to_be_hidden()
        page.get_by_role("button", name="编辑时间点", exact=False).tap()
        page.locator("#delete-slot").tap()
        page.reload()
        expect(copy).to_be_hidden()
        self.assertEqual(self.records(page, "2024-03-01"), [])

    def test_partial_write_can_be_retried_with_keyboard_and_touch(self):
        page = self.planner(viewport={"width": 390, "height": 667}, is_mobile=True, has_touch=True)
        page.evaluate("""() => {
            const write = Storage.prototype.setItem;
            let writes = 0;
            Storage.prototype.setItem = function (key, value) {
                if (key.startsWith('rixu.slot.v1/2024-03-01/') && ++writes === 2) {
                    throw new DOMException('Storage full', 'QuotaExceededError');
                }
                return write.call(this, key, value);
            };
        }""")
        copy = page.get_by_role("button", name="和昨天的作息一样")
        page.locator("#day-menu-toggle").focus()
        page.keyboard.press("Shift+Tab")
        expect(copy).to_be_focused()
        page.keyboard.press("Enter")
        expect(page.locator("#toast-text")).to_contain_text("未能复制")
        self.assertEqual(self.records(page, "2024-03-01"), [])
        expect(copy).to_be_enabled()
        self.assertTrue(copy.evaluate("""button => {
            const r = button.getBoundingClientRect();
            return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === button.getRootNode().host;
        }"""))
        page.locator("#day-menu-toggle").tap()
        copy.tap()
        expect(page.locator("#day-menu")).to_be_hidden()
        expect(page.locator("#toast")).to_be_hidden()
        expect(copy).to_be_hidden()
        self.assertEqual(len(self.records(page, "2024-03-01")), 3)
        self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))

    def test_copy_rechecks_an_edited_day_and_updates_other_tabs(self):
        page = self.planner()
        peer = page.context.new_page()
        peer.goto(page.url)
        peer.evaluate("history.replaceState({plannerDate: '2024-03-01'}, '')")
        peer.reload()
        copy = page.get_by_role("button", name="和昨天的作息一样")
        peer_copy = peer.get_by_role("button", name="和昨天的作息一样")
        expect(peer_copy).to_be_enabled()
        # The writing page gets no storage event, so its still-visible button has stale data.
        page.evaluate("""localStorage.setItem('rixu.slot.v1/2024-03-01/manual',
            JSON.stringify({title:'当天已有安排', start:'10:00', end:null}))""")
        expect(peer_copy).to_be_hidden()
        expect(copy).to_be_enabled()
        copy.click()
        expect(copy).to_be_hidden()
        self.assertEqual([slot["title"] for slot in self.records(page, "2024-03-01")], ["当天已有安排"])

    def test_unopened_day_keeps_its_snapshot_until_conflict_refresh(self):
        page = self.planner()
        key = "rixu.slot.v1/2024-03-03/archive"
        page.evaluate("""key => {
            localStorage.setItem(key, JSON.stringify({title:'原记录', start:'08:00', end:null, note:'旧备注'}));
            localStorage.setItem('rixu.slot.v1/2024-03-02/broken', '{');
        }""", key)
        page.reload()
        # Simulate a missed notification before either archived day has been opened.
        page.evaluate("""key => {
            const slot = JSON.parse(localStorage.getItem(key));
            localStorage.setItem(key, JSON.stringify({...slot, title:'已更新'}));
        }""", key)
        page.locator("#day-menu-toggle").click()
        page.locator("#next-day").click()
        expect(page.locator("#slot-list .slot-row")).to_have_count(0)
        expect(page.locator("#copy-yesterday")).to_be_visible()
        expect(page.get_by_role("button", name="和昨天的作息一样")).to_be_disabled()
        page.locator("#next-day").click()
        page.keyboard.press("Escape")
        page.get_by_role("button", name="编辑时间点 08:00 原记录").click()
        page.get_by_role("textbox", name="计划内容").fill("我的编辑")
        page.locator("#save-slot").click()
        expect(page.locator("#form-error")).to_have_text("这个事件已在另一页修改，请重新打开后编辑。")
        page.keyboard.press("Escape")
        expect(page.locator("#slot-list .slot-title")).to_have_text("已更新")
        self.assertEqual(self.records(page, "2024-03-03")[0]["note"], "旧备注")
