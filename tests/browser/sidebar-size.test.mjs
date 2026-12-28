import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { open } from './host.mjs';

const handle = '.fr-sidebar-resize-handle';
const widthKey = 'fitness-record-heatmap-width';
const setPanel = (p, width) => p.evaluate(n => { document.querySelector('main').style.width = n + 'px'; }, width);
const sidebarWidth = p => p.locator('.fr-sidebar').evaluate(el => el.offsetWidth);
const oneLine = p => p.locator('.fr-record-content').first().evaluate(el => {
	const title = el.querySelector('.fr-record-title-line').getBoundingClientRect();
	const amount = el.querySelector('.fr-record-meta').getBoundingClientRect();
	return title.bottom > amount.top && amount.bottom > title.top;
});

test('临界分栏先收窄统计，字号增大后改为单列，切换时保留搜索焦点', async t => {
	const p = await open(t, { panel: 820, font: 18, dark: true, count: 30 });
	assert.ok(await p.isVisible('.is-compact .fr-stats-toggle'));
	assert.ok(await oneLine(p));
	await p.focus('.fr-table-search');
	const setFont = size => p.evaluate(n => document.body.style.setProperty('--font-ui-medium', n + 'px'), size);
	await setFont(16);
	await p.waitForSelector(handle);
	assert.ok(await sidebarWidth(p) < 420);
	assert.ok(await oneLine(p));
	await setFont(18);
	await p.waitForSelector('.fr-stats-toggle');
	assert.ok(await p.locator('.fr-table-search').evaluate(el => document.activeElement === el));
	assert.equal(await p.evaluate(key => localStorage.getItem(key), widthKey), null);
});

test('窄窗打开后恢复手动宽度，16px 下 800px 为单列，调宽和复原只保存用户选择', async t => {
	const p = await open(t, { w: 780, closed: true });
	await p.evaluate(async key => {
		localStorage.setItem(key, '620');
		await plug.openFitnessView();
	}, widthKey);
	const stored = () => p.evaluate(key => localStorage.getItem(key), widthKey);
	await p.setViewportSize({ width: 1490, height: 850 });
	await setPanel(p, 1490);
	await p.waitForSelector(handle);
	assert.equal(await sidebarWidth(p), 620);
	await setPanel(p, 800);
	await p.waitForSelector('.is-compact .fr-stats-toggle');
	await setPanel(p, 801);
	await p.waitForSelector(handle);
	assert.ok(await sidebarWidth(p) < 420);
	assert.ok(await oneLine(p));
	assert.equal(await stored(), '620');
	await p.press(handle, 'Enter');
	assert.equal(await stored(), '420');
	await setPanel(p, 1490);
	await p.waitForFunction(() => document.querySelector('.fr-sidebar').offsetWidth === 420);
	await p.press(handle, 'End');
	assert.equal(await sidebarWidth(p), 820);
	assert.equal(await stored(), '820');
	await setPanel(p, 840);
	await p.waitForFunction(() => document.querySelector('.fr-sidebar').offsetWidth < 420);
	assert.equal(await stored(), '820');
	await setPanel(p, 1490);
	await p.waitForFunction(() => document.querySelector('.fr-sidebar').offsetWidth === 820);
});

test('体重与睡眠按各自首尾日期决定是否补年份，窄屏大字号下标签不互相覆盖', async t => {
	const data = { schemaVersion: 3, ui: { heatmapDays: 'all' }, records: [
		{ id: 'first', cells: { date: '2024-12-31', weight: 101.25 } },
		{ id: 'middle', cells: { date: '2025-01-01', sleepHours: 7 } },
		{ id: 'last', cells: { date: '2025-12-31', weight: 102.5, sleepHours: 6 } },
	] };
	const p = await open(t, { w: 260, font: 20, phone: true, initial: '\x60\x60\x60fitness-record\n' + JSON.stringify(data) + '\n\x60\x60\x60' });
	await p.tap('.fr-stats-toggle');
	const dates = p.locator('.fr-trend-chart-date-label:visible');
	assert.deepEqual(await dates.allTextContents(), ['2024/12/31', '2025/12/31']);
	assert.ok(await dates.evaluateAll(els => {
		const [a, b] = els.map(el => el.getBoundingClientRect());
		const axis = els[0].closest('.fr-trend-chart').querySelector('.fr-trend-chart-axis').getBoundingClientRect();
		return a.top > axis.bottom && a.left >= 0 && b.right <= innerWidth && (a.right <= b.left || a.bottom <= b.top);
	}));
	await p.getByRole('tab', { name: '睡眠时长' }).tap();
	assert.deepEqual(await dates.allTextContents(), ['1/1', '12/31']);
});
