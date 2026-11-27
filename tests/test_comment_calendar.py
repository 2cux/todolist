import unittest
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


class CommentCalendarTest(unittest.TestCase):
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
            localStorage.setItem('rixu.comment.v1/2024-02-29/2024-03-02T12:00:00.000Z/first', '闰日的记录');
            for (const [id, start, end] of [['晨读', '08:30', '09:00'], ['出门', '09:00', null]]) {
                localStorage.setItem('rixu.slot.v1/2024-02-29/' + start.replace(':', ''), JSON.stringify({title:id, start, end}));
            }
        }""")
        page.reload()
        return page

    def test_archived_day_drafts_and_timeline(self):
        page = self.planner(viewport={"width": 1200, "height": 820})
        menu = page.locator("#day-menu")
        expect(menu).to_be_hidden()
        expect(page.locator(".day-comments")).to_be_hidden()
        page.locator("#day-menu-toggle").click()
        month = page.get_by_label("选择年月")
        expect(month).to_have_value("2024-03")
        month.fill("2024-02")
        days = page.locator(".calendar-day")
        expect(days).to_have_count(29)
        expect(page.locator('[data-date="2024-02-01"]')).to_have_css("grid-column-start", "4")
        leap = page.get_by_role("button", name="2024年2月29日 星期四，有评论")
        leap.click()
        expect(page.locator("#comment-list p")).to_have_text("闰日的记录")
        expect(leap).to_have_attribute("aria-pressed", "true")
        draft = page.get_by_role("textbox", name="当天评论")
        draft.fill("准备再写一条")
        page.locator('[data-date="2024-02-28"]').click()
        expect(draft).to_have_value("")
        expect(page.locator("#comment-empty")).to_be_visible()
        leap.click()
        expect(draft).to_have_value("准备再写一条")
        draft.press("Enter")
        expect(page.locator("#comment-list p")).to_have_text(["准备再写一条", "闰日的记录"])
        page.keyboard.press("Escape")
        expect(menu).to_be_hidden()
        expect(page.locator(".slot-point .slot-title")).to_have_text("出门")
        expect(page.locator(".slot-row:not(.slot-point) .slot-title")).to_have_text("晨读")
        page.reload()
        expect(menu).to_be_hidden()
        expect(page.locator("#tab-date")).to_have_attribute("datetime", "2024-02-29")
        page.locator("#day-menu-toggle").click()
        expect(month).to_have_value("2024-02")
        expect(page.locator("#comment-list li")).to_have_count(2)

    def test_year_jump_and_keyboard_selection_on_phone(self):
        page = self.planner(viewport={"width": 390, "height": 667}, is_mobile=True, has_touch=True)
        page.locator("#day-menu-toggle").tap()
        month = page.get_by_label("选择年月")
        month.fill("2023-12")
        last = page.locator('[data-date="2023-12-31"]')
        last.tap()
        expect(page.locator("#selected-date")).to_have_attribute("datetime", "2023-12-31")
        last.press("ArrowRight")
        first = page.locator('[data-date="2024-01-01"]')
        expect(first).to_be_focused()
        expect(month).to_have_value("2024-01")
        first.press("Enter")
        expect(page.locator("#selected-date")).to_have_attribute("datetime", "2024-01-01")
        page.get_by_role("textbox", name="当天评论").fill("元旦")
        page.locator("#save-comment").tap()
        expect(first).to_have_accessible_name("2024年1月1日 星期一，有评论")
        expect(page.locator("#comment-list p")).to_have_text("元旦")
        self.assertTrue(page.locator("#day-menu").evaluate("m => m.scrollWidth <= m.clientWidth && document.documentElement.scrollWidth <= innerWidth"))

    def test_new_comment_from_another_tab_marks_the_browsed_month(self):
        page = self.planner()
        page.locator("#day-menu-toggle").click()
        page.get_by_role("button", name="上个月").click()
        peer = page.context.new_page()
        peer.goto(page.url)
        key = "rixu.comment.v1/2024-02-12/2024-03-05T08:30:00.000Z/other"
        peer.evaluate("(key) => localStorage.setItem(key, '另一页写的评论')", key)
        marked = page.get_by_role("button", name="2024年2月12日 星期一，有评论")
        expect(marked).to_be_visible()
        marked.click()
        expect(page.locator("#comment-list p")).to_have_text("另一页写的评论")
        peer.evaluate("key => localStorage.removeItem(key)", key)
        expect(marked).to_have_count(0)
        expect(page.locator("#comment-empty")).to_be_visible()
