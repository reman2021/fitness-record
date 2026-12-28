import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { open, recordMenu, choose } from './host.mjs';

const search = '.fr-table-search';
const save = '.fr-workout-modal .mod-cta';
const toggle = '.fr-stats-toggle';
const metric = '.fr-muscle-metric';
const focus = p => p.evaluate(() => document.activeElement?.dataset.focus);
const command = p => p.evaluate(() => commands.find(c => c.id === 'add-workout-row').callback());
const saved = p => p.waitForFunction(() => !dialogs.length && writes.length === 1);

test('宽屏 Tab 依次进入搜索、运动库和添加记录，范围保存失败在侧栏重试且不挤压查询', async t => {
	const p = await open(t, { w: 1480 });
	await p.fill(search, '卧推'.repeat(28));
	await p.press(search, 'Enter');
	const dimensions = () => p.locator(search).evaluate(el => [el.clientWidth, getComputedStyle(el).paddingInlineEnd]);
	const initial = await dimensions();
	await p.keyboard.press('Tab');
	assert.equal(await focus(p), 'library');
	await p.keyboard.press('Tab');
	assert.equal(await focus(p), 'add');
	await p.evaluate(() => { window.fail = true; });
	await p.selectOption('.fr-sidebar-header select', '30');
	await p.waitForSelector('.fr-save-status.is-error button');
	assert.ok(await p.isVisible('.fr-sidebar .fr-save-status.is-error button'));
	assert.equal(await p.locator('.fr-save-status:visible button').count(), 1);
	assert.deepEqual(await dimensions(), initial);
	assert.equal(await p.inputValue(search), '卧推'.repeat(28));
	await p.evaluate(() => { window.fail = false; });
	await p.click('.fr-save-status:visible button');
	await saved(p);
	assert.equal(await focus(p), 'stats-range');
	assert.ok(await p.evaluate(() => file.source.includes('heatmapDays: 30')));
});

test('临界双栏和大字号单列在统计保存出错时不把范围与收起按钮挤到下一行', async t => {
	for (const [w, font] of [[801, 16], [310, 20]]) {
		const p = await open(t, { w, font, phone: w < 800 });
		if (w < 800) await p.tap(toggle);
		const geometry = () => p.locator('.fr-sidebar-header').evaluate(header => [
			header.offsetHeight, header.querySelector('select').getBoundingClientRect().y,
			header.querySelector('.fr-sidebar-collapse')?.getBoundingClientRect().y,
		]);
		const initial = await geometry();
		await p.evaluate(() => { window.fail = true; });
		await p.selectOption('.fr-sidebar-header select', '30');
		await p.waitForSelector('.fr-sidebar .fr-save-status.is-error button');
		assert.deepEqual(await geometry(), initial);
	}
});

test('侧栏收起时重试入口仍可见，保存状态和搜索区域互不覆盖', async t => {
	const p = await open(t);
	await p.evaluate(() => { window.fail = true; });
	await p.click('.fr-sidebar-collapse');
	await p.waitForSelector('.fr-save-status.is-error button');
	assert.equal(await p.locator('.fr-save-status:visible button').count(), 1);
	assert.equal(await p.locator('.fr-search-bar .fr-save-status').count(), 0);
	await p.evaluate(() => { window.fail = false; });
	await p.click('.fr-save-status:visible button');
	await saved(p);
	assert.ok(await p.locator('.fr-sidebar-slim-indicator').evaluate(el => el === document.activeElement));
	assert.ok(await p.evaluate(() => file.source.includes('rightCollapsed: true')));
});

test('只改备注后仍匹配时保留焦点，失配时通过查看返回原记录所在页', async t => {
	const p = await open(t, { count: 120 });
	await p.evaluate(() => {
		seed.records[108].cells = { date: date(108), notes: '专项拉伸' };
		external(block(seed));
	});
	await p.waitForFunction(() => view.data?.records[108].cells.notes === '专项拉伸');
	await p.fill(search, '专项拉伸');
	await p.press(search, 'Enter');
	const show = p.getByRole('button', { name: '查看', exact: true });
	const edit = async text => {
		await p.press('[data-focus="note:r108"]', 'Enter');
		await p.fill('textarea', text);
		await p.click(save);
		await p.waitForFunction(() => !dialogs.length);
	};
	await edit('专项拉伸十分钟');
	assert.ok(await show.isHidden());
	assert.equal(await focus(p), 'note:r108');
	await edit('无关内容');
	assert.equal(await p.inputValue(search), '专项拉伸');
	assert.ok(await p.getByText('已保存，当前筛选未显示', { exact: true }).isVisible());
	assert.ok(await show.evaluate(el => el === document.activeElement));
	await p.keyboard.press('Enter');
	assert.equal(await p.inputValue(search), '');
	assert.equal(await focus(p), 'note:r108');
	assert.equal(await p.textContent('[data-focus="note:r108"]'), '无关内容');
	assert.ok(await show.isHidden());
	assert.equal(await p.evaluate(() => writes.length), 2);
});

test('修改日期后记录不再匹配原查询，查看才清除筛选，自动展开到正确页且聚焦该记录', async t => {
	const p = await open(t, { count: 135 });
	const query = await p.evaluate(() => date(0));
	await p.fill(search, query);
	await p.press(search, 'Enter');
	await recordMenu(p);
	await choose(p, '编辑训练记录');
	await p.fill('.fr-date-picker', await p.evaluate(() => date(200)));
	await p.click(save);
	await saved(p);
	assert.equal(await p.inputValue(search), query);
	assert.ok(await p.getByText('已保存，当前筛选未显示', { exact: true }).isVisible());
	const show = p.getByRole('button', { name: '查看', exact: true });
	assert.ok(await show.evaluate(el => el === document.activeElement));
	await p.keyboard.press('Enter');
	assert.equal(await p.inputValue(search), '');
	assert.equal(await focus(p), 'action:0:r0');
	assert.equal(await p.locator('.fr-day-group').count(), 135);
	assert.ok(await show.isHidden());
	assert.equal(await p.evaluate(() => writes.length), 1);
});

test('统计页命令激活时宿主先聚焦面板，取消回原控件，保存仍定位新增记录', async t => {
	const p = await open(t, { phone: true, w: 390, h: 700 });
	await p.tap(toggle);
	await p.getByRole('tab', { name: '肌群详情' }).tap();
	await p.focus(metric);
	await p.evaluate(() => {
		app.workspace.setActiveLeaf = leaf => {
			leaf.view.containerEl.tabIndex = -1;
			leaf.view.containerEl.focus();
		};
	});
	await command(p);
	await p.keyboard.press('Escape');
	assert.equal(await focus(p), 'stats-metric');
	assert.ok(await p.isVisible(metric));
	assert.equal(await p.evaluate(() => writes.length), 0);
	// 命令面板可在执行回调前取走焦点。
	await p.focus('.fr-muscle-picker input');
	await p.evaluate(() => document.activeElement.blur());
	await command(p);
	await p.keyboard.press('Escape');
	assert.equal(await focus(p), 'stats-muscle');
	await command(p);
	await p.fill('textarea', '命令新增');
	await p.click(save);
	await saved(p);
	assert.equal(await focus(p), await p.evaluate(() => 'note:' + view.data.records.at(-1).id));
});

for (const filtered of [false, true]) {
	test('统计页命令新增' + (filtered ? '且有筛选' : '') + '，取消回原控件，保存后可见并定位到新备注', async t => {
		const p = await open(t, { w: 390, h: 716, phone: true, dark: filtered });
		if (filtered) {
			await p.fill(search, '卧推');
			await p.press(search, 'Enter');
		}
		await p.tap(toggle);
		await p.getByRole('tab', { name: '肌群详情' }).tap();
		await p.focus(metric);
		await command(p);
		await p.keyboard.press('Escape');
		assert.ok(await p.locator(metric).evaluate(el => el === document.activeElement));
		assert.equal(await p.evaluate(() => writes.length), 0);
		await command(p);
		await p.fill('textarea', '统计页新增的独立备注');
		await p.tap(save);
		await saved(p);
		assert.ok(await p.isVisible('.fr-timeline-wrap'));
		if (filtered) {
			assert.equal(await p.inputValue(search), '卧推');
			assert.ok(await p.getByText('已保存，当前筛选未显示', { exact: true }).isVisible());
			await p.getByRole('button', { name: '查看', exact: true }).tap();
		}
		assert.equal(await focus(p), await p.evaluate(() => 'note:' + view.data.records.at(-1).id));
		assert.ok(await p.getByText('统计页新增的独立备注', { exact: true }).isVisible());
		assert.equal(await p.evaluate(() => writes.length), 1);
	});
}

test('移动端关联可见并能就地清除，再次打开仍保留所选肌群、展开数和阅读位置', async t => {
	const p = await open(t, { phone: true, w: 320, h: 590, font: 20 });
	await p.tap(toggle);
	await p.getByRole('tab', { name: '肌群详情' }).tap();
	await p.tap('.fr-detail-more');
	const scroll = await p.locator('.fr-sidebar-body').evaluate(el => (el.scrollTop = 92));
	await p.tap(toggle);
	assert.equal(await p.locator('.fr-record-item.is-related').count(), 14);
	assert.match(await p.textContent(toggle), /胸大肌关联/);
	const clear = p.getByRole('button', { name: '清除关联' });
	assert.ok(await clear.evaluate(el => el.getBoundingClientRect().right <= innerWidth && el.clientHeight >= 40));
	await clear.tap();
	assert.equal(await p.locator('.fr-record-item.is-related').count(), 0);
	assert.equal(await focus(p), 'stats-toggle');
	assert.ok(await clear.isHidden());
	await p.tap(toggle);
	assert.equal(await p.inputValue('.fr-muscle-picker input'), '胸大肌');
	assert.equal(await p.locator('.fr-detail-row').count(), 10);
	assert.equal(await p.locator('.fr-sidebar-body').evaluate(el => el.scrollTop), scroll);
	assert.equal(await p.evaluate(() => writes.length), 0);
});

async function clearedChestDetails(t, dark = false) {
	const p = await open(t, { phone: true, w: 390, h: 716, dark });
	await p.tap(toggle);
	await p.getByRole('tab', { name: '肌群详情' }).tap();
	await p.tap('.fr-detail-more');
	await p.tap(toggle);
	await p.getByRole('button', { name: '清除关联' }).tap();
	await p.tap(toggle);
	return p;
}

test('移动端清除关联后重开、关闭候选和切换指标均不恢复高亮，另选肌群只关联对应项目', async t => {
	const p = await clearedChestDetails(t);
	const picker = p.locator('.fr-muscle-picker input');
	const related = p.locator('.fr-record-item.is-related');
	assert.equal(await related.count(), 0);
	await picker.tap();
	await p.keyboard.press('Escape');
	assert.equal(await picker.getAttribute('aria-expanded'), 'false');
	assert.equal(await related.count(), 0);
	await picker.fill('不存在的肌群');
	await picker.press('Enter');
	assert.equal(await related.count(), 0);
	await picker.fill('前锯');
	await p.tap('.fr-sidebar-title');
	assert.equal(await picker.inputValue(), '胸大肌');
	assert.equal(await related.count(), 0);
	await p.selectOption(metric, 'entries');
	assert.equal(await p.locator('.fr-detail-row').count(), 10);
	await p.tap(toggle);
	assert.equal(await related.count(), 0);
	assert.equal(await p.textContent(toggle), '训练统计');
	assert.ok(await p.getByRole('button', { name: '清除关联' }).isHidden());
	await p.tap(toggle);
	await picker.fill('前锯');
	await p.getByRole('option', { name: '前锯肌', exact: true }).tap();
	assert.equal(await picker.inputValue(), '前锯肌');
	assert.equal(await p.locator('.fr-detail-row').count(), 5);
	await p.tap(toggle);
	assert.match(await p.textContent(toggle), /前锯肌关联/);
	assert.equal(await related.count(), 7);
	assert.equal(await p.locator('.fr-record-item.is-related[data-action-id="push-up"]').count(), 7);
	assert.equal(await p.evaluate(() => writes.length), 0);
});

for (const keyboard of [false, true]) {
	test('移动端清除关联后' + (keyboard ? '按 Enter 确认' : '点选') + '原肌群恢复关联且保留展开数', async t => {
		const p = await clearedChestDetails(t, keyboard);
		const picker = p.locator('.fr-muscle-picker input');
		if (keyboard) {
			await picker.fill('胸大');
			await picker.press('Enter');
		} else {
			await picker.tap();
			await p.getByRole('option', { name: '胸大肌', exact: true }).tap();
		}
		assert.equal(await picker.getAttribute('aria-expanded'), 'false');
		assert.equal(await picker.inputValue(), '胸大肌');
		assert.equal(await p.locator('.fr-detail-row').count(), 10);
		await p.tap(toggle);
		assert.equal(await p.locator('.fr-record-item.is-related').count(), 14);
		assert.match(await p.textContent(toggle), /胸大肌关联/);
		assert.ok(await p.getByRole('button', { name: '清除关联' }).isVisible());
		assert.equal(await p.evaluate(() => writes.length), 0);
	});
}

test('桌面收起后点击同一动作重新展开且保留关联，展开时再点才取消', async t => {
	const p = await open(t);
	const bench = p.locator('.fr-record-content').first();
	await bench.click();
	const before = await p.locator('.fr-muscle-link').count();
	assert.ok(before > 0);
	await p.click('.fr-sidebar-collapse');
	await bench.click();
	assert.ok(await p.isVisible('.fr-heatmap-maps'));
	assert.equal(await p.locator('.fr-muscle-link').count(), before);
	await bench.click();
	assert.equal(await p.locator('.fr-muscle-link').count(), 0);
});

test('长动作名随桌面选择带到窄栏，关联提示不遮蔽日志，可直接清除', async t => {
	const p = await open(t, { w: 1360, h: 480, font: 20 });
	await p.evaluate(() => {
		view.data.sections.flatMap(s => s.actions).find(a => a.id === 'bench-press').name = '卧推'.repeat(80);
	});
	await p.locator('.fr-record-content').first().click();
	await p.evaluate(() => { document.querySelector('main').style.width = '320px'; });
	await p.waitForSelector(toggle);
	assert.ok(await p.locator(toggle).evaluate(el => el.clientHeight < 90));
	assert.ok(await p.locator('.fr-timeline-wrap').evaluate(el => el.clientHeight > 200));
	await p.getByRole('button', { name: '清除关联' }).click();
	assert.equal(await p.locator('.fr-record-item:is(.is-related,.is-selected)').count(), 0);
	assert.equal(await focus(p), 'stats-toggle');
});

test('小字号手机和短横屏的统计标签及肌群候选可连续点按，命中高度至少 40px', async t => {
	for (const [w, h, font] of [[390, 716, 14], [360, 660, 16], [740, 330, 20]]) {
		const p = await open(t, { w, h, font, phone: true, dark: font === 16 });
		await p.tap(toggle);
		const heights = selector => p.locator(selector).evaluateAll(els => els.map(el => el.getBoundingClientRect().height));
		const tabs = await heights('.fr-stats-tab');
		assert.ok(tabs.length === 4 && tabs.every(px => px >= 40), String(tabs));
		await p.getByRole('tab', { name: '肌群详情' }).tap();
		await p.tap('.fr-muscle-picker input');
		const options = await heights('.fr-muscle-picker .rm-option');
		assert.ok(options.length > 1 && options.every(px => px >= 40), String(options));
		const last = p.locator('.fr-muscle-picker .rm-option').last();
		const name = await last.textContent();
		await last.tap();
		assert.equal(await p.inputValue('.fr-muscle-picker input'), name);
		assert.ok(await p.isHidden('.rm-options'));
	}
});

test('不兼容文件给出设置路径，临时读取故障可重新加载，不覆盖原文', async t => {
	const p = await open(t, { initial: '# 这是普通 Markdown' });
	const page = p.locator('.fr-state-page');
	assert.match(await page.textContent(), /设置 → 健身记录 → 数据文件/);
	assert.deepEqual(await p.evaluate(() => [file.source, writes.length]), ['# 这是普通 Markdown', 0]);
	await p.evaluate(() => {
		file.source = block(seed);
		const read = vault.read;
		vault.read = async target => {
			vault.read = read;
			throw new Error('暂时不可读');
		};
	});
	await p.getByRole('button', { name: '重新加载' }).click();
	assert.match(await page.textContent(), /暂时不可读/);
	await p.getByRole('button', { name: '重新加载' }).click();
	await p.waitForSelector('.fr-record-content');
	assert.equal(await p.evaluate(() => writes.length), 0);
});

test('设置区分文件夹、缺失上级目录和临时读取故障，只有暂时故障可直接重试', async t => {
	const p = await open(t);
	await p.evaluate(() => {
		files.set('文件夹.md', { path: '文件夹.md' });
		files.set('可恢复.md', new file.constructor('可恢复.md', block(seed)));
		document.body.append(plug.settingsPage.containerEl);
		plug.settingsPage.display();
		const read = vault.read;
		vault.read = target => {
			if (target.path === '可恢复.md' && window.fail) throw new Error('暂时无法访问');
			return read(target);
		};
		window.fail = true;
	});
	const path = p.getByLabel('数据文件', { exact: true });
	const error = p.locator('.fr-settings .rm-field-error');
	const retry = p.locator('.fr-setting-retry:visible');
	for (const [value, reason] of [['文件夹.md', /目标路径是文件夹/], ['不存在/训练.md', /目标文件夹不存在/], ['可恢复.md', /暂时无法访问/]]) {
		await path.fill(value);
		await path.press('Enter');
		await error.waitFor();
		assert.match(await error.textContent(), reason);
		assert.equal(await retry.count(), value === '可恢复.md' ? 1 : 0);
		assert.equal(await p.evaluate(() => plug.settings.dataFile), 'fitness-record.md');
		assert.ok(await path.evaluate(el => el === document.activeElement));
	}
	await p.evaluate(() => { window.fail = false; });
	await retry.click();
	await p.waitForFunction(() => view.target?.path === '可恢复.md');
	assert.ok(await error.isHidden());
	assert.equal(await retry.count(), 0);
	assert.equal(await p.evaluate(() => writes.length), 0);
});

test('启动时上级目录已不存在，显示修正路径说明并保持只读', async t => {
	const p = await open(t, { closed: true });
	await p.evaluate(async () => {
		plug.settings.dataFile = '缺失目录/训练.md';
		await plug.openFitnessView();
	});
	assert.equal(await p.evaluate(() => files.has(plug.settings.dataFile)), false);
	const text = await p.textContent('.fr-state-page');
	assert.match(text, /目标文件夹不存在/);
	assert.match(text, /设置 → 健身记录 → 数据文件/);
	assert.equal(await p.evaluate(() => writes.length), 0);
});
