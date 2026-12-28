import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { open, choose, recordMenu } from './host.mjs';

test('纯力量日和含时长的日期保持同列读数对齐，窄行时长换行', async t => {
	const p = await open(t, { w: 1480, h: 820, count: 2, dark: true });
	await p.evaluate(() => {
		for (const record of seed.records) record.cells.actions[0].weight = 121.25;
		seed.records[0].cells.actions[0].duration = 35.5;
		external(block(seed));
	});
	await p.waitForSelector('.fr-amount-duration');
	const aligned = async () => {
		for (const field of ['weight', 'sets', 'reps']) {
			const right = await p.locator('.fr-record-item[data-entry-index="0"] .fr-amount-' + field)
				.evaluateAll(els => els.map(el => el.getBoundingClientRect().right));
			assert.ok(Math.abs(right[0] - right[1]) < 1, field + ' ' + right);
		}
	};
	const nextLine = () => p.locator('.fr-amount-duration').evaluate(el =>
		el.getBoundingClientRect().top >= el.previousElementSibling.getBoundingClientRect().bottom - 1);
	const rowWidth = () => p.locator('.fr-record-item').first().evaluate(el =>
		el.getBoundingClientRect().width / parseFloat(getComputedStyle(el).fontSize));
	assert.ok(await rowWidth() >= 31);
	await aligned();
	assert.equal(await nextLine(), false);
	assert.ok(await p.locator('.fr-record-notes').evaluate(el =>
		el.offsetWidth > el.closest('.fr-record-card').querySelector('.fr-record-item').offsetWidth));
	// 模拟宿主固定了面板宽度。只调窄分栏，验证布局跟随行宽而非视口。
	await p.evaluate(() => { document.querySelector('main').style.width = '1370px'; });
	assert.ok(await rowWidth() < 31);
	await aligned();
	assert.equal(await nextLine(), true);
	await p.evaluate(() => external(block({ schemaVersion: 3, records: ['卧推', '俯卧撑'].map((action, i) => ({
		id: 'plain-' + i, cells: { date: date(0), actions: [action] },
	})) })));
	await p.waitForSelector('[data-focus="action:0:plain-1"]');
	const rows = p.locator('.fr-record-item');
	assert.equal(await rows.count(), 2);
	assert.ok(await rows.evaluateAll(([a, b]) => a.getBoundingClientRect().top === b.getBoundingClientRect().top &&
		getComputedStyle(b, '::before').width === '1px'));
});

test('极窄日志不同位数和缺项仍按指标对齐，时长另起一行且不挤占菜单', async t => {
	const p = await open(t, { w: 320, h: 540, phone: true, font: 20, dark: true, count: 1 });
	await p.evaluate(() => {
		seed.records[0].cells.actions = [
			{ action: '卧推', weight: 121.25, sets: 10, reps: 8, duration: 12.5 },
			{ action: '深蹲', weight: 5, sets: 2, reps: 12 },
			{ action: '俯卧撑', sets: 4, reps: 9 },
			{ action: '跑步', duration: 5 },
		];
		external(block(seed));
	});
	await p.waitForSelector('.fr-amount-duration');
	for (const width of [320, 260]) {
		await p.evaluate(w => { document.querySelector('main').style.width = w + 'px'; }, width);
		for (const field of ['weight', 'sets', 'reps', 'duration']) {
			const edges = await p.locator('.fr-amount-' + field).evaluateAll(els => els.map(el => {
				const range = document.createRange();
				range.selectNodeContents(el);
				return range.getBoundingClientRect().right;
			}));
			assert.ok(edges.length >= 2 && Math.max(...edges) - Math.min(...edges) < 1, field + ' ' + edges);
		}
		assert.ok(await p.locator('.fr-record-item').evaluateAll(items => items.every(item => {
			const menu = item.querySelector('.fr-record-more').getBoundingClientRect();
			return item.scrollWidth <= item.clientWidth && [...item.querySelectorAll('.fr-record-meta > span')].every(el =>
				el.getBoundingClientRect().right <= menu.left && el.scrollWidth <= el.clientWidth + 1);
		})));
		assert.ok(await p.locator('.fr-amount-duration').first().evaluate(el =>
			el.getBoundingClientRect().top >= el.previousElementSibling.getBoundingClientRect().bottom - 1));
	}
});

test('同日多笔的日期和总量独立，各笔读数、评分和菜单就近排列，备注跟随原记录', async t => {
	for (const [w, font] of [[390, 16], [320, 20]]) {
		const p = await open(t, { phone: true, w, font, dark: w === 320 });
		await p.evaluate(() => external(block({ schemaVersion: 3, records: [
			{ id: 'a', cells: { date: date(0), weather: '晴天', weight: 61, rating: 5, notes: '晨练', actions: ['卧推', '俯卧撑'] } },
			{ id: 'b', cells: { date: date(0), weather: '多云', weight: 70.35, sleepHours: 7.5, rating: 4, notes: '晚间复测' } },
			{ id: 'c', cells: { date: date(0), rating: 2, notes: '较疲劳' } },
		] })));
		await p.waitForSelector('[data-focus="note:c"]');
		assert.equal(await p.locator('.fr-day-header button').count(), 0);
		assert.equal(await p.textContent('.fr-day-total'), '2 项运动');
		assert.equal(await p.locator('.fr-day-weight').count(), 1);
		assert.deepEqual(await p.locator('.fr-day-source').evaluateAll(els => els.map(el => el.dataset.source)), ['a', 'b', 'c']);
		assert.deepEqual(await p.locator('.fr-record-rating').allTextContents(), ['★★★★★', '★★★★', '★★']);
		const values = p.locator('.fr-day-source[data-source=b]');
		assert.ok(await values.evaluate(el => {
			const menu = el.querySelector('.fr-record-more');
			return !!menu && menu === [...el.querySelectorAll('button')].at(-1) &&
				menu.getBoundingClientRect().left >= el.querySelector('.fr-record-rating').getBoundingClientRect().right &&
				el.scrollWidth <= el.clientWidth;
		}));
		assert.ok(await p.evaluate(() => {
			const y = key => document.querySelector('[data-focus="' + key + '"]').getBoundingClientRect().top;
			return y('rating:a') < y('note:a') && y('note:a') < y('rating:b') && y('rating:b') < y('note:b') &&
				y('note:b') < y('rating:c') && y('rating:c') < y('note:c');
		}));
		await values.locator('.fr-record-more').tap();
		await choose(p, '编辑体重和睡眠记录');
		assert.equal(await p.inputValue('textarea'), '晚间复测');
		await p.keyboard.press('Escape');
		await p.tap('[data-focus="rating:a"]');
		assert.equal(await p.inputValue('textarea'), '晨练');
		await p.keyboard.press('Escape');
		assert.equal(await p.evaluate(() => writes.length), 0);
	}
});

test('桌面日志更多按钮保持占位，悬停和键盘聚焦时可见，与右键菜单一致', async t => {
	const p = await open(t, { count: 1 });
	const row = p.locator('.fr-record-item').first();
	const more = row.locator('.fr-record-more');
	assert.equal(await more.count(), 1);
	const opacity = () => more.evaluate(el => getComputedStyle(el).opacity);
	const position = () => row.locator('.fr-record-meta').boundingBox();
	const before = await position();
	assert.equal(await opacity(), '0');
	await row.hover();
	assert.equal(await opacity(), '1');
	assert.deepEqual(await position(), before);
	await p.mouse.move(0, 0);
	const actions = await recordMenu(p);
	await p.evaluate(() => menu.hide());
	await p.keyboard.press('Tab');
	assert.ok(await more.evaluate(el => el === document.activeElement));
	assert.equal(await opacity(), '1');
	await p.keyboard.press('Enter');
	assert.deepEqual(await p.evaluate(() => menu.items.map(i => i.title)), actions);
	await choose(p, '编辑训练记录');
	await p.keyboard.press('Escape');
	await row.locator('.fr-record-content').click();
	assert.equal(await p.locator('.fr-record-item.is-selected').count(), 1);
	await more.click();
	assert.deepEqual(await p.evaluate(() => menu.items.map(i => i.title)), actions);
});

test('宽屏触摸桌面保留联动，更多入口无需悬停即可点按', async t => {
	const p = await open(t, { w: 1440, h: 900, phone: true, count: 1 });
	await p.evaluate(async () => {
		window.require('obsidian').Platform.isMobile = false;
		await view.refresh();
	});
	const more = p.locator('.fr-record-more').first();
	assert.ok(await more.evaluate(el => matchMedia('(any-pointer: coarse)').matches &&
		getComputedStyle(el).opacity === '1' && el.offsetWidth >= 44 && el.offsetHeight >= 44));
	await p.locator('.fr-record-content').first().tap();
	assert.equal(await p.locator('.fr-record-item.is-selected').count(), 1);
	await more.tap();
	await choose(p, '编辑训练记录');
	assert.equal(await p.textContent('.modal-title'), '编辑训练记录');
});
