import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { open, recordMenu, choose } from './host.mjs';

const add = '.fr-table-tools .mod-cta';
const submit = '.fr-modal-actions .mod-cta';
const tab = '.fr-workout-tabs [role=tab]';
const rows = '.fr-workout-entry';
const mobile = { w: 390, h: 716, phone: true, dark: true };
const button = (p, name) => p.getByRole('button', { name, exact: true });
const active = locator => locator.evaluate(el => el === document.activeElement);
const visibleInputs = row => row.locator('input:visible').evaluateAll(els => els.map(el => el.getAttribute('aria-label').split(' · ').at(-1)));
const strength = ['组数', '每组次数', '重量 (kg)'];
const time = ['时长 (min)'];

test('动作列表较长时仅提供自愿跳转，连续选择保留当前位置，跳转后定位首项输入', async t => {
	const p = await open(t, mobile);
	await p.evaluate(() => {
		view.data.sections[0].actions = Array.from({ length: 30 }, (_, i) => ({
			id: 'stretch-' + i, name: '动作项目 ' + (i + 1), description: '', muscles: [],
		}));
	});
	await p.click(add);
	const picks = p.locator('.fr-workout-picker .fr-pick-action');
	const jump = p.getByRole('button', { name: /填写训练量/ });
	assert.equal(await jump.count(), 0);
	await picks.first().tap();
	await picks.nth(1).tap();
	assert.equal(await p.locator('.fr-modal-body').evaluate(el => el.scrollTop), 0);
	await p.getByRole('button', { name: /已选 2 项.*填写训练量/ }).waitFor();
	assert.match(await jump.innerText(), /已选 2 项/);
	assert.ok(await jump.evaluate(el => {
		const b = el.getBoundingClientRect();
		return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
	}));
	await jump.tap();
	assert.ok(await active(p.locator('.fr-metric-sets input').first()));
	await jump.waitFor({ state: 'hidden' });
	assert.equal(await p.evaluate(() => writes.length), 0);
});

test('窄屏混合训练按行显示常用指标，切换时保留零值、已填值和错误', async t => {
	const p = await open(t, mobile);
	await p.click(add);
	await button(p, '卧推').click();
	await p.locator(tab).filter({ hasText: '核心' }).click();
	await button(p, '平板支撑').click();
	const row = p.locator(rows);
	assert.deepEqual(await visibleInputs(row.nth(1)), time);
	await p.locator(tab).filter({ hasText: '有氧' }).click();
	await button(p, '跑步').click();
	assert.deepEqual(await visibleInputs(row.first()), strength);
	assert.deepEqual(await visibleInputs(row.nth(2)), time);
	await button(p, '全部指标').click();
	assert.deepEqual(await visibleInputs(row.nth(2)), [...strength, ...time]);
	const sets = row.nth(2).locator('.fr-metric-sets input');
	await sets.fill('1.5');
	await row.nth(1).locator('.fr-metric-duration input').fill('0');
	await row.nth(2).locator('.fr-metric-duration input').fill('25');
	await p.click(submit);
	assert.equal(await sets.getAttribute('aria-invalid'), 'true');
	await button(p, '常用指标').click();
	assert.ok(await sets.isVisible());
	assert.ok(await row.nth(2).locator('.rm-field-error').isVisible());
	await sets.fill('2');
	await p.click(submit);
	await p.waitForFunction(() => writes.length === 1);
	assert.deepEqual(await p.evaluate(() => view.data.records.at(-1).cells.actions.slice(1).map(a => [a.sets, a.duration])),
		[[null, 0], [2, 25]]);
});

test('桌面计时项目首次显示时长，混合训练保持四列，缩窄后分行显示', async t => {
	const p = await open(t);
	await p.click(add);
	await p.locator(tab).filter({ hasText: '核心' }).click();
	await button(p, '平板支撑').click();
	const row = p.locator(rows);
	assert.deepEqual(await visibleInputs(row.first()), time);
	await p.locator(tab).first().click();
	await button(p, '卧推').click();
	for (const entry of await row.all()) assert.deepEqual(await visibleInputs(entry), [...strength, ...time]);
	await p.setViewportSize({ width: 390, height: 720 });
	assert.deepEqual(await visibleInputs(row.first()), time);
	assert.deepEqual(await visibleInputs(row.last()), strength);
	assert.ok(await button(p, '全部指标').isVisible());
});

test('宽屏混合行直接填入额外指标时列宽稳定，随后缩窄仍显示零值及校验错误', async t => {
	const p = await open(t, { count: 0 });
	await p.click(add);
	await button(p, '卧推').click();
	await p.locator(tab).filter({ hasText: '有氧' }).click();
	await button(p, '跑步').click();
	const entries = p.locator(rows);
	const duration = entries.first().locator('.fr-metric-duration input');
	const sets = entries.last().locator('.fr-metric-sets input');
	const before = await duration.boundingBox();
	await duration.fill('0');
	assert.deepEqual(await duration.boundingBox(), before);
	assert.ok(await active(duration));
	await sets.fill('1.5');
	await p.click(submit);
	assert.equal(await sets.getAttribute('aria-invalid'), 'true');
	await p.setViewportSize({ width: 360, height: 720 });
	assert.ok(await duration.isVisible());
	assert.equal(await duration.inputValue(), '0');
	assert.ok(await sets.isVisible());
	assert.ok(await entries.last().locator('.rm-field-error').isVisible());
	assert.ok(await active(sets));
	await sets.fill('2');
	await p.click(submit);
	await p.waitForFunction(() => writes.length === 1);
	assert.deepEqual(await p.evaluate(() => view.data.records.at(-1).cells.actions.map(a => [a.sets, a.duration])),
		[[null, 0], [2, null]]);
});

test('清空历史组数后计时动作恢复常用指标，焦点移到同一行可见的时长输入', async t => {
	const p = await open(t, { count: 1, ...mobile });
	await p.evaluate(() => {
		seed.records[0].cells.actions = [{ actionId: 'running', action: '跑步', sets: 3 }];
		external(block(seed));
	});
	await p.waitForFunction(() => view.data.records[0].cells.actions[0].actionId === 'running');
	await p.click(add);
	await p.locator(tab).filter({ hasText: '有氧' }).click();
	await button(p, '跑步').click();
	assert.equal(await p.inputValue('.fr-metric-sets input'), '3');
	await button(p, '清空带入值').click();
	assert.deepEqual(await visibleInputs(p.locator(rows)), time);
	assert.ok(await active(p.locator('.fr-metric-duration input')));
});

test('天气空值使用横线，方向键遇边界停止，清除键向上返回原列', async t => {
	const p = await open(t, mobile);
	await p.click(add);
	const trigger = p.locator('.fr-weather-trigger');
	assert.equal(await trigger.innerText(), '—');
	await trigger.press('ArrowDown');
	const step = async (key, target) => {
		await p.keyboard.press(key);
		assert.ok(await active(button(p, target)), key + ' → ' + target);
	};
	await step('ArrowLeft', '晴天');
	await step('ArrowRight', '多云');
	await step('ArrowRight', '阴天');
	await step('ArrowUp', '阴天');
	await step('ArrowRight', '阴天');
	await step('ArrowDown', '雪天');
	await step('ArrowDown', '浮尘');
	await step('ArrowDown', '清除天气');
	await step('ArrowUp', '浮尘');
	await step('ArrowLeft', '大风');
	await step('ArrowDown', '清除天气');
	await step('ArrowUp', '大风');
	await p.keyboard.press('Enter');
	assert.equal(await trigger.getAttribute('aria-label'), '天气，大风');
	await trigger.tap();
	assert.match(await p.innerText('.fr-weather-menu'), /大风/);
	await p.tap('.fr-weather-clear');
	assert.equal(await trigger.innerText(), '—');
});

test('复制到今天显示来源，保留训练量且不复制附带体重、睡眠、天气或评分', async t => {
	const p = await open(t, { count: 2 });
	await recordMenu(p, 2);
	await choose(p, '复制到今天');
	assert.equal(await p.textContent('.modal-title'), '复制到今天');
	const yesterday = await p.evaluate(() => date(1));
	assert.ok((await p.innerText('.fr-modal-body')).includes(yesterday));
	assert.equal(await p.inputValue('.fr-date-picker'), await p.evaluate(() => date(0)));
	assert.equal(await p.inputValue('.fr-metric-weight input'), '67.5');
	assert.equal(await p.getByLabel('体重 (kg)', { exact: true }).inputValue(), '');
	assert.equal(await p.getByLabel('睡眠 (h)', { exact: true }).inputValue(), '');
	assert.equal(await p.inputValue('.fr-workout-meta select'), '');
	assert.equal(await p.getAttribute('.fr-weather-trigger', 'aria-label'), '天气，未记录');
	assert.equal(await p.getByText('已带入上次训练量').isVisible(), false);
});

test('清空上次训练量时只清未手改的回填值，取消再选不重复回填', async t => {
	const p = await open(t, { count: 1 });
	await p.click(add);
	const bench = button(p, '卧推');
	await bench.click();
	assert.ok(await p.getByText('已带入上次训练量').isVisible());
	await p.fill('.fr-metric-weight input', '70');
	await button(p, '清空带入值').click();
	assert.equal(await p.getByText('已带入上次训练量').isVisible(), false);
	await bench.click();
	await bench.click();
	assert.equal(await p.inputValue('.fr-metric-sets input'), '');
	assert.equal(await p.inputValue('.fr-metric-reps input'), '');
	assert.equal(await p.inputValue('.fr-metric-weight input'), '70');
	await p.click(submit);
	await p.waitForFunction(() => writes.length === 1);
	const item = await p.evaluate(() => view.data.records.at(-1).cells.actions[0]);
	assert.deepEqual([item.sets, item.reps, item.weight], [null, null, 70]);
});

test('目标肌群点按后悬停仍有选中反馈，文字位置不变', async t => {
	const p = await open(t, { dark: true });
	await p.emulateMedia({ reducedMotion: 'reduce' });
	await p.click('.fr-library-button');
	await p.locator('.fr-library-edit').first().click();
	const chip = button(p, '三角肌中束');
	const appearance = () => chip.evaluate(el => {
		const css = getComputedStyle(el);
		return [css.color, css.backgroundColor, css.boxShadow];
	});
	await chip.hover();
	await p.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running'));
	const bounds = await chip.boundingBox();
	const before = await appearance();
	await chip.click();
	assert.equal(await chip.getAttribute('aria-pressed'), 'true');
	await p.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running'));
	assert.ok(await chip.evaluate(el => el.matches(':hover')));
	assert.notDeepEqual(await appearance(), before);
	assert.deepEqual(await chip.boundingBox(), bounds);
});

test('标签在草稿中改名和撤销后，输入标签及操作按钮同步反映当前名称', async t => {
	const p = await open(t);
	await p.click('.fr-library-button');
	await p.click('.fr-library-tab-add');
	const addTag = p.locator('.fr-section-manager-add input');
	await addTag.fill('旧名');
	await addTag.press('Enter');
	const row = p.locator('.fr-section-manager-row').last();
	const rename = row.locator('.fr-section-name');
	const input = row.locator('input');
	await rename.click();
	await input.fill('新名');
	await input.press('Enter');
	const check = async () => {
		assert.equal(await rename.textContent(), '新名');
		assert.equal(await input.evaluate(el => el.labels[0].textContent), '标签名称 · 新名');
		assert.equal(await row.locator('.rm-icon').getAttribute('aria-label'), '新名标签操作');
	};
	await check();
	await rename.click();
	await input.fill('放弃改名');
	await input.press('Escape');
	await check();
	assert.equal(await p.evaluate(() => writes.length), 0);
});

test('手机横竖屏分类标签有足够触控高度，长标签不挡住下一项且全名可读', async t => {
	const p = await open(t, { ...mobile, font: 14 });
	const name = '专项训练'.repeat(18);
	await p.evaluate(label => { view.data.sections[0].name = label; }, name);
	for (const trigger of [add, '.fr-library-button']) {
		await p.click(trigger);
		const tabs = p.locator(tab);
		const first = tabs.first();
		assert.equal(await first.textContent(), name);
		assert.ok(await first.evaluate(el => el.offsetWidth < el.parentElement.clientWidth * .85));
		assert.ok(await tabs.nth(1).evaluate(el => el.getBoundingClientRect().left < el.parentElement.getBoundingClientRect().right));
		await first.focus();
		assert.equal(await first.getAttribute('title'), name);
		assert.ok(await tabs.evaluateAll(els => els.every(el => el.offsetHeight >= 40)));
		await first.press('ArrowRight');
		assert.ok(await active(tabs.nth(1)));
		await p.keyboard.press('Escape');
		await p.setViewportSize({ width: 716, height: 390 });
	}
});
