import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { open, recordMenu, choose } from './host.mjs';

const scrollTop = p => p.locator('.fr-timeline-wrap').evaluate(el => el.scrollTop);
const focus = p => p.evaluate(() => document.activeElement?.dataset.focus);
const activeKey = 'action:0:r104';
const selected = '[data-focus="' + activeKey + '"]';
const relativeY = p => p.locator(selected).evaluate(el =>
	el.getBoundingClientRect().top - el.closest('.fr-timeline-wrap').getBoundingClientRect().top);

test('改名同步视图、页签和窗口标题并保留日志位置，兼容没有刷新方法的宿主', async t => {
	const p = await open(t, { count: 35 });
	await p.fill('.fr-table-search', '卧推');
	await p.press('.fr-table-search', 'Enter');
	const titles = await p.evaluate(async () => {
		const wrap = document.querySelector('.fr-timeline-wrap');
		wrap.scrollTop = 640;
		view.titleEl = view.containerEl.firstElementChild;
		let tab, windowTitle;
		view.leaf.updateHeader = () => { tab = view.getDisplayText(); };
		app.workspace.updateTitle = () => { windowTitle = view.getDisplayText(); };
		await plug.saveSettings({ viewTitle: '体能日志' });
		return [view.titleEl.textContent, tab, windowTitle, document.querySelector('.fr-main-title').textContent];
	});
	assert.deepEqual(titles, Array(4).fill('体能日志'));
	await p.evaluate(async () => {
		delete view.titleEl;
		delete view.leaf.updateHeader;
		delete app.workspace.updateTitle;
		await plug.saveSettings({ viewTitle: '健身记录' });
	});
	assert.equal(await p.textContent('.fr-main-title'), '健身记录');
	assert.equal(await p.inputValue('.fr-table-search'), '卧推');
	assert.equal(await scrollTop(p), 640);
});

test('新增成功后键盘焦点跟随新记录，取消时返回原按钮', async t => {
	const p = await open(t);
	const add = p.locator('.fr-primary-button');
	await add.press('Enter');
	await p.press('textarea', 'Escape');
	assert.equal(await focus(p), 'add');
	await add.press('Enter');
	await p.fill('textarea', '新增备注定位');
	await p.click('.fr-workout-modal .mod-cta');
	await p.waitForFunction(() => !dialogs.length);
	assert.equal(await focus(p), 'note:' + await p.evaluate(() => view.data.records.at(-1).id));
});

test('编辑第 105 条保留分页、相对位置和焦点，后续删除复用其他日期，搜索跨页', async t => {
	const p = await open(t, { count: 220, range: 30, w: 1230 });
	assert.equal(await p.locator('.fr-day-group').count(), 100);
	await p.click('.fr-timeline-load-more button');
	assert.equal(await p.locator('.fr-day-group').count(), 200);
	await p.evaluate(key => {
		window.firstRow = document.querySelector('.fr-day-group');
		document.querySelector(key).scrollIntoView({ block: 'center' });
	}, selected);
	const y = await relativeY(p);
	await recordMenu(p, 208);
	await choose(p, '编辑训练记录');
	await p.fill('textarea', '修改第 105 条');
	await p.click('.fr-workout-modal .mod-cta');
	await p.waitForFunction(() => !dialogs.length);
	assert.equal(await p.locator('.fr-day-group').count(), 200);
	assert.ok((await scrollTop(p)) > 1000);
	assert.ok(Math.abs((await relativeY(p)) - y) < 3);
	assert.equal(await focus(p), activeKey);
	assert.ok(await p.evaluate(() => firstRow === document.querySelector('.fr-day-group')));
	assert.equal(await p.evaluate(() => view.data.records[104].cells.notes), '修改第 105 条');
	await recordMenu(p, 210);
	await choose(p, '删除此运动项目');
	await p.click('.fr-confirm-delete-modal .mod-warning');
	await p.waitForFunction(() => !dialogs.length);
	assert.equal(await p.evaluate(() => view.data.records[105].cells.actions.length), 1);
	assert.equal(await p.locator('.fr-day-group').count(), 200);
	assert.ok(Math.abs((await relativeY(p)) - y) < 3);
	const query = await p.evaluate(() => date(216));
	await p.fill('.fr-table-search', query);
	await p.press('.fr-table-search', 'Enter');
	assert.equal(await p.locator('.fr-day-group').count(), 1);
	assert.equal(await p.locator('.fr-day-group').first().getAttribute('data-date'), query);
	await p.fill('.fr-table-search', '不存在的项目');
	await p.press('.fr-table-search', 'Enter');
	assert.equal(await p.textContent('.fr-timeline-empty'), '没有匹配的记录');
	await p.press('.fr-table-search', 'Escape');
	assert.equal(await p.locator('.fr-day-group').count(), 100);
});

test('跨 800px 分栏切换保留检索框和位置，不影响输入法', async t => {
	const p = await open(t, { count: 130, w: 1450, panel: 1420 });
	await p.locator('.fr-table-search').focus();
	await p.evaluate(() => {
		window.query = document.activeElement;
		query.dispatchEvent(new CompositionEvent('compositionstart'));
		query.value = '不查询';
		query.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
	});
	await p.waitForTimeout(200);
	assert.equal(await p.locator('.fr-day-group').count(), 100);
	await p.evaluate(() => {
		query.value = '卧推';
		query.dispatchEvent(new CompositionEvent('compositionend'));
	});
	await p.press('.fr-table-search', 'Enter');
	const firstDay = () => p.evaluate(() => {
		const top = document.querySelector('.fr-timeline-wrap').getBoundingClientRect().top;
		return [...document.querySelectorAll('.fr-day-group')].find(el => el.getBoundingClientRect().bottom > top).dataset.date;
	});
	await p.evaluate(() => new Promise(resolve => {
		const timeline = document.querySelector('.fr-timeline-wrap');
		timeline.addEventListener('scroll', () => resolve(), { once: true });
		timeline.scrollTop = 5200;
	}));
	const date = await firstDay();
	await p.evaluate(() => { document.querySelector('main').style.width = '799px'; });
	await p.waitForSelector('.is-compact .fr-stats-toggle');
	assert.equal(await firstDay(), date);
	assert.ok(await p.evaluate(() => query === document.activeElement && query.value === '卧推'));
	assert.ok((await scrollTop(p)) > 1000);
	await p.evaluate(() => { document.querySelector('main').style.width = '840px'; });
	await p.waitForSelector('.fr-sidebar-pin');
	assert.equal(await firstDay(), date);
	assert.ok(await p.evaluate(() => query === document.activeElement));
	assert.ok((await scrollTop(p)) > 1000);
});

test('同日体重、睡眠和备注各自定位正确，选中当前条目，其他同动作仅弱标记', async t => {
	const p = await open(t, { count: 4, w: 1510 });
	await p.evaluate(() => {
		const [a, b] = seed.records;
		a.cells.notes = '甲记录';
		b.cells.notes = '乙记录';
		b.cells.date = a.cells.date;
		delete b.cells.weight;
		delete a.cells.sleepHours;
		external(block(seed));
	});
	await p.waitForSelector('.fr-note-content:text("乙记录")');
	const first = p.locator('.fr-day-group').first();
	await first.locator('.fr-day-weight').click();
	assert.equal(await p.inputValue('textarea'), '甲记录');
	await p.press('textarea', 'Escape');
	await first.locator('.fr-day-sleep').click();
	assert.equal(await p.inputValue('textarea'), '乙记录');
	await p.press('textarea', 'Escape');
	await first.locator('.fr-note-content').last().focus();
	assert.equal(await first.locator('[data-source=r1].is-source').count(), 4);
	assert.equal(await first.locator('[data-source=r0].is-source').count(), 0);
	await first.locator('.fr-note-content').last().press('Enter');
	assert.equal(await p.inputValue('textarea'), '乙记录');
	await p.press('textarea', 'Escape');
	await first.locator('.fr-record-content').first().click();
	assert.equal(await p.locator('.fr-record-item.is-selected').count(), 1);
	assert.equal(await p.locator('.fr-record-item.is-related').count(), 3);
	await first.locator('.fr-record-content').nth(2).click();
	assert.equal(await p.getAttribute('.fr-record-item.is-selected', 'data-source'), 'r1');
	await first.locator('.fr-record-content').nth(2).click();
	assert.equal(await p.locator('.fr-record-item.is-selected').count(), 0);
	const { line, offset, columns } = await first.evaluate(day => {
		const row = day.querySelectorAll('.fr-record-item')[1];
		return { line: getComputedStyle(row, '::before').width,
			offset: getComputedStyle(day.querySelector('.fr-record-card')).overflowClipMargin,
			columns: [...document.querySelectorAll('.fr-amount-sets')].map(el => el.getBoundingClientRect().right) };
	});
	assert.equal(line, '1px');
	assert.equal(offset, '4px');
	assert.ok(Math.abs(columns[0] - columns[2]) < 1);
});

test('仅配置日期列时可以搜到已显示的体重、备注和训练量', async t => {
	const p = await open(t, { count: 2, w: 390, phone: true });
	await p.evaluate(() => {
		seed.columns = view.data.columns.filter(column => column.id === 'date');
		seed.records[1].cells = { date: date(1), weight: 73.25, notes: '晚间复测' };
		external(block(seed));
	});
	await p.waitForSelector('[data-focus="note:r1"]');
	for (const [query, key] of [['73.25', 'reading:r1'], ['晚间复测', 'note:r1'], ['67.5', 'action:0:r0']]) {
		await p.fill('.fr-table-search', query);
		await p.press('.fr-table-search', 'Enter');
		assert.equal(await p.locator('.fr-day-group').count(), 1);
		assert.ok(await p.isVisible('[data-focus="' + key + '"]'));
	}
	assert.equal(await p.evaluate(() => writes.length), 0);
});

test('删除跨分类记录首项后同步保存和查找剩余分类，旧分类不再命中', async t => {
	const p = await open(t, { count: 1 });
	await p.evaluate(() => {
		seed.records[0].cells.actions[1] = { actionId: 'squat', action: '深蹲', weight: 50 };
		external(block(seed));
	});
	await p.waitForSelector('[data-action-id="squat"]');
	const search = async text => {
		await p.fill('.fr-table-search', text);
		await p.press('.fr-table-search', 'Enter');
		return p.locator('.fr-record-item').count();
	};
	assert.equal(await search('胸'), 2);
	await recordMenu(p);
	await choose(p, '删除此运动项目');
	await p.click('.fr-confirm-delete-modal .mod-warning');
	await p.waitForFunction(() => !dialogs.length);
	assert.equal(await p.locator('.fr-record-item').count(), 0);
	assert.equal(await p.inputValue('.fr-table-search'), '胸');
	assert.equal(await search('腿'), 1);
	assert.equal(await p.textContent('.fr-record-count'), '腿');
	await p.evaluate(() => view.refresh(false));
	assert.deepEqual(await p.evaluate(() => {
		const { section, actions, notes } = view.data.records[0].cells;
		return [writes.length, section, actions[0].actionId, actions[0].weight, notes];
	}), [1, '腿', 'squat', 50, '训练后拉伸十分钟。']);
});

test('删除深处记录的末项后聚焦同笔相邻项目，整笔删除后聚焦相邻记录', async t => {
	const p = await open(t, { count: 110, h: 650 });
	const target = p.locator('[data-focus="action:1:r60"]');
	await target.evaluate(el => el.scrollIntoView({ block: 'center' }));
	const top = await scrollTop(p);
	const remove = async label => {
		await p.keyboard.press('Shift+F10');
		await choose(p, label);
		await p.press('.fr-confirm-delete-modal .mod-warning', 'Enter');
		await p.waitForFunction(() => !dialogs.length);
	};
	await target.focus();
	await remove('删除此运动项目');
	assert.equal(await focus(p), 'action:0:r60');
	await p.keyboard.press('Tab');
	assert.equal(await focus(p), 'more:action:0:r60');
	assert.ok(Math.abs(await scrollTop(p) - top) < 5);
	await p.keyboard.press('Shift+Tab');
	await remove('删除训练记录');
	assert.equal(await focus(p), 'action:0:r61');
	assert.ok(await scrollTop(p) > 1000);
	assert.equal(await p.evaluate(() => writes.length), 2);
});

test('检索隐藏选中项目后可恢复，删除后清除关联标记，不转给重复动作', async t => {
	for (const duplicate of [false, true]) {
		const p = await open(t, { count: 3, duplicate });
		await p.locator('.fr-record-content').first().click();
		assert.ok(await p.locator('.fr-record-item.is-related').count());
		await p.fill('.fr-table-search', await p.evaluate(() => date(1)));
		await p.press('.fr-table-search', 'Enter');
		assert.equal(await p.locator('.fr-record-item.is-selected').count(), 0);
		await p.press('.fr-table-search', 'Escape');
		assert.equal(await p.locator('.fr-record-item.is-selected').count(), 1);
		await recordMenu(p);
		await choose(p, '删除此运动项目');
		await p.click('.fr-confirm-delete-modal .mod-warning');
		await p.waitForFunction(() => !dialogs.length);
		assert.equal(await p.locator('.fr-record-item:is(.is-selected, .is-related), .fr-muscle-region.is-selected').count(), 0);
		assert.equal(await p.locator('.fr-record-item').count(), 5);
	}
});

test('手机页头两行、窄分栏无横溢，统计页失败后可就地重试', async t => {
	for (const [w, font] of [[390, 16], [310, 20]]) {
		const p = await open(t, { w, font, h: 700, phone: true, dark: font === 20, count: 30 });
		const header = p.locator('.fr-main-header');
		const height = await header.evaluate(el => el.offsetHeight);
		if (w === 390) assert.ok(height < 120);
		assert.equal(await p.textContent('.fr-main-subtitle'), '近 7 天 · 训练 7 天');
		await p.locator('.fr-timeline-wrap').evaluate(el => { el.scrollTop = 510; });
		await p.tap('.fr-stats-toggle');
		await p.evaluate(() => { window.fail = true; });
		await p.selectOption('.fr-sidebar-header select', '30');
		await p.waitForSelector('.fr-sidebar .fr-save-status.is-error button');
		assert.ok(await p.locator('.fr-sidebar-header').evaluate(el => el.scrollWidth <= el.clientWidth));
		assert.ok(await p.locator('.fr-sidebar .fr-save-status button').evaluate(el => el.getBoundingClientRect().right <= innerWidth));
		await p.evaluate(() => { window.fail = false; });
		await p.tap('.fr-sidebar .fr-save-status button');
		await p.waitForFunction(() => writes.length === 1);
		await p.tap('.fr-stats-toggle');
		assert.equal(await p.textContent('.fr-main-subtitle'), '近 30 天 · 训练 30 天');
		assert.ok(await header.evaluate(el => el.scrollWidth <= el.clientWidth));
		assert.ok(await p.locator('.fr-timeline-wrap').evaluate(el => el.scrollWidth <= el.clientWidth));
		assert.equal(await scrollTop(p), 510);
	}
});
