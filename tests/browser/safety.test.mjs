import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { open, recordMenu, choose } from './host.mjs';

const save = '.fr-workout-modal .mod-cta';
const add = '.fr-table-tools .mod-cta';

test('普通笔记、超出版本的外部更新和无效设置路径均不会写回', async t => {
	const p = await open(t, { initial: '# 普通笔记' });
	await p.waitForSelector('.fr-state-page');
	assert.equal(await p.locator(add).count(), 0);
	assert.deepEqual(await p.evaluate(() => [file.source, writes.length]), ['# 普通笔记', 0]);
	const a = await open(t);
	await a.evaluate(() => external(block({ schemaVersion: 99 })));
	await a.waitForSelector('.fr-state-page');
	assert.equal(await a.locator('.fr-record-item').count(), 0);
	assert.equal(await a.evaluate(() => writes.length), 0);
	await a.evaluate(() => {
		document.body.append(plug.settingsPage.containerEl);
		plug.settingsPage.display();
		files.set('错误.md', new file.constructor('错误.md', '已有正文'));
	});
	assert.equal(await a.locator('.fr-setting-retry:visible').count(), 0);
	await a.fill('[aria-label="数据文件"]', '错误');
	await a.press('[aria-label="数据文件"]', 'Enter');
	await a.waitForSelector('.setting-item-description + .rm-field-error');
	assert.match(await a.textContent('.rm-field-error'), /缺少 fitness-record 数据块/);
	assert.equal(await a.locator('.fr-setting-retry:visible').count(), 0);
	assert.equal(await a.evaluate(() => plug.settings.dataFile), 'fitness-record.md');
	await a.fill('[aria-label="数据文件"]', 'fitness-record');
	await a.press('[aria-label="数据文件"]', 'Enter');
	assert.equal(await a.locator('.fr-setting-retry:visible, .rm-field-error').count(), 0);
});

test('保存失败保留输入和原日志，重试只新增一条，浏览其他标签不改分类', async t => {
	const p = await open(t, { count: 1 });
	await p.click(add);
	await p.locator('.fr-workout-picker button').first().click();
	await p.locator('.fr-workout-tabs button').nth(1).click();
	await p.fill('textarea', '本地输入');
	await p.evaluate(() => { window.fail = true; });
	await p.click(save);
	await p.waitForSelector('.fr-submit-error');
	assert.equal(await p.inputValue('textarea'), '本地输入');
	assert.deepEqual(await p.evaluate(() => [view.data.records.length, writes.length]), [1, 0]);
	await p.evaluate(() => { window.fail = false; window.delaySave = true; });
	await p.click(save);
	await p.waitForFunction(() => !!window.finishSave);
	await p.keyboard.press('Escape');
	assert.ok(await p.isDisabled(save));
	await p.evaluate(() => { document.querySelector('.fr-workout-modal .mod-cta').click(); finishSave(); });
	await p.waitForSelector('.fr-workout-modal', { state: 'detached' });
	assert.deepEqual(await p.evaluate(() => [view.data.records.length, view.data.records[1].cells.section, writes.length]), [2, '胸', 1]);
});

test('编辑中外部更新拦截写入，保留本地后仍需明确提交且保留块外正文', async t => {
	const p = await open(t, { panel: 310, font: 20, dark: true });
	await p.click(add);
	await p.fill('textarea', '本地训练备注');
	// 不发出文件事件，确保覆盖提交时才发现冲突、公共表单释放写入锁的路径。
	await p.evaluate(() => { file.source = '外部正文\n' + block({ schemaVersion: 3, records: [] }) + '\n文末'; });
	await p.click(save);
	await p.waitForSelector('.fr-modal-body .fr-state-banner');
	assert.ok(await p.isDisabled(save));
	assert.deepEqual(await p.evaluate(() => [writes.length, file.source.endsWith('文末')]), [0, true]);
	assert.ok(await p.locator('main .fr-state-banner').evaluate(el => el.scrollWidth <= el.clientWidth));
	await p.locator('.fr-modal-body').getByRole('button', { name: '保留当前内容' }).click();
	await p.waitForSelector('.fr-modal-body .fr-state-banner', { state: 'detached' });
	assert.equal(await p.inputValue('textarea'), '本地训练备注');
	assert.equal(await p.evaluate(() => writes.length), 0);
	await p.click(save);
	await p.waitForFunction(() => writes.length === 1);
	assert.ok(await p.evaluate(() => file.source.startsWith('外部正文\n') && file.source.endsWith('文末') && file.source.includes('本地训练备注')));
});

test('排队写入期间外部修改或同时间戳静默修改不会被覆盖', async t => {
	const p = await open(t);
	await p.evaluate(() => { window.delaySave = true; });
	await p.selectOption('.fr-sidebar-header select', '30');
	await p.waitForFunction(() => !!window.finishSave);
	await p.evaluate(() => {
		file.source = block({ schemaVersion: 3, records: [] });
		window.delaySave = false;
		finishSave();
	});
	await p.waitForSelector('.fr-state-banner');
	assert.equal(await p.evaluate(() => writes.length), 0);
	await p.getByRole('button', { name: '加载外部版本' }).click();
	await p.waitForSelector('.fr-timeline-empty');
	assert.equal(await p.evaluate(() => view.data.records.length), 0);
});

test('重复动作独立保存、删除失败可重试，取消不写入', async t => {
	const p = await open(t, { duplicate: true, count: 1 });
	await recordMenu(p);
	await choose(p, '编辑训练记录');
	assert.equal(await p.locator('.fr-workout-entry').count(), 2);
	await p.click(save);
	await p.waitForSelector('.fr-workout-modal', { state: 'detached' });
	assert.deepEqual(await p.evaluate(() => view.data.records[0].cells.actions.map(a => a.weight)), [67.5, 50]);
	await recordMenu(p);
	await choose(p, '删除此运动项目');
	await p.locator('.fr-confirm-delete-modal .mod-warning').press('Escape');
	assert.equal(await p.evaluate(() => writes.length), 1);
	await recordMenu(p);
	await choose(p, '删除此运动项目');
	await p.evaluate(() => { window.fail = true; });
	await p.click('.fr-confirm-delete-modal .mod-warning');
	await p.waitForSelector('.fr-submit-error');
	assert.equal(await p.locator('.fr-record-item').count(), 2);
	await p.evaluate(() => { window.fail = false; });
	await p.click('.fr-confirm-delete-modal .mod-warning');
	await p.waitForFunction(() => !dialogs.length);
	assert.deepEqual(await p.evaluate(() => view.data.records[0].cells.actions.map(a => a.weight)), [50]);
});

test('切换路径写设置期间不能再编辑旧文件，连续输入最终使用最后一次路径', async t => {
	const p = await open(t);
	await p.evaluate(() => {
		document.body.append(plug.settingsPage.containerEl);
		plug.settingsPage.display();
		files.set('新文件.md', new file.constructor('新文件.md', block({ schemaVersion: 3, sections: [], records: [] })));
		const save = plug.saveData.bind(plug);
		let delayed = true;
		plug.saveData = async data => {
			if (delayed) await new Promise(resolve => { window.continueSettings = resolve; });
			delayed = false;
			await save(data);
		};
	});
	const path = '[aria-label="数据文件"]';
	await p.fill(path, '新文件');
	await p.press(path, 'Enter');
	await p.waitForFunction(() => !!window.continueSettings);
	await p.evaluate(() => { view.openActionLibrary(); void view.addRecord(); });
	assert.equal(await p.locator('.modal').count(), 0);
	await p.fill(path, 'fitness-record.md');
	await p.press(path, 'Enter');
	await p.evaluate(() => continueSettings());
	await p.waitForFunction(() => plug.saved?.dataFile === 'fitness-record.md' && view.target?.file === file);
	assert.deepEqual(await p.evaluate(() => [view.data.records.length, writes.length]), [8, 0]);
	await p.evaluate(() => { window.failSettings = true; });
	await p.fill(path, '新文件');
	await p.press(path, 'Enter');
	await p.waitForSelector('.rm-field-error');
	assert.equal(await p.inputValue(path), '新文件');
	assert.equal(await p.evaluate(() => view.target.file === file && !document.querySelector('.view-content').inert), true);
	await p.evaluate(() => { window.failSettings = false; });
	await p.getByRole('button', { name: '重试' }).click();
	await p.waitForFunction(() => view.target?.path === '新文件.md');
	assert.equal(await p.inputValue(path), '新文件.md');
	assert.deepEqual(await p.evaluate(() => [view.data.sections.length, writes.length]), [0, 0]);
});

test('原文件被同路径替换后不能覆盖，可以明确选择加载新文件', async t => {
	const p = await open(t);
	await p.click(add);
	await p.fill('textarea', '正在编辑');
	await p.evaluate(() => files.set(file.path, new file.constructor(file.path, block({ schemaVersion: 3, records: [] }))));
	await p.click(save);
	await p.waitForSelector('.fr-modal-body .fr-state-banner');
	await p.locator('.fr-modal-body').getByRole('button', { name: '保留当前内容' }).click();
	await p.waitForSelector('.fr-modal-body .fr-state-message:text("被替换")');
	assert.equal(await p.inputValue('textarea'), '正在编辑');
	await p.locator('.fr-modal-body').getByRole('button', { name: '加载外部版本' }).click();
	await p.waitForSelector('.fr-timeline-empty');
	assert.deepEqual(await p.evaluate(() => [view.target.file === files.get(file.path), dialogs.length, writes.length]), [true, 0, 0]);
});

test('表单失败后取消，合并的界面设置仍能单独重试', async t => {
	const p = await open(t);
	await p.evaluate(() => {
		window.fail = true;
		const range = document.querySelector('.fr-sidebar-header select');
		range.value = '30';
		range.dispatchEvent(new Event('change'));
		document.querySelector('.fr-table-tools .mod-cta').click();
		document.querySelector('.fr-workout-notes textarea').value = '本次表单不保存';
		document.querySelector('.fr-workout-modal .mod-cta').click();
	});
	await p.waitForSelector('.fr-submit-error');
	await p.click('.fr-workout-modal .fr-modal-actions button:first-child');
	assert.equal(await p.evaluate(() => view.canSwitchFile()), false);
	await p.evaluate(() => { window.fail = false; });
	await p.locator('.fr-save-status:visible button').click();
	await p.waitForFunction(() => writes.length);
	assert.deepEqual(await p.evaluate(() => [writes.length, file.source.includes('本次表单不保存'), file.source.includes('heatmapDays: 30')]), [1, false, true]);
});

test('原文件移走后允许取消编辑并切换有效路径，不重建原路径', async t => {
	const p = await open(t);
	await p.click(add);
	await p.fill('textarea', '取消草稿');
	await p.evaluate(() => {
		files.delete(file.path);
		files.set('其他.md', new file.constructor('其他.md', block({ schemaVersion: 3, records: [] })));
	});
	await p.click(save);
	await p.waitForSelector('.fr-modal-body .fr-state-banner');
	await p.press('textarea', 'Escape');
	await p.evaluate(() => plug.saveSettings({ dataFile: '其他.md' }));
	await p.waitForSelector('.fr-timeline-empty');
	assert.deepEqual(await p.evaluate(() => [view.target.path, files.has(file.path), writes.length]), ['其他.md', false, 0]);
});

for (const operation of ['新增', '删除']) {
	test(operation + '写入时原生 Esc 和遮罩不能关闭，失败保留草稿，重试后释放快捷键', async t => {
		const p = await open(t, { count: 1 });
		await p.evaluate(() => { window.delaySave = true; window.fail = true; });
		if (operation === '新增') {
			await p.click(add);
			await p.fill('textarea', '延迟完成');
		} else {
			await recordMenu(p);
			await choose(p, '删除此运动项目');
		}
		const confirm = p.locator('.fr-modal-actions button:last-child');
		await confirm.click();
		await p.waitForFunction(() => !!window.finishSave);
		await p.keyboard.press('Escape');
		await p.mouse.click(2, 2);
		assert.equal(await p.locator('.fr-modal-body[aria-busy=true]').count(), 1);
		await p.evaluate(() => finishSave());
		await p.waitForSelector('.fr-submit-error');
		if (operation === '新增') assert.equal(await p.inputValue('textarea'), '延迟完成');
		assert.deepEqual(await p.evaluate(() => [writes.length, scopeCount()]), [0, 1]);
		await p.evaluate(() => { window.delaySave = window.fail = false; });
		await confirm.click();
		await p.waitForFunction(() => !dialogs.length);
		assert.deepEqual(await p.evaluate(() => [writes.length, scopeCount()]), [1, 0]);
	});

	test('宿主强制关闭时，' + operation + '成功后的排队界面保存使用最新记录', async t => {
		const p = await open(t, { count: 1 });
		await p.evaluate(() => { window.delaySave = true; });
		if (operation === '新增') {
			await p.click(add);
			await p.fill('textarea', '保留该草稿');
			await p.click(save);
		} else {
			await recordMenu(p);
			await choose(p, '删除此运动项目');
			await p.click('.fr-confirm-delete-modal .mod-warning');
		}
		await p.waitForFunction(() => !!window.finishSave);
		await p.evaluate(async () => {
			dialogs[0].close();
			const range = document.querySelector('.fr-sidebar-header select');
			range.value = '30';
			range.dispatchEvent(new Event('change'));
			const closed = view.dispose();
			window.delaySave = false;
			finishSave();
			await closed;
		});
		assert.equal(await p.evaluate(() => writes.length), 2);
		assert.equal(await p.evaluate(() => scopeCount()), 0);
		assert.deepEqual(await p.evaluate(() => writes.map(w => w.text.includes('保留该草稿') || !w.text.includes('67.5'))), [true, true]);
		assert.ok(await p.evaluate(() => file.source.includes('heatmapDays: 30')));
	});
}

test('宿主强制关闭后写入失败，仍有独立的失败提示且没有发布草稿', async t => {
	const p = await open(t, { count: 1 });
	await p.evaluate(() => { window.delaySave = true; window.fail = true; });
	await p.click(add);
	await p.fill('textarea', '未写入内容');
	await p.click(save);
	await p.waitForFunction(() => !!window.finishSave);
	await p.evaluate(async () => {
		dialogs[0].close();
		finishSave();
		await view.saveChain;
	});
	assert.deepEqual(await p.evaluate(() => [writes.length, view.data.records.length, notices.length]), [0, 1, 1]);
	assert.match(await p.evaluate(() => notices[0]), /未能保存/);
});

async function failedCreation(t) {
	const p = await open(t, { closed: true });
	await p.evaluate(async () => {
		plug.settings.dataFile = '新建.md';
		const create = vault.create.bind(vault);
		window.attempts = 0;
		vault.create = async (...args) => {
			if (++window.attempts < 3) throw new Error('短暂创建故障');
			return create(...args);
		};
		await plug.openFitnessView();
	});
	assert.match(await p.textContent('.fr-state-page'), /短暂创建故障/);
	return p;
}

test('首次建档连续失败可重新加载直至成功，创建后不再写入', async t => {
	const p = await failedCreation(t);
	const retry = p.getByRole('button', { name: '重新加载' });
	await retry.click();
	assert.match(await p.textContent('.fr-state-page'), /短暂创建故障/);
	await retry.click();
	await p.waitForSelector('.fr-table-search');
	assert.deepEqual(await p.evaluate(() => [attempts, view.data.records.length, writes.length]), [3, 0, 0]);
	assert.match(await p.evaluate(() => files.get('新建.md').source), /fitness-record/);
});

test('首次建档失败后同路径已出现普通笔记，重试不覆盖，移走后也不再创建', async t => {
	const p = await failedCreation(t);
	const retry = p.getByRole('button', { name: '重新加载' });
	await p.evaluate(() => files.set('新建.md', new file.constructor('新建.md', '# 普通笔记')));
	await retry.click();
	assert.match(await p.textContent('.fr-state-page'), /专用 Markdown 文件/);
	assert.equal(await p.evaluate(() => files.get('新建.md').source), '# 普通笔记');
	await p.evaluate(() => files.delete('新建.md'));
	await retry.click();
	assert.match(await p.textContent('.fr-state-page'), /原文件已移走/);
	assert.deepEqual(await p.evaluate(() => [attempts, files.has('新建.md'), writes.length]), [1, false, 0]);
});

test('外部改名或删除后停止编辑，重新加载不创建同名空文件，恢复后可读取', async t => {
	for (const event of ['rename', 'delete']) {
		const p = await open(t);
		await p.evaluate(event => {
			const original = file.path;
			files.delete(original);
			if (event === 'rename') {
				file.path = '已移动.md';
				files.set(file.path, file);
			}
			vault.emit(event, file, original);
		}, event);
		await p.waitForSelector('.fr-state-page');
		await p.getByRole('button', { name: '重新加载' }).click();
		await p.waitForSelector('.fr-state-page');
		assert.deepEqual(await p.evaluate(() => [writes.length, files.has('fitness-record.md')]), [0, false]);
		await p.evaluate(() => {
			files.delete(file.path);
			file.path = 'fitness-record.md';
			files.set(file.path, file);
		});
		await p.getByRole('button', { name: '重新加载' }).click();
		await p.waitForSelector('.fr-record-item');
		assert.equal(await p.evaluate(() => view.data.records.length), 8);
	}
});

test('复用已关闭的视图时重新读取文件，只注册一组监听并在关闭时释放', async t => {
	const p = await open(t);
	const result = await p.evaluate(async () => {
		const before = resources();
		await view.dispose();
		const cleaned = resources();
		// 保留图表所需数据，才能按同一组组件比对观察器数量。
		seed.records[0].cells.notes = '视图关闭后更新';
		file.source = block(seed);
		await view.onOpen();
		return [before, cleaned, resources(), view.data.records[0].cells.notes, writes.length];
	});
	assert.deepEqual(result[1], [0, 0]);
	assert.deepEqual(result[2], result[0]);
	assert.deepEqual(result.slice(3), ['视图关闭后更新', 0]);
	await p.waitForSelector('.fr-note-content:text("视图关闭后更新")');
	assert.deepEqual(await p.evaluate(async () => { await view.dispose(); return resources(); }), [0, 0]);
});

test('合法旧版只迁移目标块一次，解析失败的旧版不触发迁移写入', async t => {
	const fence = body => '\x60\x60\x60fitness-record\n' + body + '\n\x60\x60\x60';
	const p = await open(t, { initial: '# 训练\n' + fence('schemaVersion: 1\nrecords: [{id: old, cells: {section: 胸, actions: [卧推]}}]') + '\n正文' });
	await p.waitForSelector('.fr-record-item');
	await p.evaluate(() => view.refresh());
	assert.deepEqual(await p.evaluate(() => [writes.length, file.source.startsWith('# 训练\n'), file.source.endsWith('正文'), view.data.records[0].cells.actions[0].actionId]), [1, true, true, 'bench-press']);
	const bad = fence('schemaVersion: 1\nsections: [{id: test, name: 胸}]');
	const q = await open(t, { initial: bad });
	await q.waitForSelector('.fr-state-page');
	assert.deepEqual(await q.evaluate(() => [writes.length, file.source]), [0, bad]);
});
