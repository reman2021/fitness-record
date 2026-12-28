import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { choose, open, recordMenu } from './host.mjs';

test('卸载后忽略迟到的布局回调和在途新增命令，不打开视图或建档', async t => {
	for (const command of [false, true]) {
		const p = await open(t, { closed: true, settings: { openOnStartup: true } });
		const result = await p.evaluate(async command => {
			files.clear();
			const start = command && commands.find(c => c.id === 'add-workout-row').callback();
			plug.onunload();
			if (!command) app.workspace.ready();
			await Promise.all([start, plug.opening]);
			return [[...files.keys()], !!window.view, dialogs.length, notices.length, resources()];
		}, command);
		assert.deepEqual(result, [[], false, 0, 0, [0, 0]]);
	}
});

test('宿主延迟创建页签时卸载，旧视图不再读取数据、激活或弹出编辑器', async t => {
	const p = await open(t, { closed: true });
	const result = await p.evaluate(async () => {
		files.clear();
		const ready = Promise.withResolvers(), release = Promise.withResolvers();
		let activated = 0;
		app.workspace.setActiveLeaf = () => activated++;
		const getLeaf = app.workspace.getLeaf;
		app.workspace.getLeaf = () => {
			const leaf = getLeaf();
			const show = leaf.setViewState.bind(leaf);
			leaf.setViewState = async () => { ready.resolve(); await release.promise; await show(); };
			return leaf;
		};
		const opening = commands.find(c => c.id === 'add-workout-row').callback();
		await ready.promise;
		plug.onunload();
		release.resolve();
		await opening;
		return [[...files.keys()], activated, dialogs.length, notices.length, resources()];
	});
	assert.deepEqual(result, [[], 0, 0, 0, [0, 0]]);
});

test('首次读取期间外部更新丢弃旧快照，最新旧版仅迁移一次', async t => {
	const p = await open(t, { closed: true });
	const result = await p.evaluate(async () => {
		const ready = Promise.withResolvers(), release = Promise.withResolvers();
		const read = vault.read;
		let reads = 0;
		vault.read = async target => {
			const source = await read(target);
			if (++reads === 1) { ready.resolve(); await release.promise; }
			if (reads > 4) throw new Error('自写事件导致循环加载');
			return source;
		};
		const opening = plug.openFitnessView();
		await ready.promise;
		external(block({ schemaVersion: 2, records: [{ id: 'latest', cells: { date: date(0), notes: '最新记录' } }] }));
		release.resolve();
		await opening;
		await new Promise(resolve => setTimeout(resolve, 180));
		return [view.data?.records.map(r => r.id), writes.length, file.source.includes('schemaVersion: 3'), reads <= 4, view.externalConflict];
	});
	assert.deepEqual(result, [['latest'], 1, true, true, false]);
});

test('读取时若文件持续变化则停止重读，等用户重试后再展示', async t => {
	const p = await open(t, { closed: true });
	await p.evaluate(async () => {
		const read = vault.read;
		let reads = 0;
		vault.read = async target => {
			if (++reads > 6) throw new Error('连续重读次数过多');
			const source = await read(target);
			external(block({ schemaVersion: 3, records: [{ id: 'r' + reads, cells: { notes: '最新记录' } }] }));
			return source;
		};
		await plug.openFitnessView();
		vault.read = read;
	});
	assert.match(await p.textContent('.fr-state-page'), /文件持续变化/);
	assert.deepEqual(await p.evaluate(() => [!!view.data, writes.length]), [false, 0]);
	await p.getByRole('button', { name: '重新加载' }).click();
	await p.waitForSelector('.fr-note-content:text("最新记录")');
});

test('首次读取期间原文件移走，不展示过期内容或重新创建', async t => {
	const p = await open(t, { closed: true });
	await p.evaluate(async () => {
		vault.read = async target => {
			const original = target.path;
			files.delete(original);
			target.path = '已移动.md';
			files.set(target.path, target);
			vault.emit('rename', target, original);
			return target.source;
		};
		await plug.openFitnessView();
	});
	assert.deepEqual(await p.evaluate(() => [!!view.data, [...files.keys()], writes.length]), [false, ['已移动.md'], 0]);
	assert.match(await p.textContent('.fr-state-page'), /原文件已移走/);
});

test('重载后等待上个实例的设置写入完成，失败后仍能保存且不接收旧实例操作', async t => {
	const p = await open(t, { closed: true, settings: { viewTitle: '原始' } });
	for (const fail of [false, true]) {
		const result = await p.evaluate(async fail => {
			const old = new module.exports.default(app);
			let disk = { viewTitle: '原始' };
			old.loadData = async () => disk;
			await old.onload();
			const gate = Promise.withResolvers();
			old.saveData = async data => {
				await gate.promise;
				if (fail) throw Error('离线');
				disk = data;
			};
			const saved = old.saveSettings({ viewTitle: '旧' }).then(() => true, () => false);
			await Promise.resolve();
			old.onunload();
			const fresh = new module.exports.default(app);
			let reads = 0;
			fresh.loadData = async () => { reads++; return disk; };
			fresh.saveData = async data => { disk = data; };
			const loading = fresh.onload();
			await new Promise(resolve => setTimeout(resolve, 0));
			const earlyReads = reads;
			gate.resolve();
			await loading;
			const loaded = fresh.settings.viewTitle;
			await fresh.saveSettings({ viewTitle: '新' });
			const late = await old.saveSettings({ viewTitle: '过期' }).then(() => true, () => false);
			fresh.onunload();
			return [earlyReads, await saved, loaded, late, disk.viewTitle];
		}, fail);
		assert.deepEqual(result, [0, !fail, fail ? '原始' : '旧', false, '新']);
	}
});

test('越界日期和无效折叠选项均在旧版自动迁移前停止写入', async t => {
	for (const [line, message] of [
		['records: [{id: badDate, cells: {date: 2026-02-30, notes: 旧记录}}]', /badDate.*cells\.date/],
		['ui: {rightCollapsed: "false"}', /ui\.rightCollapsed/],
	]) {
		const initial = '```fitness-record\nschemaVersion: 2\n' + line + '\n```';
		const p = await open(t, { initial });
		assert.deepEqual(await p.evaluate(() => [writes.length, file.source]), [0, initial]);
		assert.match(await p.textContent('.fr-state-page'), message);
	}
});

test('旧版缺失日期保留原状，只改备注不改历史分类，主动选日期或移除首项才更新', async t => {
	const p = await open(t);
	const records = [
		{ id: 'history', cells: { section: '旧标签', notes: '以前', weight: 66 } },
		{ id: 'mixed', cells: { date: '2024-02-29', section: '原分类', actions: [
			{ actionId: 'bench-press', action: '卧推' }, { actionId: 'row', action: '划船' },
		] } },
	];
	await p.evaluate(async records => {
		file.source = block({ schemaVersion: 2, records });
		await view.refresh(false);
	}, records);
	const edit = async index => p.evaluate(index => view.openWorkoutModal(view.data.records[index]), index);
	const save = async () => {
		await p.click('.fr-workout-modal .mod-cta');
		await p.waitForFunction(() => !dialogs.length);
		await p.evaluate(() => view.refresh(false));
	};
	await edit(0);
	assert.equal(await p.inputValue('.fr-date-picker'), '');
	await p.fill('textarea', '改备注');
	await save();
	assert.deepEqual(await p.evaluate(() => view.data.records[0].cells), { ...records[0].cells, notes: '改备注' });
	await edit(0);
	await p.fill('.fr-date-picker', '2025-02-28');
	await save();
	assert.equal(await p.evaluate(() => view.data.records[0].cells.date), '2025-02-28');
	await edit(1);
	await p.fill('textarea', '不调分类');
	await save();
	assert.equal(await p.evaluate(() => view.data.records[1].cells.section), '原分类');
	await edit(1);
	await p.locator('.fr-workout-remove').first().click();
	await save();
	assert.equal(await p.evaluate(() => view.data.records[1].cells.section), '背');
});

test('宿主读到损坏配置返回空值时禁止默认建档，修复后重新读取原路径', async t => {
	const p = await open(t, { closed: true });
	await p.evaluate(async () => {
		files.clear();
		plug.onunload();
		window.plug = new module.exports.default(app);
		plug.manifest.dir = '.专用配置/plugins/自定义目录';
		window.checked = [];
		vault.adapter.exists = async path => {
			checked.push(path);
			return path === '.专用配置/plugins/自定义目录/data.json';
		};
		plug.loadData = async () => undefined;
		await plug.onload();
		await plug.openFitnessView();
	});
	assert.deepEqual(await p.evaluate(() => [[...files.keys()], writes.length, checked]), [[], 0, ['.专用配置/plugins/自定义目录/data.json']]);
	assert.equal(await p.evaluate(() => plug.saveSettings({ viewTitle: '禁止覆盖' }).then(() => true, () => false)), false);
	await p.evaluate(() => {
		files.set('已有.md', new file.constructor('已有.md', block(seed)));
		plug.loadData = async () => ({ dataFile: '已有.md', viewTitle: '原始标题' });
	});
	await p.getByRole('button', { name: '重新读取设置' }).click();
	await p.waitForFunction(() => view.target?.path === '已有.md');
	assert.deepEqual(await p.evaluate(() => [[...files.keys()], !!plug.saved, writes.length, checked.length, view.getDisplayText()]),
		[['已有.md'], false, 0, 1, '原始标题']);
});

test('配置为空且无 manifest.dir 时使用库配置目录，仅确认文件不存在才允许首次建档', async t => {
	const p = await open(t, { closed: true });
	const states = await p.evaluate(async () => {
		files.clear();
		vault.configDir = '.自定义配置';
		plug.onunload();
		window.plug = new module.exports.default(app);
		plug.loadData = async () => null;
		const paths = [];
		vault.adapter.exists = async path => {
			paths.push(path);
			if (paths.length === 1) return true;
			if (paths.length === 2) throw new Error('目录不可读');
			if (paths.length === 3) return undefined;
			return false;
		};
		await plug.onload();
		await plug.openFitnessView();
		const state = () => [!!plug.settingsError, [...files.keys()]];
		const results = [state()];
		for (let i = 0; i < 3; i++) {
			await plug.retrySettings();
			results.push(state());
		}
		return [results, paths, !!plug.saved];
	});
	assert.deepEqual(states, [
		[[true, []], [true, []], [true, []], [false, ['fitness-record.md']]],
		Array(4).fill('.自定义配置/plugins/fitness-record/data.json'), false,
	]);
});

test('读取设置失败仍可打开修复入口，两处同时重试只读取一次，成功后使用原配置', async t => {
	const p = await open(t, { closed: true, failSettingsRead: true });
	await p.evaluate(async () => {
		files.clear();
		await plug.openFitnessView();
		document.body.append(plug.settingsPage.containerEl);
		plug.settingsPage.display();
	});
	assert.match(await p.textContent('.fr-state-page'), /设置/);
	assert.equal(await p.locator('.fr-settings input').count(), 0);
	assert.equal(await p.evaluate(() => plug.saveSettings({ dataFile: '新建.md' }).then(() => true, () => false)), false);
	const settings = p.locator('.fr-settings').getByRole('button', { name: '重新读取设置' });
	const viewRetry = p.locator('.fr-state-page').getByRole('button', { name: '重新读取设置' });
	await settings.click();
	assert.deepEqual(await p.evaluate(() => [files.size, writes.length, !!plug.saved, notices.length]), [0, 0, false, 2]);
	await p.evaluate(() => {
		window.reads = 0;
		files.set('之前.md', new file.constructor('之前.md', block(seed)));
		plug.loadData = () => new Promise(resolve => {
			window.reads++;
			window.restore = () => resolve({ dataFile: '之前.md', viewTitle: '原有标题', openOnStartup: true });
		});
	});
	await viewRetry.click();
	await settings.click();
	assert.equal(await p.evaluate(() => reads), 1);
	await p.evaluate(() => restore());
	await p.waitForFunction(() => view.target?.path === '之前.md');
	assert.equal(await p.inputValue('[aria-label="数据文件"]'), '之前.md');
	assert.equal(await p.textContent('.fr-main-title'), '原有标题');
	assert.deepEqual(await p.evaluate(() => [[...files.keys()], writes.length, !!plug.saved, plug.settings.openOnStartup]), [['之前.md'], 0, false, true]);
});

async function keepEditorDraft(t) {
	const page = await open(t, { count: 1 });
	await recordMenu(page);
	await choose(page, '编辑训练记录');
	await page.fill('textarea', '正在编辑的草稿');
	await page.evaluate(() => {
		window.outside = block({ schemaVersion: 3, records: [{ id: 'external', cells: { date: date(0), notes: '外部新增' } }] });
		external(outside);
	});
	const editor = page.locator('.fr-workout-modal');
	await editor.getByRole('button', { name: '保留当前内容' }).click();
	await page.waitForSelector('.fr-state-banner', { state: 'detached' });
	return page;
}

async function changeRangeBehindEditor(p) {
	await p.locator('.fr-sidebar-header select').evaluate(field => {
		field.value = '30';
		field.dispatchEvent(new Event('change'));
	});
	await p.evaluate(() => view.flushPendingSave());
}

test('编辑器保留内容后侧栏设置不能替代草稿提交，明确提交时两者一同保存', async t => {
	const p = await keepEditorDraft(t);
	await changeRangeBehindEditor(p);
	assert.deepEqual(await p.evaluate(() => [writes.length, file.source === outside]), [0, true]);
	await p.click('.fr-workout-modal .mod-cta');
	await p.waitForFunction(() => !dialogs.length);
	assert.deepEqual(await p.evaluate(() => [writes.length, file.source.includes('正在编辑的草稿'), file.source.includes('heatmapDays: 30')]), [1, true, true]);
});

test('编辑器确认覆盖后保存失败，宿主强关也必须恢复冲突，待写统计不能覆盖外部数据', async t => {
	const p = await keepEditorDraft(t);
	await p.evaluate(() => { window.fail = window.delaySave = true; });
	await p.click('.fr-workout-modal .mod-cta');
	await p.waitForFunction(() => !!window.finishSave);
	await p.evaluate(async () => {
		dialogs[0].close();
		const field = document.querySelector('.fr-sidebar-header select');
		field.value = '30';
		field.dispatchEvent(new Event('change'));
		window.delaySave = false;
		finishSave();
		await view.saveChain;
		window.fail = false;
		await view.flushPendingSave();
	});
	assert.deepEqual(await p.evaluate(() => [writes.length, file.source === outside, notices.length]), [0, true, 1]);
	await p.getByRole('button', { name: '加载外部版本' }).click();
	await p.waitForFunction(() => view.data?.records[0].id === 'external');
	assert.equal(await p.evaluate(() => writes.length), 0);
});

test('编辑器覆盖失败后保留输入，取消重现冲突，重试只使用当前编辑器确认的版本', async t => {
	const p = await keepEditorDraft(t);
	await p.evaluate(() => { window.fail = true; });
	await p.click('.fr-workout-modal .mod-cta');
	await p.waitForSelector('.fr-submit-error');
	await p.evaluate(() => { window.fail = false; });
	await changeRangeBehindEditor(p);
	assert.equal(await p.inputValue('textarea'), '正在编辑的草稿');
	assert.deepEqual(await p.evaluate(() => [writes.length, file.source === outside]), [0, true]);
	await p.keyboard.press('Escape');
	await p.waitForSelector('main .fr-state-banner');
	assert.deepEqual(await p.evaluate(() => [writes.length, file.source === outside]), [0, true]);
});

test('无编辑器时保留内容等待真实写入，失败可重试，二次外部修改仍受保护', async t => {
	const p = await open(t, { count: 1 });
	await p.evaluate(() => {
		const field = document.querySelector('.fr-sidebar-header select');
		field.value = '30';
		field.dispatchEvent(new Event('change'));
		external(block({ schemaVersion: 3, records: [] }));
		window.delaySave = window.fail = true;
	});
	const keep = p.getByRole('button', { name: '保留当前内容' });
	const reload = p.getByRole('button', { name: '加载外部版本' });
	await keep.evaluate(button => {
		window.done = false;
		window.result = button.onclick().then(() => { window.done = true; });
		button.click();
	});
	await p.waitForFunction(() => !!window.finishSave);
	assert.ok(await keep.isDisabled() && await reload.isDisabled());
	assert.deepEqual(await p.evaluate(() => [done, view.queuedSaveCount, writes.length]), [false, 1, 0]);
	await p.evaluate(async () => {
		finishSave();
		await result;
		window.finishSave = null;
		window.fail = false;
	});
	assert.match(await p.textContent('.fr-state-banner'), /保存失败/);
	assert.ok(await keep.isEnabled());
	await keep.click();
	await p.waitForFunction(() => !!window.finishSave);
	await p.evaluate(() => {
		external('二次更新\n' + block({ schemaVersion: 3, records: [] }));
		window.delaySave = false;
		finishSave();
	});
	await p.waitForFunction(() => !view.queuedSaveCount);
	assert.match(await p.textContent('.fr-state-message'), /已在外部修改/);
	assert.deepEqual(await p.evaluate(() => [writes.length, view.data.ui.heatmapDays]), [0, 30]);
	await keep.evaluate(async button => {
		const read = vault.read;
		vault.read = async target => {
			vault.read = read;
			external('读取期间又有更新\n' + block({ schemaVersion: 3, records: [] }));
			return read(target);
		};
		await button.onclick();
	});
	assert.match(await p.textContent('.fr-state-message'), /已在外部修改/);
	assert.equal(await p.evaluate(() => writes.length), 0);
	await keep.click();
	await p.waitForSelector('.fr-state-banner', { state: 'detached' });
	assert.deepEqual(await p.evaluate(() => [writes.length, file.source.startsWith('读取期间又有更新'), file.source.includes('heatmapDays: 30')]), [1, true, true]);
});

test('空目录和缺目录均正常，目录读取失败保留内置图标及一次重试，离开页面后忽略迟到的图标', async t => {
	const p = await open(t, { phone: true, w: 390, h: 720, dark: true });
	await p.click('.fr-library-button');
	const edit = async () => {
		await p.locator('.fr-library-edit').first().click();
		await p.click('.fr-change-icon');
	};
	const back = async () => {
		await p.keyboard.press('Escape');
		await p.click('.fr-back');
	};
	const status = p.locator('.fr-icon-popover [role="status"]');
	const retry = status.getByRole('button', { name: '重试' });
	await edit();
	assert.equal(await status.count(), 0);
	await back();
	await p.evaluate(() => {
		vault.adapter.exists = async () => true;
		vault.adapter.list = async () => ({ files: [] });
		vault.adapter.getResourcePath = path => path;
	});
	await edit();
	assert.equal(await status.count(), 0);
	await back();
	await p.evaluate(() => { vault.adapter.list = async () => { throw new Error('模拟不可读'); }; });
	await edit();
	assert.match(await status.textContent(), /读取失败/);
	assert.ok(await p.locator('.fr-icon-option').first().isEnabled());
	await p.evaluate(() => {
		window.calls = 0;
		vault.adapter.list = dir => new Promise(resolve => {
			window.calls++;
			window.releaseIcons = () => resolve({ files: [dir + '/自定义.svg'] });
		});
	});
	await retry.press('Enter');
	assert.ok(await retry.isDisabled());
	await retry.evaluate(button => button.click());
	await p.evaluate(() => releaseIcons());
	await p.locator('.fr-icon-option[aria-label="自定义"]').waitFor();
	assert.equal(await status.count(), 0);
	assert.equal(await p.evaluate(() => calls), 1);
	await back();
	await p.evaluate(() => {
		const list = vault.adapter.list;
		vault.adapter.list = async () => {
			vault.adapter.list = list;
			throw new Error('读取失败');
		};
	});
	await edit();
	await retry.click();
	await p.evaluate(() => { window.oldPanel = document.querySelector('.fr-icon-popover'); });
	await back();
	await p.evaluate(() => releaseIcons());
	assert.ok(await p.evaluate(() => !oldPanel.querySelector('[aria-label="自定义"]')));
});

for (const existing of [false, true]) {
	test((existing ? '展示旧页' : '新建视图') + '失败时四个入口统一提示，同轮只报一次，重试后才新增', async t => {
		const p = await open(t, { closed: !existing, settings: { openOnStartup: true } });
		await p.evaluate(() => {
			const ws = app.workspace;
			const { getLeaf, revealLeaf } = ws;
			window.attempts = 0;
			const reject = async () => { window.attempts++; throw new Error('模拟宿主拒绝'); };
			ws.getLeaf = () => ({ setViewState: reject });
			ws.revealLeaf = reject;
			window.restore = () => Object.assign(ws, { getLeaf, revealLeaf });
			window.triggers = [plug.ribbon, ...commands.map(c => c.callback), () => ws.ready()];
		});
		await p.evaluate(async () => {
			for (const fire of triggers) {
				fire();
				await plug.opening;
			}
			await Promise.all(triggers.map(fire => fire()));
			await plug.opening;
		});
		assert.deepEqual(await p.evaluate(() => [attempts, notices.length, dialogs.length, !!plug.opening]), [5, 5, 0, false]);
		assert.ok(await p.evaluate(() => notices.every(msg => msg.includes('无法打开健身记录'))));
		await p.evaluate(() => {
			restore();
			return commands.find(c => c.id === 'add-workout-row').callback();
		});
		await p.waitForSelector('.fr-workout-modal');
		assert.equal(await p.evaluate(() => notices.length), 5);
	});
}

test('窄视图迁移到独立窗口后只测量新窗口，底部按钮可达，关闭后解绑监听', async t => {
	const p = await open(t, { panel: 360, h: 890, closed: true });
	await p.evaluate(async () => {
		HTMLElement.prototype.onWindowMigrated = listener => {
			window.migrated = listener;
			return () => { window.migrated = undefined; };
		};
		await plug.openFitnessView();
		const frame = document.createElement('iframe');
		frame.width = '380';
		frame.height = '610';
		document.body.append(frame);
		const doc = frame.contentDocument;
		for (const style of document.querySelectorAll('style')) doc.head.append(style.cloneNode(true));
		doc.body.style.cssText = document.body.style.cssText;
		doc.body.style.paddingTop = '20px';
		doc.body.append(view.containerEl);
		window.panel = doc.querySelector('.view-content');
		window.measure = () => parseFloat(panel.style.getPropertyValue('--fr-available-height'));
		window.popup = frame.contentWindow;
		migrated(popup);
	});
	const initial = await p.evaluate(() => measure());
	assert.equal(initial, await p.evaluate(() => popup.innerHeight - panel.getBoundingClientRect().top));
	await p.evaluate(() => { document.querySelector('iframe').height = '490'; });
	await p.waitForFunction(height => measure() === height - 120, initial);
	assert.ok(await p.evaluate(() => {
		const button = panel.querySelector('.fr-stats-toggle');
		const rect = button.getBoundingClientRect();
		return rect.bottom <= popup.innerHeight + 1 && button.contains(popup.document.elementFromPoint(rect.x + 10, rect.y + 10));
	}));
	assert.deepEqual(await p.evaluate(async () => {
		let calls = 0;
		view.updateMobileHeight = () => { calls++; };
		visualViewport.dispatchEvent(new Event('resize'));
		const oldWindow = calls;
		popup.visualViewport.dispatchEvent(new Event('resize'));
		const current = calls;
		await view.dispose();
		popup.visualViewport.dispatchEvent(new Event('resize'));
		return [oldWindow, current, calls, !!window.migrated, resources()];
	}), [0, 1, 1, false, [0, 0]]);
});

test('损坏的旧数据不触发自动迁移，修复后只编辑备注保留完整记录', async t => {
	const initial = '`零散正文`\n```fitness-record\nschemaVersion: 2\nrecords: [{id: daily, cells: {weight: "70"}}]\n```';
	const p = await open(t, { initial });
	assert.match(await p.textContent('.fr-state-page'), /daily.*cells\.weight/);
	assert.deepEqual(await p.evaluate(() => [file.source, writes.length]), [initial, 0]);
	const before = await p.evaluate(async () => {
		const cells = {
			date: date(0), section: '胸', notes: '旧备注', weight: 70, sleepHours: 0, rating: 4, weather: '多云', extra: '保留',
			actions: [{ action: '卧推', sets: 0, reps: 0, duration: 0, weight: 0, rpe: 5 }],
		};
		file.source = block({ schemaVersion: 2, records: [{ id: 'daily', cells }] });
		await view.refresh(false);
		return view.data.records[0].cells;
	});
	assert.equal(await p.evaluate(() => writes.length), 1);
	assert.equal(before.actions[0].actionId, 'bench-press');
	await recordMenu(p);
	await choose(p, '编辑训练记录');
	await p.fill('textarea', '新备注');
	await p.click('.fr-workout-modal .mod-cta');
	await p.waitForFunction(() => writes.length === 2 && !dialogs.length);
	await p.evaluate(() => view.refresh(false));
	assert.deepEqual(await p.evaluate(() => view.data.records[0].cells), { ...before, notes: '新备注' });
});

test('首次加载采用默认值，合法标题、相对路径和启动开关逐项保留', async t => {
	const p = await open(t, { closed: true, settings: null });
	assert.deepEqual(await p.evaluate(() => plug.settings), { dataFile: 'fitness-record.md', viewTitle: '健身记录', openOnStartup: false });
	const custom = await open(t, { closed: true, settings: { dataFile: '运动\\日志', viewTitle: ' 训练 ', openOnStartup: true } });
	assert.deepEqual(await custom.evaluate(() => plug.settings), { dataFile: '运动/日志.md', viewTitle: '训练', openOnStartup: true });
});

for (const dataFile of [23, '../日志.md']) {
	test('已保存的无效路径 ' + dataFile + ' 在设置中修复前不发生默认建档或写入', async t => {
		const p = await open(t, { closed: true, settings: { dataFile, viewTitle: [], openOnStartup: 'false' } });
		await p.evaluate(async () => {
			files.clear();
			app.workspace.ready();
			await plug.opening;
		});
		assert.deepEqual(await p.evaluate(() => [plug.settings.openOnStartup, plug.settings.viewTitle, !!window.view]), [false, '健身记录', false]);
		await p.evaluate(async () => {
			await plug.openFitnessView();
			document.body.append(plug.settingsPage.containerEl);
			plug.settingsPage.display();
		});
		assert.match(await p.textContent('.fr-state-page'), /已暂停写入/);
		const field = p.locator('[aria-label="数据文件"]');
		assert.equal(await field.getAttribute('aria-invalid'), 'true');
		await field.fill('不应写入');
		await field.press('Escape');
		assert.equal(await field.getAttribute('aria-invalid'), 'true');
		await p.getByRole('checkbox').click();
		await p.evaluate(() => plug.settingsQueue);
		assert.equal(await p.getByRole('checkbox').isChecked(), false);
		await p.getByRole('button', { name: '重新加载' }).click();
		assert.deepEqual(await p.evaluate(() => [files.size, writes.length, !!plug.saved]), [0, 0, false]);
		await field.fill('运动日志');
		await field.press('Enter');
		await p.waitForFunction(() => view.target?.path === '运动日志.md');
		assert.deepEqual(await p.evaluate(() => [[...files.keys()], plug.saved.dataFile]), [['运动日志.md'], '运动日志.md']);
	});
}
