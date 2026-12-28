import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { open, recordMenu, choose } from './host.mjs';

const more = '.fr-timeline-load-more button';
const search = '.fr-table-search';
const muscle = '.fr-muscle-picker input';
const chart = '.fr-trend-chart-svg:visible';
const focusKey = p => p.evaluate(() => document.activeElement?.dataset.focus);
const isFocused = (p, selector) => p.locator(selector).evaluate(el => document.activeElement === el);
const setPanel = (p, width) => p.evaluate(n => { document.querySelector('main').style.width = n + 'px'; }, width);

test('键盘分页按记录定位，跨同日分组和末页都能从首条新增内容继续浏览', async t => {
	const p = await open(t, { count: 201 });
	await p.evaluate(() => {
		seed.records[100].cells.date = date(99);
		seed.records[200].cells = { date: date(199), notes: '末页备注' };
		external(block(seed));
	});
	await p.waitForFunction(() => view.data?.records[200].cells.notes === '末页备注');
	await p.press(more, 'Enter');
	assert.equal(await focusKey(p), 'action:0:r100');
	assert.ok(await p.evaluate(() => {
		const box = document.activeElement.getBoundingClientRect();
		const clip = document.querySelector('.fr-timeline-wrap').getBoundingClientRect();
		return box.top >= clip.top && box.bottom <= clip.bottom;
	}));
	await p.keyboard.press('Tab');
	assert.equal(await focusKey(p), 'more:action:0:r100');
	await p.keyboard.press('Tab');
	assert.equal(await focusKey(p), 'action:1:r100');
	await p.press(more, 'Space');
	assert.equal(await focusKey(p), 'note:r200');
	assert.ok(await p.isHidden(more));
});

test('跨页同日保留全天训练汇总，读数、评分、备注和菜单按记录一起加载', async t => {
	const p = await open(t, { count: 102, phone: true, w: 390, h: 640 });
	await p.evaluate(() => {
		seed.records[99].cells.weight = 63;
		seed.records[100].cells = { date: date(99), weight: 76, sleepHours: 0, rating: 4, notes: '下一页备注' };
		seed.records[101].cells = { date: date(99), actions: [{ actionId: 'bench-press', action: '卧推', sets: 5 }] };
		external(block(seed));
	});
	await p.waitForFunction(() => view.data?.records[100].cells.weight === 76);
	const day = p.locator('.fr-day-group').last();
	assert.equal(await day.locator('.fr-day-total').textContent(), '3 项运动 · 12 组 · 当前显示 1 条');
	assert.equal(await p.locator('[data-source="r100"]').count(), 0);
	assert.match(await day.locator('[data-focus="reading:r99"]').getAttribute('aria-label'), /63.*7/);
	await p.press(more, 'Enter');
	assert.equal(await focusKey(p), 'reading:r100');
	assert.equal(await day.locator('.fr-day-total').textContent(), '3 项运动 · 12 组');
	const values = day.locator('.fr-day-source[data-source="r100"]');
	assert.match(await values.locator('[data-focus="reading:r100"]').getAttribute('aria-label'), /76.*0/);
	assert.equal(await values.locator('.fr-record-rating').textContent(), '★★★★');
	assert.ok(await values.locator('.fr-record-more').isVisible());
	assert.equal(await day.locator('[data-focus="note:r100"]').textContent(), '下一页备注');
	await p.keyboard.press('Enter');
	assert.equal(await p.inputValue('textarea'), '下一页备注');
	assert.equal(await p.evaluate(() => writes.length), 0);
});

test('鼠标分页保持阅读位置，同文件刷新恢复记录锚点、搜索选区和页数，切换文件重置', async t => {
	const p = await open(t, { count: 225, h: 720 });
	await p.fill(search, '卧推');
	await p.press(search, 'Enter');
	const top = () => p.locator('.fr-timeline-wrap').evaluate(el => el.scrollTop);
	await p.locator(more).scrollIntoViewIfNeeded();
	const before = await top();
	await p.click(more);
	assert.ok(Math.abs(await top() - before) < 2);
	const row = p.locator('[data-focus="action:0:r135"]');
	const y = () => row.evaluate(el => el.getBoundingClientRect().top - el.closest('.fr-timeline-wrap').getBoundingClientRect().top);
	await row.evaluate(el => el.scrollIntoView({ block: 'center' }));
	const position = await y();
	await p.evaluate(() => {
		const field = document.querySelector('.fr-table-search');
		field.focus();
		field.setSelectionRange(0, 1, 'backward');
		seed.records.unshift({ id: 'new', cells: { date: date(0), actions: ['卧推'], notes: '添加到前面' } });
		external(block(seed));
	});
	await p.waitForFunction(() => view.data?.records[0].id === 'new');
	assert.ok(Math.abs(await y() - position) < 3);
	assert.equal(await p.locator('.fr-day-group').count(), 199);
	assert.deepEqual(await p.locator(search).evaluate(el =>
		[el === document.activeElement, el.value, el.selectionStart, el.selectionEnd, el.selectionDirection]),
		[true, '卧推', 0, 1, 'backward']);
	await p.evaluate(async () => {
		files.set('另一本.md', new file.constructor('另一本.md', block(seed)));
		await plug.saveSettings({ dataFile: '另一本.md' });
	});
	assert.equal(await p.inputValue(search), '');
	assert.equal(await top(), 0);
	assert.ok(await p.isVisible(more));
	assert.match(await p.textContent('.fr-timeline-progress'), /100 \/ 226/);
});

test('加载失败后重试原文件保留筛选和分页，切换文件则从未筛选的第一页开始', async t => {
	const p = await open(t, { count: 120, dark: true });
	await p.fill(search, '卧推');
	await p.press(search, 'Enter');
	await p.click(more);
	const failLoad = async () => {
		await p.evaluate(() => external('# 损坏'));
		await p.waitForSelector('.fr-state-page');
	};
	await failLoad();
	await p.evaluate(() => { file.source = block(seed); });
	await p.getByRole('button', { name: '重新加载' }).click();
	assert.equal(await p.inputValue(search), '卧推');
	assert.equal(await p.locator('.fr-day-group').count(), 120);
	await failLoad();
	await p.evaluate(async () => {
		files.set('另一本.md', new file.constructor('另一本.md', block(seed)));
		await plug.saveSettings({ dataFile: '另一本.md' });
	});
	assert.equal(await p.inputValue(search), '');
	assert.equal(await p.locator('.fr-day-group').count(), 100);
	assert.match(await p.textContent('.fr-timeline-progress'), /100 \/ 120/);
	assert.equal(await p.locator('.fr-timeline-wrap').evaluate(el => el.scrollTop), 0);
	assert.equal(await p.evaluate(() => writes.length), 0);
});

test('肌群详情优先显示所选指标，保留最近日期、明细节点及纯名称候选', async t => {
	const p = await open(t, { w: 390, h: 760, phone: true, dark: true });
	await p.tap('.fr-stats-toggle');
	await p.getByRole('tab', { name: '肌群详情' }).tap();
	await p.tap('.fr-detail-more');
	await p.evaluate(() => { window.firstDetail = document.querySelector('.fr-detail-row'); });
	for (const [metric, first] of [['entries', '14 次'], ['days', '7 天'], ['sets', '49 组'], ['recent', '最近训练']]) {
		await p.selectOption('.fr-muscle-metric', metric);
		const summary = await p.textContent('.fr-detail-name');
		assert.ok(summary.startsWith(first), summary);
		for (const value of ['今天', '7 天', '49 组', '14 次']) assert.ok(summary.includes(value), summary);
		assert.equal(await p.locator('.fr-detail-row').count(), 10);
		assert.ok(await p.evaluate(() => firstDetail === document.querySelector('.fr-detail-row')));
		assert.equal(await p.inputValue(muscle), '胸大肌');
	}
	await p.tap(muscle);
	assert.equal(await p.getByRole('option', { name: '胸大肌', exact: true }).count(), 1);
});

test('编辑备注后保留明细展开数、两张图分别选中的日期和滚动位置，范围缩小时就近定位', async t => {
	const p = await open(t, { count: 30, range: 30, h: 680 });
	await p.getByRole('tab', { name: '肌群详情' }).click();
	await p.click('.fr-detail-more');
	await p.press(chart, 'Home');
	await p.getByRole('tab', { name: '睡眠时长' }).click();
	await p.press(chart, 'ArrowLeft');
	const reading = () => p.getAttribute(chart, 'aria-valuetext');
	const sleep = await reading();
	const scroll = () => p.locator('.fr-sidebar-body').evaluate(el => el.scrollTop);
	const before = await scroll();
	await recordMenu(p);
	await choose(p, '编辑训练记录');
	await p.fill('textarea', '仅修改备注');
	await p.click('.fr-workout-modal .mod-cta');
	await p.waitForFunction(() => !dialogs.length);
	assert.equal(await p.locator('.fr-detail-row').count(), 10);
	assert.equal(await reading(), sleep);
	assert.ok(Math.abs(await scroll() - before) < 3);
	await p.getByRole('tab', { name: '体重变化' }).click();
	assert.ok((await reading()).startsWith(await p.evaluate(() => date(29))));
	await p.selectOption('.fr-sidebar-header select', '7');
	assert.ok((await reading()).startsWith(await p.evaluate(() => date(6))));
});

test('外部刷新按日期而非序号恢复趋势点，日期移除后选择最近有效读数', async t => {
	const p = await open(t, { count: 7 });
	await p.press(chart, 'Home');
	await p.keyboard.press('ArrowRight');
	await p.keyboard.press('ArrowRight');
	const point = () => p.getAttribute(chart, 'aria-valuetext');
	await p.evaluate(() => {
		seed.records[6].cells.weight = null;
		seed.records[4].cells.weight = 63;
		external(block(seed));
	});
	await p.waitForFunction(() => view.data?.records[4].cells.weight === 63);
	assert.equal(await point(), await p.evaluate(() => date(4) + ' · 63 kg'));
	assert.ok(await isFocused(p, chart));
	await p.evaluate(() => {
		seed.records[4].cells.weight = null;
		seed.records[5].cells.weight = null;
		external(block(seed));
	});
	await p.waitForFunction(() => view.data && view.data.records[4].cells.weight === null);
	assert.ok((await point()).startsWith(await p.evaluate(() => date(3))));
});

test('跨宽窄布局保留统计操作面板、焦点和已展开明细，侧栏收起时回到展开入口', async t => {
	const p = await open(t, { panel: 1000 });
	await p.getByRole('tab', { name: '肌群详情' }).click();
	await p.click('.fr-detail-more');
	await p.fill(muscle, '肱三');
	await setPanel(p, 780);
	await p.waitForSelector('.fr-stats-toggle');
	assert.ok(await p.isVisible(muscle));
	assert.ok(await isFocused(p, muscle));
	assert.equal(await p.inputValue(muscle), '肱三');
	assert.ok(await p.getByRole('option', { name: '肱三头肌' }).isVisible());
	await p.keyboard.press('Escape');
	assert.equal(await p.inputValue(muscle), '胸大肌');
	assert.equal(await p.locator('.fr-detail-row').count(), 10);
	await p.press(chart, 'Home');
	await setPanel(p, 1000);
	await p.waitForSelector('.fr-sidebar-pin');
	assert.ok(await isFocused(p, chart));
	assert.equal(await p.getAttribute(chart, 'aria-valuenow'), '1');
	await p.click('.fr-sidebar-collapse');
	await setPanel(p, 780);
	await p.waitForSelector('.fr-stats-toggle');
	assert.ok(await isFocused(p, '.fr-stats-toggle'));
	assert.equal(await p.getAttribute('.fr-stats-toggle', 'aria-expanded'), 'false');
	await p.click('.fr-stats-toggle');
	await p.focus(muscle);
	await setPanel(p, 1000);
	await p.waitForSelector('.fr-sidebar-slim-indicator');
	assert.ok(await isFocused(p, '.fr-sidebar-slim-indicator'));
});

test('切换布局保留肌群候选的展开状态和键盘高亮，回车选中原候选', async t => {
	const p = await open(t, { w: 1200, panel: 1040 });
	await p.getByRole('tab', { name: '肌群详情' }).click();
	await p.click(muscle);
	const active = () => p.locator(muscle).evaluate(el =>
		document.getElementById(el.getAttribute('aria-activedescendant'))?.textContent);
	const all = await p.locator('.fr-muscle-picker .rm-option').count();
	assert.ok(all > 2);
	const baseline = await p.evaluate(() => resources());
	await setPanel(p, 780);
	await p.waitForSelector('.fr-stats-toggle');
	assert.equal(await p.getAttribute(muscle, 'aria-expanded'), 'true');
	assert.equal(await p.locator('.fr-muscle-picker .rm-option').count(), all);
	await p.fill(muscle, '肌');
	await p.keyboard.press('ArrowDown');
	await p.keyboard.press('ArrowDown');
	const choice = await active();
	assert.ok(choice && choice !== '胸大肌');
	await setPanel(p, 1040);
	await p.waitForSelector('.fr-sidebar-pin');
	assert.ok(await isFocused(p, muscle));
	assert.equal(await p.inputValue(muscle), '肌');
	assert.equal(await active(), choice);
	assert.equal(await p.locator('.fr-sidebar > :first-child').getAttribute('data-focus'), 'stats-resize');
	assert.deepEqual(await p.evaluate(() => resources()), baseline);
	await p.keyboard.press('Enter');
	assert.equal(await p.inputValue(muscle), choice);
	assert.equal(await p.evaluate(() => writes.length), 0);
	await p.evaluate(async () => { await view.dispose(); });
	assert.deepEqual(await p.evaluate(() => resources()), [0, 0]);
});

test('窄栏重排后聚焦的图表仍在统计可见区，方向键可继续切换读数', async t => {
	const p = await open(t, { w: 1560, h: 560, font: 20, count: 32, range: 30, dark: true });
	await p.evaluate(() => {
		for (const record of seed.records) for (const entry of record.cells.actions)
			Object.assign(entry, { duration: 32.5, weight: 125.5, sets: 12, reps: 12 });
		external(block(seed));
	});
	await p.waitForFunction(() => view.data?.records[0].cells.actions[0].duration === 32.5);
	await p.press('.fr-sidebar-resize-handle', 'End');
	await p.getByRole('tab', { name: '肌群详情' }).click();
	await p.click('.fr-detail-more');
	await p.click('.fr-detail-more');
	await p.press(chart, 'Home');
	await setPanel(p, 310);
	await p.waitForSelector('.fr-stats-toggle');
	assert.ok(await isFocused(p, chart));
	assert.ok(await p.locator(chart).evaluate(el => {
		const plot = el.getBoundingClientRect();
		const panel = el.closest('.fr-sidebar-body').getBoundingClientRect();
		return plot.top >= panel.top - 1 && plot.bottom <= panel.bottom + 1;
	}));
	await p.keyboard.press('ArrowRight');
	assert.equal(await p.getAttribute(chart, 'aria-valuenow'), '2');
});

test('手机返回日志修改备注后再打开统计，恢复图表位置和展开的明细', async t => {
	const p = await open(t, { w: 390, h: 630, phone: true });
	await p.tap('.fr-stats-toggle');
	await p.getByRole('tab', { name: '肌群详情' }).tap();
	await p.tap('.fr-detail-more');
	await p.press(chart, 'Home');
	const before = await p.locator('.fr-sidebar-body').evaluate(el => {
		el.scrollTop = el.scrollHeight;
		return el.scrollTop;
	});
	assert.ok(before > 300);
	await p.tap('.fr-stats-toggle');
	await p.tap('.fr-note-content');
	await p.fill('textarea', '仅修改训练备注');
	await p.tap('.fr-workout-modal .mod-cta');
	await p.waitForFunction(() => !dialogs.length && writes.length === 1);
	assert.equal(await p.locator('.fr-sidebar-body > *').count(), 0);
	await p.tap('.fr-stats-toggle');
	assert.equal(await p.locator('.fr-detail-row').count(), 10);
	assert.equal(await p.getAttribute(chart, 'aria-valuenow'), '1');
	const after = await p.locator('.fr-sidebar-body').evaluate(el => el.scrollTop);
	assert.ok(Math.abs(after - before) < 3, before + ' → ' + after);
	await p.selectOption('.fr-sidebar-header select', '30');
	assert.equal(await p.locator('.fr-sidebar-body').evaluate(el => el.scrollTop), 0);
});

test('热力图方向键定位后跨布局，保留当前区域且始终只有一个 Tab 入口', async t => {
	const p = await open(t, { panel: 1100 });
	const region = '.fr-muscle-region[tabindex="0"]';
	await p.press(region, 'ArrowRight');
	const id = await p.getAttribute(region, 'data-muscle-id');
	await setPanel(p, 740);
	await p.waitForSelector('.fr-stats-toggle');
	assert.equal(await p.getAttribute(region, 'data-muscle-id'), id);
	assert.ok(await isFocused(p, region));
	await p.keyboard.press('ArrowRight');
	assert.equal(await p.locator(region).count(), 1);
	assert.ok(await isFocused(p, region));
});

test('组词期间 Esc 缺失组合标志或使用 229 时，不关闭统计页和已有候选', async t => {
	const p = await open(t, { w: 390, phone: true, dark: true });
	await p.tap('.fr-stats-toggle');
	await p.getByRole('tab', { name: '肌群详情' }).tap();
	const field = p.locator(muscle);
	const escape = keyCode => field.evaluate((el, code) => el.dispatchEvent(new KeyboardEvent('keydown', {
		key: 'Escape', keyCode: code, bubbles: true, cancelable: true, isComposing: false,
	})), keyCode);
	await field.focus();
	await escape(229);
	assert.ok(await field.isVisible());
	await field.tap();
	await field.dispatchEvent('compositionstart');
	for (const code of [229, 27]) {
		await escape(code);
		assert.equal(await field.getAttribute('aria-expanded'), 'true');
		assert.ok(await field.isVisible());
	}
	await field.dispatchEvent('compositionend');
	await p.keyboard.press('Escape');
	assert.equal(await field.getAttribute('aria-expanded'), 'false');
	await p.keyboard.press('Escape');
	assert.ok(await field.isHidden());
	assert.ok(await isFocused(p, '.fr-stats-toggle'));
});

test('输入法、已处理的 Esc、肌群候选、统计页按层次退出，不改变已选肌群', async t => {
	const p = await open(t, { w: 390, phone: true });
	await p.tap('.fr-stats-toggle');
	await p.getByRole('tab', { name: '肌群详情' }).tap();
	await p.focus(muscle);
	await p.locator(muscle).evaluate(el => {
		el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
		el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true }));
	});
	assert.ok(await p.isVisible(muscle));
	await p.locator(muscle).evaluate(el => {
		const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
		event.preventDefault();
		el.dispatchEvent(event);
	});
	assert.ok(await p.isVisible(muscle));
	await p.locator(muscle).evaluate(el => {
		el.value = '肱';
		el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
	});
	await p.waitForSelector('.rm-options:visible');
	await p.keyboard.press('Escape');
	assert.ok(await p.isHidden('.rm-options'));
	assert.ok(await p.isVisible(muscle));
	assert.equal(await p.inputValue(muscle), '胸大肌');
	await p.keyboard.press('Escape');
	assert.ok(await p.isHidden(muscle));
	assert.ok(await isFocused(p, '.fr-stats-toggle'));
});
