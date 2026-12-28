import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { open } from './host.mjs';

const chart = '.fr-trend-chart-svg:visible';
const legend = '.fr-scale span';
const range = '.fr-sidebar-header select';
const metric = '.fr-muscle-metric';
const number = async (p, selector, attr) => Number(await p.getAttribute(selector, attr));

test('图表有可访问名称，悬停时不触发宿主对 SVG 的 HTML 提示逻辑', async t => {
	const p = await open(t);
	for (const name of ['体重变化', '睡眠时长']) {
		await p.getByRole('tab', { name }).click();
		const slider = p.getByRole('slider', { name: name + '折线图' });
		await slider.hover();
		assert.ok(await slider.getAttribute('aria-valuetext'));
	}
	for (const value of ['sets', 'days']) {
		await p.selectOption(metric, value);
		assert.ok(await p.getByRole('group', { name: '正面肌群分布' }).isVisible());
		assert.equal(await p.getByRole('button', { name: /^胸大肌 · / }).count(), 1);
		assert.equal(await p.locator('.fr-sidebar svg[aria-label], .fr-sidebar svg [aria-label]').count(), 0);
	}
});

test('侧栏固定与展开独立，按钮、键盘、鼠标调宽及双击复原', async t => {
	const p = await open(t, { w: 1490, h: 920 });
	await p.click('.fr-sidebar-pin');
	assert.equal(await p.getAttribute('.fr-sidebar-pin', 'aria-pressed'), 'false');
	assert.ok(await p.isVisible('.fr-heatmap-maps'));
	await p.click('.fr-sidebar-collapse');
	assert.ok(await p.locator('.fr-sidebar-slim-indicator').evaluate(el => el === document.activeElement && el.clientWidth >= 28));
	await p.press('.fr-sidebar-slim-indicator', 'Enter');
	const handle = '[role="separator"]';
	const width = () => number(p, handle, 'aria-valuenow');
	const initial = await width();
	await p.press(handle, 'ArrowLeft');
	assert.equal(await width(), initial + 16);
	await p.press(handle, 'Home');
	assert.equal(await width(), await number(p, handle, 'aria-valuemin'));
	await p.press(handle, 'End');
	assert.equal(await width(), await number(p, handle, 'aria-valuemax'));
	await p.press(handle, 'Enter');
	assert.equal(await width(), initial);
	const box = await p.locator(handle).boundingBox();
	await p.mouse.move(box.x + box.width / 2, 100);
	await p.mouse.down();
	await p.mouse.move(box.x - 80, 100);
	await p.mouse.up();
	assert.ok(await width() > initial + 70);
	await p.dblclick(handle);
	assert.equal(await width(), initial);
	await p.click('.fr-sidebar-pin');
	await p.click('.fr-sidebar-collapse');
	assert.ok(await p.isVisible('.fr-sidebar-slim-indicator'));
	await p.click('.fr-sidebar-slim-indicator');
	assert.equal(await p.getAttribute('.fr-sidebar-pin', 'aria-pressed'), 'true');
});

test('热力图键盘按唯一肌群移动、图例随指标同步，展开数量、焦点和滚动不因切换统计方式重置', async t => {
	const p = await open(t, { count: 50, range: 30, h: 750 });
	assert.equal(await p.locator(legend).count(), 5);
	assert.match(await p.locator(legend).first().textContent(), /0组/);
	const regions = p.locator('.fr-muscle-region[role="button"]');
	const ids = await regions.evaluateAll(els => els.map(el => el.dataset.muscleId));
	assert.equal(ids.length, new Set(ids).size);
	assert.equal(ids.length, 16);
	const active = '.fr-muscle-region[tabindex="0"]';
	assert.equal(await p.locator(active).count(), 1);
	await p.press(active, 'ArrowRight');
	assert.equal(await p.getAttribute(active, 'data-muscle-id'), ids[1]);
	await p.keyboard.press('Home');
	await p.keyboard.press('Enter');
	assert.equal(await p.inputValue('.fr-muscle-picker input'), '胸大肌');
	assert.equal(await p.locator('.fr-detail-row').count(), 5);
	assert.equal(await p.locator('.fr-detail-date').count(), 3);
	await p.click('.fr-detail-more');
	assert.equal(await p.locator('.fr-detail-row').count(), 10);
	const scroll = await p.evaluate(() => {
		const sidebar = document.querySelector('.fr-sidebar-body');
		sidebar.scrollTop = 26;
		document.querySelector('.fr-muscle-metric').focus();
		return sidebar.scrollTop;
	});
	await p.selectOption(metric, 'days');
	assert.equal(await p.locator('.fr-detail-row').count(), 10);
	assert.equal(await p.locator('.fr-detail-date').count(), 5);
	assert.equal(await p.locator('.fr-sidebar-body').evaluate(el => el.scrollTop), scroll);
	assert.ok(await p.locator(metric).evaluate(el => document.activeElement === el));
	assert.match(await p.locator(legend).first().textContent(), /0天/);
	await p.fill('.fr-muscle-picker input', '肱三');
	await p.keyboard.press('Enter');
	assert.equal(await p.inputValue('.fr-muscle-picker input'), '肱三头肌');
	assert.equal(await p.locator('.fr-detail-row').count(), 5);
	await p.getByRole('tab', { name: '肌肉热力图' }).click();
	await p.selectOption(metric, 'recent');
	assert.ok((await p.locator(legend).allTextContents()).includes('今天'));
	const top = () => p.locator('.fr-trends').evaluate(el => el.offsetTop);
	const before = await top();
	await p.locator('.fr-record-content').first().click();
	assert.equal(await top(), before);
	assert.ok(await p.locator('.fr-muscle-link').count() > 0);
});

test('365 天只保留选中点和一个键盘焦点，读数按横坐标查找，宽度和时间范围决定圆点密度', async t => {
	const p = await open(t, { count: 365, range: 365, w: 1560, h: 970 });
	const dots = p.locator('.fr-trend-chart-dot:visible');
	assert.equal(await dots.count(), 1);
	assert.equal(await p.locator('.fr-trend-chart [tabindex="0"]').count(), 1);
	assert.equal(await p.locator('.fr-trend-chart title').count(), 0);
	assert.equal(await p.locator('.fr-trend-chart-line').evaluate(el => el.points.length), 365);
	const index = () => number(p, chart, 'aria-valuenow');
	assert.equal(await index(), 365);
	await p.press(chart, 'Home');
	assert.equal(await index(), 1);
	await p.keyboard.press('ArrowRight');
	assert.equal(await index(), 2);
	await p.keyboard.press('End');
	assert.equal(await index(), 365);
	await p.keyboard.press('ArrowLeft');
	assert.equal(await index(), 364);
	const box = await p.locator(chart).boundingBox();
	await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	assert.equal(await index(), 183);
	assert.equal(await p.getAttribute(chart, 'aria-valuetext'), await p.textContent('.fr-trend-chart-detail'));
	await p.getByRole('tab', { name: '睡眠时长' }).click();
	assert.match(await p.getAttribute(chart, 'aria-valuetext'), / h$/);
	await p.press('.fr-sidebar-resize-handle', 'Home');
	await p.selectOption(range, '30');
	assert.equal(await dots.count(), 30);
	assert.equal(await p.getAttribute(chart, 'data-density'), 'medium');
	await p.press('.fr-sidebar-resize-handle', 'End');
	await p.waitForSelector('.fr-trend-chart-svg[data-density=sparse]');
	assert.equal(await dots.count(), 30);
	await p.selectOption(range, '7');
	assert.equal(await dots.count(), 7);
});

test('横屏肌群搜索列表不遮挡输入框，Esc 只关闭列表，手机可逐天查看', async t => {
	const p = await open(t, { w: 740, h: 330, phone: true, font: 20, dark: true, count: 365, range: 365 });
	await p.tap('.fr-stats-toggle');
	await p.getByRole('tab', { name: '肌群详情' }).tap();
	await p.tap('.fr-muscle-picker input');
	await p.waitForFunction(() => {
		const box = document.querySelector('.fr-muscle-picker input').getBoundingClientRect();
		const list = document.querySelector('.rm-options').getBoundingClientRect();
		return list.height > 40 && list.top >= 0 && list.bottom <= innerHeight && (list.top > box.bottom || list.bottom < box.top);
	});
	const boxes = await p.locator('.fr-muscle-picker input, .fr-muscle-picker select').evaluateAll(els => els.map(el => el.getBoundingClientRect().bottom));
	assert.ok(Math.abs(boxes[0] - boxes[1]) < 1);
	await p.keyboard.press('Escape');
	assert.ok(await p.isHidden('.rm-options'));
	assert.ok(await p.isVisible('.fr-sidebar-body'));
	await p.getByRole('tab', { name: '肌肉热力图' }).tap();
	await p.locator(chart).scrollIntoViewIfNeeded();
	await p.tap('[aria-label="上一条读数"]');
	assert.equal(await number(p, chart, 'aria-valuenow'), 364);
	await p.tap('[aria-label="下一条读数"]');
	assert.equal(await number(p, chart, 'aria-valuenow'), 365);
});

test('空序列、单个零小时读数及等值序列保持正确坐标', async t => {
	const p = await open(t, { count: 0 });
	assert.ok(await p.isVisible('.fr-trend-chart-empty'));
	await p.evaluate(() => external(block({ schemaVersion: 3, records: [
		{ id: 'single', cells: { date: date(0), sleepHours: 0, weight: 61 } },
		{ id: 'other', cells: { date: date(1), weight: 61 } },
	] })));
	await p.waitForSelector('.fr-trend-chart-label-mid');
	assert.equal(await p.textContent('.fr-trend-chart-label-mid'), '61 kg');
	await p.getByRole('tab', { name: '睡眠时长' }).click();
	assert.equal(await p.getAttribute('.fr-trend-chart-dot:visible', 'cx'), '160');
	assert.equal(await p.getAttribute('.fr-trend-chart-dot:visible', 'cy'), '70');
	assert.match(await p.getAttribute(chart, 'aria-valuetext'), /0 h$/);
});
