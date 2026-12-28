import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { open, recordMenu, choose } from './host.mjs';

const add = '.fr-table-tools .mod-cta';
const submit = '.fr-modal-actions .mod-cta';

test('窄屏大字号跳转保留可见计数和足够触控高度，操作栏不增行', async t => {
	const p = await open(t, { w: 320, h: 540, font: 20, phone: true, dark: true });
	await p.evaluate(() => {
		view.data.sections[0].actions = Array.from({ length: 30 }, (_, i) => ({
			id: 'train-' + i, name: '运动项目 ' + (i + 1), description: '', muscles: [],
		}));
	});
	await p.click(add);
	const picks = p.locator('.fr-pick-action');
	const jump = p.getByRole('button', { name: /已选 2 项.*填写训练量/ });
	await picks.first().tap();
	await picks.nth(1).tap();
	await jump.waitFor();
	assert.match(await jump.innerText(), /已选 2 项/);
	assert.match(await jump.innerText(), /填写训练量/);
	assert.ok(await jump.evaluate(el => {
		const b = el.getBoundingClientRect();
		return b.height >= 40 && el.scrollWidth <= el.clientWidth + 1
			&& [...el.parentElement.children].every(button => {
				const r = button.getBoundingClientRect();
				return r.top < b.bottom && r.bottom > b.top
					&& button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
			});
	}));
	await jump.tap();
	assert.ok(await p.locator('.fr-metric-sets input').first().evaluate(el => el === document.activeElement));
	await jump.waitFor({ state: 'hidden' });
});

async function mixedTraining(t) {
	const p = await open(t, { count: 0 });
	await p.click(add);
	await p.getByRole('button', { name: '卧推', exact: true }).click();
	await p.getByRole('tab', { name: '有氧' }).click();
	await p.getByRole('button', { name: '跑步', exact: true }).click();
	return p;
}

async function narrowTraining(p) {
	await p.setViewportSize({ width: 360, height: 720 });
	// 在容器查询和 ResizeObserver 都已生效的下一帧检查可见的训练量。
	await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

test('宽屏混合训练填额外指标后缩窄，首次切换就能展开，零值和错误仍可见', async t => {
	const p = await mixedTraining(t);
	const rows = p.locator('.fr-workout-entry');
	const visible = rows.locator('input:visible');
	const duration = rows.first().locator('.fr-metric-duration input');
	const sets = rows.last().locator('.fr-metric-sets input');
	await duration.fill('0');
	await sets.fill('1.5');
	await p.click(submit);
	assert.equal(await visible.count(), 8);
	await narrowTraining(p);
	await p.getByRole('button', { name: '全部指标' }).waitFor();
	const common = await visible.count();
	assert.equal(common, 4, '常用指标应已收起空白项');
	await p.getByRole('button', { name: '全部指标' }).click();
	assert.equal(await visible.count(), 8);
	await p.getByRole('button', { name: '常用指标' }).click();
	assert.equal(await visible.count(), common);
	assert.ok(await duration.isVisible());
	assert.equal(await duration.inputValue(), '0');
	assert.ok(await sets.isVisible());
	assert.equal(await sets.inputValue(), '1.5');
	assert.ok(await rows.last().locator('.rm-field-error').isVisible());
});

test('缩窄混合训练时保留正在编辑的空白额外指标', async t => {
	const p = await mixedTraining(t);
	const duration = p.locator('.fr-metric-duration input').first();
	await duration.focus();
	await narrowTraining(p);
	await p.getByRole('button', { name: '全部指标' }).waitFor();
	assert.ok(await duration.evaluate(el => el.getClientRects().length > 0 && el === document.activeElement));
	assert.ok(await p.locator('.fr-metric-sets input').first().isVisible());
	await p.setViewportSize({ width: 1180, height: 750 });
	assert.equal(await p.locator('.fr-workout-entry input:visible').count(), 8);
	await narrowTraining(p);
	await p.keyboard.type('15');
	assert.equal(await duration.inputValue(), '15');
	await p.click(submit);
	await p.waitForFunction(() => writes.length === 1);
	assert.equal(await p.evaluate(() => view.data.records.at(-1).cells.actions[0].duration), 15);
});

test('触屏点选被截断的分类后可读全名，不重复提示，切到短分类后收起', async t => {
	const p = await open(t, { w: 320, h: 540, font: 20, phone: true });
	const baseline = await p.evaluate(() => resources());
	const name = '专项训练'.repeat(12) + 'end'.repeat(20);
	await p.evaluate(label => {
		view.data.sections[1].name = label;
		view.data.sections[2].name = '肌肉专项训练和康复力量耐力';
	}, name);
	for (const trigger of [add, '.fr-library-button']) {
		await p.click(trigger);
		const tabs = p.locator('.fr-workout-tabs [role=tab]');
		const long = tabs.nth(1);
		await long.tap();
		assert.equal(await long.getAttribute('aria-selected'), 'true');
		assert.equal(await long.getAttribute('title'), null);
		const caption = p.locator('.fr-section-caption:visible');
		assert.equal(await caption.count(), 1);
		assert.equal(await caption.innerText(), name);
		assert.ok(await caption.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1));
		assert.ok(await p.locator('.fr-modal-body').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
		await long.tap();
		assert.equal(await caption.count(), 1);
		await tabs.nth(2).tap();
		assert.equal(await caption.innerText(), '肌肉专项训练和康复力量耐力');
		await p.setViewportSize({ width: 720, height: 360 });
		await caption.waitFor({ state: 'hidden' });
		await p.setViewportSize({ width: 320, height: 540 });
		await caption.waitFor();
		await tabs.first().tap();
		assert.equal(await caption.count(), 0);
		await p.keyboard.press('Escape');
		assert.deepEqual(await p.evaluate(() => resources()), baseline);
	}
});

test('空表提示属于整个表单，任一有效内容都能立即解除，空白备注仍阻止保存', async t => {
	const p = await open(t, { w: 360, h: 720, phone: true });
	await p.click(add);
	const warning = p.getByText(/请填写当日信息/);
	const emptySubmit = async () => {
		await p.click(submit);
		assert.ok(await warning.isVisible());
		assert.equal(await p.locator('.fr-workout-modal [aria-invalid=true]').count(), 0);
		assert.equal(await p.evaluate(() => writes.length), 0);
	};
	for (const [field, value] of [
		[p.getByLabel('体重 (kg)', { exact: true }), '65'],
		[p.getByLabel('睡眠 (h)', { exact: true }), '0'],
		[p.locator('textarea'), '恢复训练'],
	]) {
		await emptySubmit();
		await field.fill(value);
		assert.equal(await warning.isVisible(), false);
		await field.fill('');
	}
	await emptySubmit();
	await p.selectOption('.fr-workout-meta select', '4');
	assert.equal(await warning.isVisible(), false);
	await p.selectOption('.fr-workout-meta select', '');
	await emptySubmit();
	await p.click('.fr-weather-trigger');
	await p.getByRole('button', { name: '晴天', exact: true }).click();
	assert.equal(await warning.isVisible(), false);
	await p.click('.fr-weather-trigger');
	await p.click('.fr-weather-clear');
	await p.fill('textarea', '   ');
	await emptySubmit();
	await p.locator('.fr-workout-picker button').first().click();
	assert.equal(await warning.isVisible(), false);
	await p.click(submit);
	await p.waitForFunction(() => writes.length === 1);
	assert.equal(await p.evaluate(() => view.data.records.at(-1).cells.actions.length), 1);
});

async function withSharedNames(t, viewport) {
	const p = await open(t, { count: 1, ...viewport });
	await p.evaluate(() => {
		const sections = ['肩部', '康复训练和肩袖稳定性专项训练'.repeat(4)].map((name, i) => ({
			id: 'group-' + i, name, collapsed: false,
			actions: [{ id: 'raise-' + i, name: '侧平举', muscles: [], description: '' }],
		}));
		const actions = [0, 1, 0].map(i => ({ action: '侧平举', actionId: 'raise-' + i, sets: 3 }));
		external(block({ schemaVersion: 3, sections, records: [{ id: 'same', cells: { date: date(0), actions } }] }));
	});
	await p.waitForSelector('[data-action-id="raise-1"]');
	return p;
}

test('同名动作的长分类换到次行，编辑、更多菜单及删除确认能辨明所属分类', async t => {
	const p = await withSharedNames(t, { w: 360, h: 720, dark: true, font: 20 });
	await p.click('.fr-library-button');
	await p.fill('.fr-library-tools input', '侧平举');
	const row = p.locator('.fr-library-action[data-action-id="raise-1"]');
	await row.waitFor();
	const name = await row.locator('.fr-library-name').boundingBox();
	const category = await row.locator('.fr-search-category').boundingBox();
	assert.ok(category.y >= name.y + name.height - 1);
	assert.ok(name.width >= 3 * 19);
	assert.ok(await p.locator('.fr-modal-body').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	assert.match(await row.locator('.fr-library-more').getAttribute('aria-label'), /康复训练/);
	await row.locator('.fr-library-edit').click();
	assert.match(await p.textContent('.modal-title'), /康复训练/);
	await p.click('.fr-back');
	await row.locator('.fr-library-more').click();
	await choose(p, '删除运动项目');
	assert.match(await p.textContent('.fr-confirm-delete-message'), /侧平举.*康复训练/);
	assert.match(await p.getAttribute('.fr-library-confirm .mod-warning', 'aria-label'), /侧平举.*康复训练/);
	await p.keyboard.press('Escape');
	assert.equal(await p.evaluate(() => writes.length), 0);
});

test('训练量按分类及重复序号区分同名动作，移除和恢复后保存仍按原 ID 关联', async t => {
	const p = await withSharedNames(t);
	await recordMenu(p);
	await choose(p, '编辑训练记录');
	const rows = p.locator('.fr-workout-entry');
	for (const [i, label] of [[0, /侧平举（1）.*肩部/], [1, /侧平举.*康复训练/], [2, /侧平举（2）.*肩部/]]) {
		const row = rows.nth(i);
		assert.match(await row.locator('.fr-workout-entry-name').textContent(), label);
		assert.match(await row.locator('.fr-workout-remove').getAttribute('aria-label'), label);
		for (const input of await row.locator('input').all()) assert.match(await input.getAttribute('aria-label'), label);
	}
	await rows.first().locator('.fr-workout-remove').click();
	await p.getByRole('button', { name: /恢复侧平举（1）.*肩部/ }).click();
	await rows.nth(1).locator('.fr-metric-sets input').fill('5');
	await p.click(submit);
	await p.waitForFunction(() => !dialogs.length);
	assert.deepEqual(await p.evaluate(() => view.data.records[0].cells.actions.map(a => [a.actionId, a.action, a.sets])),
		[['raise-0', '侧平举', 3], ['raise-1', '侧平举', 5], ['raise-0', '侧平举', 3]]);
	await recordMenu(p, 1);
	await choose(p, '删除此运动项目');
	assert.match(await p.textContent('.fr-confirm-delete-message'), /第 2 项.*侧平举.*康复训练.*5 组/);
	assert.ok(await p.getByRole('button', { name: /删除第 2 项.*侧平举.*康复训练/ }).isVisible());
});

async function openHistory(t, ids, sections) {
	const p = await open(t, { count: 1 });
	await p.evaluate(({ ids, sections }) => {
		const actions = ids.map((actionId, i) => ({ actionId, action: '侧平举', sets: i + 1 }));
		external(block({ schemaVersion: 3, sections, records: [{ id: 'legacy', cells: { date: date(0), actions } }] }));
	}, { ids, sections });
	await p.waitForFunction(() => view.data.records[0].id === 'legacy');
	await recordMenu(p);
	await choose(p, '编辑训练记录');
	return p;
}

const shoulder = {
	id: 'shoulder', name: '肩部', collapsed: false,
	actions: [{ id: 'current', name: '侧平举', muscles: [], description: '' }],
};

test('已删除动作与在库项目同名时，行内恢复保留原位置、输入和删除对象', async t => {
	const p = await openHistory(t, ['old', 'current'], [shoulder]);
	const rows = p.locator('.fr-workout-entry');
	const labels = await rows.locator('.fr-workout-entry-name').allTextContents();
	assert.match(labels[0], /侧平举.*历史/);
	assert.match(labels[1], /侧平举.*肩部/);
	await rows.first().locator('.fr-metric-sets input').fill('7');
	await p.getByRole('button', { name: /移除侧平举.*历史/ }).click();
	await p.getByRole('button', { name: /恢复侧平举.*历史/ }).click();
	assert.deepEqual(await rows.locator('.fr-workout-entry-name').allTextContents(), labels);
	await p.click(submit);
	await p.waitForFunction(() => !dialogs.length);
	assert.deepEqual(await p.evaluate(() => view.data.records[0].cells.actions.map(a => [a.actionId, a.action, a.sets])),
		[['old', '侧平举', 7], ['current', '侧平举', 2]]);
	for (const [i, match] of [[0, /侧平举.*历史/], [1, /侧平举.*肩部/]]) {
		await recordMenu(p, i);
		await choose(p, '删除此运动项目');
		assert.match(await p.textContent('.fr-confirm-delete-message'), match);
		assert.match(await p.getAttribute('.fr-confirm-delete-modal .mod-warning', 'aria-label'), match);
		await p.keyboard.press('Escape');
	}
	assert.equal(await p.evaluate(() => writes.length), 1);
});

test('多个历史 ID 与同名快照逐行区分，全部移除后可逆序恢复，保存不回填 ID', async t => {
	const ids = ['old-a', 'old-b', null, 'old-a', null];
	const p = await openHistory(t, ids, []);
	const rows = p.locator('.fr-workout-entry');
	const labels = await rows.locator('.fr-workout-entry-name').allTextContents();
	assert.equal(new Set(labels).size, ids.length);
	assert.match(labels[2], /快照/);
	const remove = await rows.locator('.fr-workout-remove').evaluateAll(els => els.map(el => el.getAttribute('aria-label')));
	assert.equal(new Set(remove).size, ids.length);
	for (const metric of ['sets', 'reps', 'weight', 'duration']) {
		const names = await rows.locator('.fr-metric-' + metric + ' input').evaluateAll(els => els.map(el => el.getAttribute('aria-label')));
		assert.equal(new Set(names).size, ids.length);
	}
	for (const name of remove) await p.getByRole('button', { name, exact: true }).click();
	assert.equal(await rows.count(), 0);
	for (const name of remove.reverse()) await p.getByRole('button', { name: name.replace('移除', '恢复'), exact: true }).click();
	assert.deepEqual(await rows.locator('.fr-workout-entry-name').allTextContents(), labels);
	await p.click(submit);
	await p.waitForFunction(() => !dialogs.length);
	assert.deepEqual(await p.evaluate(() => view.data.records[0].cells.actions.map(a => [a.actionId, a.sets])),
		ids.map((id, i) => [id, i + 1]));
	for (const [i, context] of [[0, '历史动作 · 第 1 项'], [1, '历史动作 · 第 2 项'], [2, '名称快照']]) {
		await recordMenu(p, i);
		await choose(p, '删除此运动项目');
		const label = '第 ' + (i + 1) + ' 项「侧平举 · ' + context + '」';
		assert.ok((await p.textContent('.fr-confirm-delete-message')).includes(label));
		assert.equal(await p.getAttribute('.fr-confirm-delete-modal .mod-warning', 'aria-label'), '删除' + label);
		await p.keyboard.press('Escape');
	}
	assert.equal(await p.evaluate(() => writes.length), 1);
});

test('从选择器新增同名项目不改变原历史行，单行选择仍能切换', async t => {
	const p = await openHistory(t, ['removed'], [shoulder]);
	const pick = p.locator('.fr-workout-picker .fr-pick-action');
	assert.match(await pick.textContent(), /侧平举.*肩部/);
	await pick.click();
	const rows = p.locator('.fr-workout-entry');
	assert.match(await rows.first().locator('input').first().getAttribute('aria-label'), /侧平举.*历史/);
	assert.match(await rows.last().locator('input').first().getAttribute('aria-label'), /侧平举.*肩部/);
	await pick.click();
	assert.equal(await rows.count(), 1);
	await pick.click();
	await p.click(submit);
	await p.waitForFunction(() => !dialogs.length);
	assert.deepEqual(await p.evaluate(() => view.data.records[0].cells.actions.map(a => a.actionId)), ['removed', 'current']);
});

test('超长分类在新增和编辑时可滚动查看全文，短分类沿用原生标题', async t => {
	const p = await withSharedNames(t, { w: 320, h: 540, phone: true, font: 20 });
	const full = '康复训练和肩袖稳定性专项训练'.repeat(12);
	await p.evaluate(name => { view.data.sections[1].name = name; }, full);
	await p.click('.fr-library-button');
	await p.locator('.fr-library-edit').first().click();
	assert.equal(await p.textContent('.modal-title'), '编辑运动项目 · 肩部');
	await p.click('.fr-back');
	await p.click('.fr-library-add');
	assert.equal(await p.textContent('.modal-title'), '新增运动项目 · 肩部');
	await p.click('.fr-back');
	await p.locator('.fr-workout-tabs [role=tab]').last().click();
	for (const [trigger, title] of [['.fr-library-edit', '编辑运动项目'], ['.fr-library-add', '新增运动项目']]) {
		await p.locator(trigger).first().click();
		assert.ok((await p.textContent('.modal-title')).startsWith(title));
		assert.ok((await p.textContent('.modal-title')).length < 24);
		assert.ok((await p.textContent('.fr-action-editor')).includes(full));
		for (const [width, height] of [[320, 540], [720, 340]]) {
			await p.setViewportSize({ width, height });
			const body = p.locator('.fr-modal-body');
			await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
			assert.ok(await body.evaluate(el => el.scrollTop > 0 && el.scrollWidth <= el.clientWidth + 1));
			assert.ok(await p.locator(submit).evaluate(el => {
				const r = el.getBoundingClientRect();
				return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
			}));
		}
		await p.click('.fr-back');
	}
	assert.equal(await p.evaluate(() => writes.length), 0);
});

test('图标浮层 Tab 正反向离开均关闭并释放作用域，内部 Esc 仅返回触发按钮', async t => {
	const p = await open(t, { w: 360, h: 700, dark: true });
	await p.click('.fr-library-button');
	await p.locator('.fr-library-edit').first().click();
	const trigger = p.locator('.fr-change-icon');
	const panel = p.locator('.fr-icon-popover');
	const active = target => target.evaluate(el => el === document.activeElement);
	await trigger.press('Enter');
	assert.equal(await p.evaluate(() => scopeCount()), 2);
	await panel.locator('summary').press('Tab');
	assert.ok(await active(p.locator('.fr-target-muscles .fr-tag').first()));
	assert.equal(await panel.isVisible(), false);
	assert.equal(await p.evaluate(() => scopeCount()), 1);
	await trigger.press('Enter');
	await p.keyboard.press('Shift+Tab');
	assert.ok(await active(trigger));
	assert.ok(await panel.isVisible());
	await p.keyboard.press('Shift+Tab');
	assert.ok(await active(p.locator('.fr-action-top input')));
	assert.equal(await panel.isVisible(), false);
	assert.equal(await p.evaluate(() => scopeCount()), 1);
	await trigger.press('Enter');
	await panel.getByRole('button', { name: '计时器', exact: true }).press('Escape');
	assert.ok(await active(trigger));
	assert.equal(await panel.isVisible(), false);
	assert.equal(await p.evaluate(() => scopeCount()), 1);
	await p.keyboard.press('Escape');
	assert.deepEqual(await p.evaluate(() => [scopeCount(), dialogs.length, writes.length]), [0, 0, 0]);
});
