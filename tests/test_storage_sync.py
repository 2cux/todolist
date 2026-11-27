import unittest
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


class StorageSyncTest(unittest.TestCase):
    today = "rixu.slot.v1/2024-03-01/"
    yesterday = "rixu.slot.v1/2024-02-29/"

    @classmethod
    def setUpClass(cls):
        playwright = sync_playwright().start()
        cls.addClassCleanup(playwright.stop)
        cls.browser = playwright.chromium.launch()
        cls.addClassCleanup(cls.browser.close)

    def planners(self, records):
        context = self.browser.new_context(locale="zh-CN", reduced_motion="reduce")
        self.addCleanup(context.close)
        context.add_init_script("history.replaceState({plannerDate:'2024-03-01'}, '')")
        url = (Path(__file__).resolve().parents[1] / "index.html").as_uri()
        page = context.new_page()
        page.goto(url)
        page.evaluate("""rows => {
            for (const [key, value] of rows) localStorage.setItem(key, JSON.stringify(value));
        }""", records)
        page.reload()
        peer = context.new_page()
        peer.goto(url)
        return page, peer

    def test_title_update_reads_one_value_and_retime_reads_only_visible_dates(self):
        key = self.today + "a"
        page, peer = self.planners([
            (key, {"title": "原记录", "start": "08:00", "end": None}),
            (self.yesterday + "b", {"title": "夜班", "start": "23:00", "end": "01:00"}),
            ("rixu.slot.v1/2024-02-20/archive", {"title": "归档", "start": "12:00", "end": None}),
        ])
        page.evaluate("""() => {
            window.reads = [];
            window.enumerations = 0;
            const keys = Object.keys;
            Object.keys = function (value) {
                if (value === localStorage) enumerations++;
                return keys(value);
            };
            const getItem = Storage.prototype.getItem;
            Storage.prototype.getItem = function (key) {
                reads.push(key);
                return getItem.call(this, key);
            };
        }""")
        peer.evaluate("""key => localStorage.setItem(key,
            JSON.stringify({title:'已更新',start:'08:00',end:null}))""", key)
        titles = page.locator("#slot-list .slot-title")
        expect(titles).to_have_text(["夜班", "已更新"])
        self.assertEqual(page.evaluate("reads"), [key])

        # An older notification can arrive after this value has already changed.
        page.evaluate("""key => dispatchEvent(new StorageEvent('storage', {
            key, newValue:null, storageArea:localStorage
        }))""", key)
        page.wait_for_function("reads.length >= 2")
        expect(titles).to_have_text(["夜班", "已更新"])
        self.assertEqual(page.evaluate("reads"), [key, key])
        self.assertEqual(page.evaluate("enumerations"), 0)

        page.evaluate("reads.length = 0")
        peer.evaluate("""key => localStorage.setItem(key,
            JSON.stringify({title:'改时',start:'08:30',end:null}))""", key)
        expect(titles).to_have_text(["夜班", "改时"])
        self.assertCountEqual(page.evaluate("reads"), [key, self.yesterday + "b"])

    def test_batched_time_changes_keep_the_reference_ruler_and_columns(self):
        times = [("00:00", None), ("06:30", "07:00"), ("08:00", "10:00"), ("09:00", None),
                 ("09:00", "10:30"), ("12:00", None), ("17:30", "18:00"), ("23:00", "02:00")]
        records = [(self.today + str(i), dict(title=str(i), start=start, end=end))
                   for i, (start, end) in enumerate(times)]
        records.append((self.yesterday + "night", dict(title="夜班", start="23:00", end="02:00")))
        page, peer = self.planners(records)
        peer.close()
        for together in [False, True]:
            layouts = []
            for full_snapshot in [True, False]:
                page.evaluate("""rows => {
                    for (const [key,value] of rows) localStorage.setItem(key, JSON.stringify(value));
                }""", records)
                page.reload()
                page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
                layouts.append(page.evaluate("""([prefix,together,full]) => {
                    function write(id, start) {
                        const key = prefix + id, oldValue = localStorage.getItem(key);
                        const newValue = JSON.stringify({title:id, start, end:null});
                        localStorage.setItem(key, newValue);
                        return {key:full ? null : key, oldValue, newValue, storageArea:localStorage};
                    }
                    function notify(change) {
                        dispatchEvent(new StorageEvent('storage', change));
                        return [
                            [...document.querySelectorAll('.time-cell')].map(el => el.style.height),
                            [...document.querySelectorAll('#slot-list li')].map(el => [el.id, el.style.cssText])
                        ];
                    }
                    notify(write('2','08:00'));
                    const ids = ['3','5'];
                    // Storage in the receiver may already expose both writes at the first notification.
                    if (together) return ids.map(id => write(id,'08:30')).map(notify);
                    return ids.map(id => notify(write(id,'08:30')));
                }""", [self.today, together, full_snapshot]))
            with self.subTest(writes_already_visible=together):
                self.assertEqual(layouts[0], layouts[1])

    def test_copy_rollback_retry_and_clear_in_another_tab(self):
        page, peer = self.planners([
            (self.yesterday + "a", {"title": "晨读", "start": "07:00", "end": "08:00", "done": True}),
            (self.yesterday + "b", {"title": "出门", "start": "07:00", "end": None}),
            (self.yesterday + "c", {"title": "夜班", "start": "23:00", "end": "01:00"}),
        ])
        peer.evaluate("""() => {window.changes = 0; addEventListener('storage', () => changes++);}""")
        page.evaluate("""prefix => {
            const write = Storage.prototype.setItem;
            let copies = 0;
            Storage.prototype.setItem = function (key, value) {
                if (key.startsWith(prefix) && ++copies === 2) throw new DOMException('Full', 'QuotaExceededError');
                return write.call(this, key, value);
            };
        }""", self.today)
        copy = page.get_by_role("button", name="和昨天的作息一样")
        copy.click()
        expect(page.locator("#toast-text")).to_contain_text("未能复制")
        peer.wait_for_function("changes >= 2")
        titles = peer.locator("#slot-list .slot-title")
        expect(titles).to_have_text(["夜班"])
        expect(peer.get_by_role("button", name="和昨天的作息一样")).to_be_enabled()
        copy.click()
        expect(titles).to_have_text(["夜班", "晨读", "出门", "夜班"])
        expect(peer.locator("#slot-list .is-done")).to_have_count(0)

        page.evaluate("""prefix => {
            localStorage.clear();
            localStorage.setItem(prefix + 'fresh', JSON.stringify({title:'清空后写入',start:'09:00',end:null}));
        }""", self.today)
        expect(titles).to_have_text(["清空后写入"])
        page.evaluate("localStorage.clear()")
        expect(titles).to_have_count(0)
        expect(peer.get_by_role("button", name="和昨天的作息一样")).to_be_disabled()

    def test_concurrent_edit_keeps_persisted_title_and_draft(self):
        key = self.today + "a"
        original = {"title": "原记录", "start": "08:00", "end": None, "note": "旧备注", "done": True}
        page, peer = self.planners([(key, original)])
        for tab in (page, peer):
            tab.locator("#slot-list .slot-edit").click()
        draft = page.get_by_role("textbox", name="计划内容")
        draft.fill("我的草稿")
        peer.get_by_role("textbox", name="计划内容").fill("另一页先保存")
        peer.locator("#save-slot").click()
        expect(page.locator("#slot-list .slot-title")).to_have_text("另一页先保存")
        page.locator("#save-slot").click()
        expect(page.locator("#form-error")).to_have_text("这个事件已在另一页修改，请重新打开后编辑。")
        expect(draft).to_have_value("我的草稿")
        self.assertEqual(peer.evaluate("key => JSON.parse(localStorage.getItem(key))", key),
                         dict(original, title="另一页先保存"))

    def test_failed_reads_reconcile_on_the_next_notification(self):
        key = self.today + "a"
        page, peer = self.planners([(key, {"title": "已保存", "start": "08:00", "end": None})])
        page.evaluate("""() => {
            window.originalRead = Storage.prototype.getItem;
            Storage.prototype.getItem = function () { throw new DOMException('Denied', 'SecurityError'); };
        }""")
        peer.evaluate("""key => localStorage.setItem(key,
            JSON.stringify({title:'恢复后可见',start:'08:00',end:null}))""", key)
        expect(page.locator("#toast-text")).to_contain_text("无法读取")
        expect(page.locator("#slot-list .slot-title")).to_have_text("已保存")
        page.evaluate("() => {Storage.prototype.getItem = originalRead;}")
        peer.evaluate("localStorage.setItem('rixu.edited.v1/2024-03-04', '')")
        expect(page.locator("#slot-list .slot-title")).to_have_text("恢复后可见")
