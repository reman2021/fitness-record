import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { open, recordMenu, choose } from './host.mjs';

const save = '.fr-workout-modal .mod-cta';
const confirm = '.fr-confirm-delete-modal .mod-warning';
const message = '.fr-confirm-delete-message';
const banner = '.fr-modal-body .fr-state-banner';
const path = '[aria-label="数据文件"]';
const title = '[aria-label="视图标题"]';

async function conflict(p) {
	await p.evaluate(() => external(block({ schemaVersion: 3, records: [] })));
	await p.waitForSelector(banner);
	await p.keyboard.press('Enter');
	assert.equal(await p.locator(banner).count(), 1);
	assert.equal(await p.evaluate(() => writes.length), 0);
}

async function keep(p) {
	await p.locator(banner).getByRole('button', { name: '保留当前内容' }).click();
	await p.waitForSelector(banner, { state: 'detached' });
	assert.equal(await p.evaluate(() => writes.length), 0);
}

test('输入备注时收到外部更新，回车不丢草稿，保留后才可再次保存', async t => {
	const p = await open(t);
	await p.click('.fr-table-tools .mod-cta');
	await p.fill('textarea', '第一行');
	await conflict(p);
	assert.equal(await p.inputValue('textarea'), '第一行\n');
	assert.ok(await p.isDisabled(save));
	await keep(p);
	await p.fill('textarea', '第一行\n第二行');
	await p.click(save);
	await p.waitForFunction(() => writes.length === 1);
	assert.equal(await p.evaluate(() => view.data.records.at(-1).cells.notes), '第一行\n第二行');
});

test('手机长表单收到外部更新，暂停原因和处理入口常驻，输入与版本选择互不干扰', async t => {
	for (const [w, h, font] of [[390, 640, 16], [320, 540, 20], [720, 340, 16]]) {
		const p = await open(t, { w, h, font, phone: true, dark: font === 20 });
		await p.tap('.fr-table-tools .mod-cta');
		await p.locator('.fr-pick-action').first().tap();
		await p.fill('textarea', '保留草稿');
		await conflict(p);
		assert.equal(await p.inputValue('textarea'), '保留草稿\n');
		assert.ok(await p.isDisabled(save));
		await p.locator('.fr-modal-body').evaluate(el => el.scrollTop = el.scrollHeight);
		const title = p.locator('.fr-modal-body .fr-state-title');
		assert.match(await title.textContent(), /外部更新.*暂停保存/);
		const visible = el => {
			const b = el.getBoundingClientRect();
			return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
		};
		assert.ok(await title.evaluate(visible));
		assert.ok(await p.locator('textarea').evaluate(el => el === document.activeElement));
		assert.ok(await p.locator('textarea').evaluate(visible));
		const jump = p.locator('.fr-modal-body').getByRole('button', { name: '查看选项' });
		assert.ok(await jump.evaluate(visible));
		await jump.tap();
		await p.keyboard.press('Enter');
		assert.equal(await p.evaluate(() => writes.length), 0);
		assert.ok(await p.locator(banner + ' .fr-state-actions button').last().evaluate(visible));
		await keep(p);
		assert.equal(await title.count(), 0);
		assert.equal(await p.inputValue('textarea'), '保留草稿\n');
		assert.ok(await p.isEnabled(save));
	}
});

test('确认删除时收到外部更新，回车不选择版本，保留后仍可取消删除', async t => {
	const p = await open(t, { count: 1 });
	await recordMenu(p);
	await choose(p, '删除此运动项目');
	await p.focus(confirm);
	await conflict(p);
	assert.ok(await p.isDisabled(confirm));
	await keep(p);
	assert.ok(await p.isEnabled(confirm));
	await p.keyboard.press('Escape');
	assert.deepEqual(await p.evaluate(() => [dialogs.length, writes.length]), [0, 0]);
});

test('运动库冲突期间切换页面，保留输入且新页面的提交也须等待选择', async t => {
	const p = await open(t);
	await p.getByRole('button', { name: '运动库', exact: true }).click();
	const bench = '.fr-library-action[data-action-id="bench-press"]';
	await p.click(bench + ' .fr-library-edit');
	const name = p.getByLabel('名称', { exact: true });
	await name.fill('未保存的名称');
	await conflict(p);
	assert.equal(await name.inputValue(), '未保存的名称');
	assert.ok(await p.isDisabled('.fr-modal-actions .mod-cta'));
	await p.click('.fr-back');
	await p.click(bench + ' .fr-library-more');
	await choose(p, '删除运动项目');
	assert.ok(await p.isDisabled('.fr-modal-actions .mod-warning'));
	await keep(p);
	assert.ok(await p.isEnabled('.fr-modal-actions .mod-warning'));
});

test('从备注菜单删除多字段记录时列出全部内容，取消保留，确认不影响同日其他记录', async t => {
	const p = await open(t, { phone: true, w: 390, h: 760, dark: true });
	await p.evaluate(() => external(block({ schemaVersion: 3, records: [
		{ id: 'mixed', cells: { date: date(0), weather: '晴天', rating: 5, notes: '散步' } },
		{ id: 'other', cells: { date: date(0), weight: 62 } },
	] })));
	const more = p.locator('.fr-note-entry .fr-record-more');
	await more.tap();
	assert.equal(await p.evaluate(() => menu.items.at(-1).title), '删除整条记录');
	await choose(p, '删除整条记录');
	assert.equal(await p.textContent('.modal-title'), '删除整条记录');
	const text = await p.textContent(message);
	for (const value of [await p.evaluate(() => date(0)), '晴天', '5 星', '备注']) assert.ok(text.includes(value), text);
	assert.ok(!text.includes('62 kg'));
	await p.keyboard.press('Escape');
	assert.equal(await p.evaluate(() => writes.length), 0);
	await more.tap();
	await choose(p, '删除整条记录');
	await p.tap(confirm);
	await p.waitForFunction(() => writes.length === 1);
	assert.deepEqual(await p.evaluate(() => view.data.records.map(r => r.id)), ['other']);
});

test('同名训练按序号和训练量确认，最后一项明确会一并删除日常信息', async t => {
	const p = await open(t, { duplicate: true, count: 1 });
	await recordMenu(p, 1);
	await choose(p, '删除此运动项目');
	const text = await p.textContent(message);
	for (const value of [await p.evaluate(() => date(0)), '第 2 项', '卧推', '50 kg', '保留']) assert.ok(text.includes(value), text);
	assert.ok(await p.locator(confirm).evaluate(button => document.getElementById(button.getAttribute('aria-describedby'))
		=== document.querySelector('.fr-confirm-delete-message')));
	await p.click(confirm);
	await p.waitForFunction(() => !dialogs.length);
	assert.deepEqual(await p.evaluate(() => view.data.records[0].cells.actions.map(a => a.weight)), [67.5]);
	await recordMenu(p);
	await choose(p, '删除训练记录');
	const whole = await p.textContent(message);
	for (const value of ['整条训练记录', '卧推', '67.5 kg', '65.8 kg', '7 小时', '晴天', '1 星', '备注']) {
		assert.ok(whole.includes(value), whole);
	}
	await p.keyboard.press('Escape');
	assert.equal(await p.evaluate(() => writes.length), 1);
});

test('重复动作定位训练量，分别移除和逆序恢复，跨分类仍按原顺序保存各行输入', async t => {
	const p = await open(t, { count: 1 });
	await p.evaluate(() => {
		const record = seed.records[0];
		record.cells.actions.push({ actionId: 'bench-press', action: '卧推', sets: 2, weight: 50 });
		external(block(seed));
	});
	await p.waitForFunction(() => view.data.records[0].cells.actions.length === 3);
	await recordMenu(p);
	await choose(p, '编辑训练记录');
	const picker = p.locator('.fr-pick-action').filter({ hasText: /^卧推/ });
	const weights = p.locator('.fr-workout-entry .fr-metric-weight input');
	assert.equal(await picker.textContent(), '卧推 ×2');
	await weights.first().fill('71');
	await weights.last().fill('52');
	await picker.click();
	assert.equal(await weights.count(), 3);
	assert.ok(await p.locator('.fr-workout-entry').first().evaluate(row => row.contains(document.activeElement)));
	await p.locator('.fr-workout-remove').first().click();
	await picker.click();
	assert.equal(await weights.count(), 2);
	await p.locator('.fr-workout-remove').last().click();
	await p.locator('.fr-workout-tabs button').nth(1).click();
	await p.getByRole('button', { name: '恢复卧推（2）' }).click();
	await p.getByRole('button', { name: '恢复卧推（1）' }).click();
	assert.deepEqual(await weights.evaluateAll(inputs => inputs.map(input => input.value)), ['71', '', '52']);
	await p.click(save);
	await p.waitForFunction(() => writes.length === 1);
	assert.deepEqual(await p.evaluate(() => view.data.records[0].cells.actions.map(a => [a.actionId, a.weight, a.sets])),
		[['bench-press', 71, 4], ['push-up', null, 3], ['bench-press', 52, 2]]);
});

test('移除全部重复行后可从选择器恢复全部草稿，单行动作仍可快速切换', async t => {
	const p = await open(t, { duplicate: true, count: 1, w: 390, h: 760, phone: true });
	await recordMenu(p);
	await choose(p, '编辑训练记录');
	const picker = p.locator('.fr-pick-action').filter({ hasText: /^卧推/ });
	const remove = p.locator('.fr-workout-remove');
	await remove.last().tap();
	await remove.first().tap();
	assert.equal(await picker.getAttribute('aria-pressed'), 'false');
	await picker.tap();
	assert.equal(await remove.count(), 2);
	const single = p.locator('.fr-pick-action').filter({ hasText: /^俯卧撑$/ });
	await single.tap();
	assert.equal(await remove.count(), 3);
	await single.tap();
	assert.equal(await remove.count(), 2);
	await p.tap(save);
	await p.waitForFunction(() => writes.length === 1);
	assert.deepEqual(await p.evaluate(() => view.data.records[0].cells.actions.map(a => a.weight)), [67.5, 50]);
});

test('窄屏下没有动作库条目的重复动作也能单独恢复，保存只写回保留的行', async t => {
	const p = await open(t, { count: 1, w: 320, h: 640, font: 20, phone: true, dark: true });
	await p.evaluate(() => {
		const action = '历史自定义长名称'.repeat(5);
		seed.records[0].cells.actions = [30, 40].map(weight => ({ action, weight }));
		external(block(seed));
	});
	await p.waitForFunction(() => view.data.records[0].cells.actions[0].weight === 30);
	await recordMenu(p);
	await choose(p, '编辑训练记录');
	const remove = p.locator('.fr-workout-remove');
	await remove.first().tap();
	await remove.first().tap();
	const undo = p.getByRole('button', { name: /^恢复历史.*（2）$/ });
	assert.ok(await undo.evaluate(el => el.offsetWidth <= el.parentElement.clientWidth && el.scrollWidth <= el.clientWidth));
	await undo.tap();
	await p.tap(save);
	await p.waitForFunction(() => writes.length === 1);
	assert.deepEqual(await p.evaluate(() => view.data.records[0].cells.actions.map(a => [a.actionId, a.weight])), [[null, 40]]);
});

async function openSettings(p) {
	await p.evaluate(() => {
		document.body.append(plug.settingsPage.containerEl);
		plug.settingsPage.display();
	});
}

test('无效路径失焦后 Tab 可到下一项，Esc 恢复已保存的路径并清除错误', async t => {
	const p = await open(t);
	await openSettings(p);
	await p.fill(path, '../错误.md');
	await p.press(path, 'Tab');
	await p.waitForSelector('.fr-settings .rm-field-error');
	assert.ok(await p.locator(title).evaluate(el => el === document.activeElement));
	assert.equal(await p.getAttribute(path, 'aria-invalid'), 'true');
	assert.equal(await p.getAttribute(path, 'aria-errormessage'), await p.getAttribute('.fr-settings .rm-field-error', 'id'));
	assert.equal(await p.locator('.fr-setting-retry:visible').count(), 0);
	await p.press(path, 'Enter');
	await p.keyboard.press('Tab');
	assert.ok(await p.locator(title).evaluate(el => el === document.activeElement));
	assert.equal(await p.locator('.fr-settings .rm-field-error').count(), 1);
	await p.fill(title, '训练笔记');
	await p.press(title, 'Tab');
	await p.waitForFunction(() => plug.settings.viewTitle === '训练笔记');
	await p.check('.fr-settings input[type=checkbox]');
	await p.waitForFunction(() => plug.settings.openOnStartup);
	await p.press(path, 'Escape');
	assert.equal(await p.inputValue(path), 'fitness-record.md');
	assert.equal(await p.locator('.fr-settings .rm-field-error').count(), 0);
	assert.equal(await p.getAttribute(path, 'aria-errormessage'), null);
	assert.deepEqual(await p.evaluate(() => [plug.settings.dataFile, view.target.file === file, writes.length]),
		['fitness-record.md', true, 0]);
});

test('路径保存异步失败不抢焦点，同值失焦不重复保存，显式重试可成功', async t => {
	const p = await open(t);
	await openSettings(p);
	await p.evaluate(() => {
		const save = plug.saveData.bind(plug);
		window.attempts = 0;
		plug.saveData = async data => {
			if (++window.attempts === 1) {
				await new Promise(resolve => { window.resume = resolve; });
				throw new Error('设置写入失败');
			}
			await save(data);
		};
	});
	await p.fill(path, '新路径');
	await p.press(path, 'Tab');
	await p.waitForFunction(() => !!window.resume);
	await p.evaluate(() => resume());
	await p.waitForSelector('.fr-setting-retry:visible');
	assert.ok(await p.locator(title).evaluate(el => el === document.activeElement));
	await p.press(path, 'Tab');
	assert.deepEqual(await p.evaluate(() => [attempts, plug.settings.dataFile]), [1, 'fitness-record.md']);
	await p.getByRole('button', { name: '重试' }).click();
	await p.waitForFunction(() => view.target?.path === '新路径.md');
	assert.equal(await p.evaluate(() => attempts), 2);
	assert.equal(await p.inputValue(path), '新路径.md');
	assert.equal(await p.locator('.fr-settings .rm-field-error').count(), 0);
});
