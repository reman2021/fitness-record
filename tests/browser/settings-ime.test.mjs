import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { open } from './host.mjs';

const title = '[aria-label="视图标题"]';
const path = '[aria-label="数据文件"]';
const error = '.fr-settings .rm-field-error';
const retry = '.fr-setting-retry:visible';
const toggle = '.fr-settings input[type=checkbox]';

async function openSettings(t, options) {
	const p = await open(t, options);
	await p.evaluate(() => {
		document.body.append(plug.settingsPage.containerEl);
		plug.settingsPage.display();
		window.savedTitles = [];
		const save = plug.saveData.bind(plug);
		plug.saveData = async data => {
			savedTitles.push(data.viewTitle);
			await save(data);
		};
		window.titleField = document.querySelector('[aria-label="视图标题"]');
	});
	return p;
}

async function reopenDuringSave(t) {
	const p = await openSettings(t);
	await p.evaluate(() => {
		const save = plug.saveData;
		plug.saveData = async data => {
			plug.saveData = save;
			await new Promise(resolve => { window.resume = resolve; });
			await save(data);
		};
	});
	await p.fill(title, '第一版');
	await p.press(title, 'Enter');
	await p.waitForFunction(() => !!window.resume);
	await p.fill(path, '训练日记');
	await p.press(path, 'Enter');
	await p.click(toggle);
	await p.evaluate(() => {
		plug.settingsPage.hide();
		plug.settingsPage.display();
	});
	return p;
}

test('在途保存后重开的设置页同步三项，未改动标题再次关闭不会写回旧值', async t => {
	const p = await reopenDuringSave(t);
	await p.evaluate(() => { resume(); return plug.settingsQueue; });
	const shown = [await p.inputValue(title), await p.inputValue(path), await p.isChecked(toggle)];
	await p.evaluate(() => { plug.settingsPage.hide(); return plug.settingsQueue; });
	assert.deepEqual(await p.evaluate(() => [plug.saved.viewTitle, savedTitles]), ['第一版', ['第一版', '第一版', '第一版']]);
	assert.deepEqual(shown, ['第一版', '训练日记.md', true]);
});

test('在途保存完成不覆盖新页标题候选和路径草稿，Escape 恢复最新保存路径', async t => {
	const p = await reopenDuringSave(t);
	await p.locator(title).evaluate(el => {
		el.dispatchEvent(new CompositionEvent('compositionstart'));
		el.value = '第二ban';
		el.dispatchEvent(new InputEvent('input', { isComposing: true }));
	});
	await p.fill(path, '暂不保存');
	await p.evaluate(() => { resume(); return plug.settingsQueue; });
	assert.equal(await p.inputValue(title), '第二ban');
	assert.equal(await p.inputValue(path), '暂不保存');
	await hostEscape(p);
	assert.equal(await p.inputValue(path), '训练日记.md');
	await p.locator(title).evaluate(el => {
		el.value = '第二版';
		el.dispatchEvent(new CompositionEvent('compositionend'));
	});
	await p.evaluate(() => { plug.settingsPage.hide(); return plug.settingsQueue; });
	assert.deepEqual(await p.evaluate(() => [plug.saved.viewTitle, [...files.keys()]]),
		['第二版', ['fitness-record.md', '训练日记.md']]);
});

test('设置页隐藏后路径、标题或启动开关的在途保存失败，仍单独提示且不改动文件', async t => {
	for (const field of [path, title, toggle]) {
		const p = await openSettings(t);
		await p.evaluate(() => {
			plug.saveData = async () => {
				await new Promise(resolve => { window.release = resolve; });
				throw new Error('设置写入失败');
			};
		});
		if (field === toggle) await p.click(field);
		else {
			await p.fill(field, '尚未写入');
			await p.press(field, 'Enter');
		}
		await p.waitForFunction(() => !!window.release);
		await p.evaluate(async () => {
			plug.settingsPage.hide();
			plug.settingsPage.containerEl.remove();
			release();
			await plug.settingsQueue;
		});
		assert.deepEqual(await p.evaluate(() => [notices.length, plug.settings.viewTitle, [...files.keys()]]), [1, '健身记录', ['fitness-record.md']]);
		assert.match(await p.evaluate(() => notices[0]), /保存|写入/);
	}
});

test('启动开关快速切换时旧请求延迟失败，最终显示与最后成功的设置一致', async t => {
	const p = await openSettings(t);
	const states = await p.evaluate(async () => {
		const started = Promise.withResolvers(), release = Promise.withResolvers();
		const save = plug.saveData;
		plug.saveData = async () => {
			plug.saveData = save;
			started.resolve();
			await release.promise;
			throw new Error('旧请求失败');
		};
		const checkbox = document.querySelector('.fr-settings input[type=checkbox]');
		checkbox.click();
		await started.promise;
		checkbox.click();
		checkbox.click();
		release.resolve();
		await plug.settingsQueue;
		return [checkbox.checked, plug.settings.openOnStartup, plug.saved.openOnStartup];
	});
	assert.deepEqual(states, [true, true, true]);
});

async function hostEscape(p) {
	const events = await p.locator(path).evaluate(async el => {
		const events = [];
		for (const name of ['change', 'blur', 'focusout', 'keydown']) {
			el.addEventListener(name, event => events.push([event.type, event.defaultPrevented]), { once: true });
		}
		el.blur();
		const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
		escape.preventDefault();
		el.dispatchEvent(escape);
		await new Promise(resolve => setTimeout(resolve, 0));
		return events;
	});
	assert.deepEqual(events, [['change', false], ['blur', false], ['focusout', false], ['keydown', true]]);
}

test('宿主先让路径失焦再分发已处理的 Escape，撤销后不改设置也不建档', async t => {
	const p = await openSettings(t);
	await p.fill(path, 'Unwanted.md');
	await hostEscape(p);
	await p.evaluate(() => plug.settingsQueue);
	assert.equal(await p.inputValue(path), 'fitness-record.md');
	assert.deepEqual(await p.evaluate(() => [plug.settings.dataFile, [...files.keys()], savedTitles, view.target.file === file]),
		['fitness-record.md', ['fitness-record.md'], [], true]);
});

test('前一次回车保存未完成时，失焦后 Escape 只撤销第二次输入', async t => {
	const p = await openSettings(t);
	await p.evaluate(() => {
		const save = plug.saveData;
		plug.saveData = async data => {
			plug.saveData = save;
			await new Promise(resolve => { window.continueSave = resolve; });
			await save(data);
		};
	});
	await p.fill(path, '已确认');
	await p.press(path, 'Enter');
	await p.waitForFunction(() => !!window.continueSave);
	await p.fill(path, 'Unwanted.md');
	await hostEscape(p);
	await p.evaluate(() => { continueSave(); return plug.settingsQueue; });
	assert.equal(await p.inputValue(path), '已确认.md');
	assert.deepEqual(await p.evaluate(() => [plug.settings.dataFile, [...files.keys()], savedTitles.length]),
		['已确认.md', ['fitness-record.md', '已确认.md'], 1]);
});

test('路径普通失焦仍保存一次，紧接回车不重复，隐藏设置页清理尚未执行的失焦任务', async t => {
	const p = await openSettings(t);
	await p.fill(path, '正常失焦');
	await p.press(path, 'Tab');
	await p.waitForFunction(() => view.target?.path === '正常失焦.md');
	await p.fill(path, '回车确认');
	await p.locator(path).evaluate(el => {
		el.blur();
		el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
	});
	await p.waitForFunction(() => view.target?.path === '回车确认.md');
	await p.fill(path, 'Unwanted.md');
	await p.locator(path).evaluate(async el => {
		el.blur();
		plug.settingsPage.hide();
		await new Promise(resolve => setTimeout(resolve, 0));
		await plug.settingsQueue;
	});
	assert.deepEqual(await p.evaluate(() => [plug.settings.dataFile, [...files.keys()], savedTitles.length]),
		['回车确认.md', ['fitness-record.md', '正常失焦.md', '回车确认.md'], 2]);
});

async function startTitleInput(t, options) {
	const p = await openSettings(t, options);
	await p.evaluate(() => {
		titleField.focus();
		titleField.value = '训练';
		titleField.dispatchEvent(new InputEvent('input'));
		titleField.dispatchEvent(new CompositionEvent('compositionstart'));
		titleField.value = '训练ri';
		titleField.dispatchEvent(new InputEvent('input', { isComposing: true }));
	});
	return p;
}

test('视图标题组合输入暂停已有防抖，确认后再延迟保存并刷新标题', async t => {
	const p = await startTitleInput(t);
	await p.waitForTimeout(260);
	assert.deepEqual(await p.evaluate(() => [savedTitles, view.getDisplayText()]), [[], '健身记录']);
	await p.evaluate(() => {
		titleField.value = '训练日志';
		titleField.dispatchEvent(new CompositionEvent('compositionend', { data: '日志' }));
	});
	await p.waitForTimeout(60);
	assert.deepEqual(await p.evaluate(() => savedTitles), []);
	await p.waitForFunction(() => plug.settings.viewTitle === '训练日志');
	assert.deepEqual(await p.evaluate(() => savedTitles), ['训练日志']);
	assert.equal(await p.textContent('.fr-main-title'), '训练日志');
});

test('视图标题候选未确认时失焦不提交，确认后失焦仍即时提交', async t => {
	const p = await startTitleInput(t, { phone: true, w: 390, dark: true });
	await p.evaluate(() => titleField.blur());
	await p.waitForTimeout(260);
	assert.deepEqual(await p.evaluate(() => savedTitles), []);
	await p.evaluate(() => {
		titleField.focus();
		titleField.value = '训练日';
		titleField.dispatchEvent(new CompositionEvent('compositionend', { data: '日' }));
		titleField.dispatchEvent(new InputEvent('input'));
		titleField.blur();
	});
	assert.deepEqual(await p.evaluate(() => savedTitles), ['训练日']);
});

test('隐藏设置页不提交标题候选，旧输入框的延迟事件不再生效', async t => {
	const p = await startTitleInput(t);
	await p.evaluate(() => {
		plug.settingsPage.hide();
		titleField.value = '训练日';
		titleField.dispatchEvent(new CompositionEvent('compositionend', { data: '日' }));
		titleField.dispatchEvent(new InputEvent('input'));
		titleField.blur();
	});
	await p.waitForTimeout(260);
	assert.deepEqual(await p.evaluate(() => [savedTitles, plug.settings.viewTitle]), [[], '健身记录']);
});

test('数据路径组词中失焦不建档，确认后失焦只保存最终路径且不抢焦点', async t => {
	const p = await openSettings(t, { phone: true, w: 390, dark: true });
	const field = p.locator(path);
	await field.evaluate(el => {
		el.focus();
		el.dispatchEvent(new CompositionEvent('compositionstart'));
		el.value = 'linshi';
		el.dispatchEvent(new InputEvent('input', { isComposing: false }));
		titleField.focus();
	});
	await p.evaluate(() => plug.settingsQueue);
	assert.deepEqual(await p.evaluate(() => [plug.settings.dataFile, [...files.keys()], savedTitles]),
		['fitness-record.md', ['fitness-record.md'], []]);
	assert.ok(await p.evaluate(() => document.activeElement === titleField));
	await field.evaluate(el => {
		el.focus();
		el.value = '临时';
		el.dispatchEvent(new CompositionEvent('compositionend', { data: '临时' }));
		el.dispatchEvent(new InputEvent('input'));
		titleField.focus();
	});
	await p.waitForFunction(() => view.target?.path === '临时.md');
	assert.deepEqual(await p.evaluate(() => [plug.settings.dataFile, [...files.keys()], savedTitles.length]),
		['临时.md', ['fitness-record.md', '临时.md'], 1]);
	assert.ok(await p.evaluate(() => document.activeElement === titleField));
});

test('仅收到组合输入标志时失焦并关闭设置页，迟到的确认不会创建文件', async t => {
	const p = await openSettings(t);
	await p.locator(path).evaluate(el => {
		el.focus();
		el.value = 'linshi';
		el.dispatchEvent(new InputEvent('input', { isComposing: true }));
		el.blur();
		plug.settingsPage.hide();
		el.value = '临时';
		el.dispatchEvent(new CompositionEvent('compositionend', { data: '临时' }));
		el.dispatchEvent(new InputEvent('input'));
	});
	await p.evaluate(() => plug.settingsQueue);
	assert.deepEqual(await p.evaluate(() => [plug.settings.dataFile, [...files.keys()], savedTitles]),
		['fitness-record.md', ['fitness-record.md'], []]);
});

test('输入法 229 按键不触发路径提交、撤销或标题失焦，普通回车仍可保存', async t => {
	const p = await openSettings(t);
	const imeKey = (field, key) => p.locator(field).evaluate((el, key) => {
		el.dispatchEvent(new KeyboardEvent('keydown', {
			key, keyCode: 229, isComposing: false, bubbles: true, cancelable: true,
		}));
	}, key);
	await p.fill(path, '临时');
	await imeKey(path, 'Escape');
	assert.equal(await p.inputValue(path), '临时');
	await imeKey(path, 'Enter');
	await p.evaluate(() => plug.settingsQueue);
	assert.equal(await p.evaluate(() => files.has('临时.md')), false);
	await p.press(path, 'Enter');
	await p.waitForFunction(() => view.target?.path === '临时.md');
	await p.fill(title, '训练日记');
	await imeKey(title, 'Enter');
	assert.ok(await p.evaluate(() => document.activeElement === titleField));
	await p.press(title, 'Enter');
	await p.waitForFunction(() => view.getDisplayText() === '训练日记');
	assert.deepEqual(await p.evaluate(() => savedTitles), ['健身记录', '训练日记']);
});

test('标题失焦后写入失败不抢焦点，继续 Tab 和关闭设置均不重试', async t => {
	const p = await openSettings(t);
	await p.evaluate(() => {
		const save = plug.saveData;
		plug.saveData = async data => {
			plug.saveData = save;
			await new Promise(resolve => { window.resume = resolve; });
			return save(data);
		};
		window.failSettings = true;
	});
	await p.fill(title, '待保存标题');
	await p.press(title, 'Tab');
	await p.waitForFunction(() => !!window.resume);
	await p.evaluate(() => resume());
	await p.waitForSelector(error);
	const focused = () => p.evaluate(() => document.activeElement.type);
	const focusAfterError = await focused();
	await p.press(title, 'Tab');
	const focusOnRetry = await p.locator(retry).evaluate(el => el === document.activeElement);
	await p.keyboard.press('Tab');
	const focusAfterTab = await focused();
	await p.evaluate(() => plug.settingsPage.hide());
	await p.waitForTimeout(230);
	assert.deepEqual(await p.evaluate(() => savedTitles), ['待保存标题']);
	assert.deepEqual([focusAfterError, focusOnRetry, focusAfterTab], ['checkbox', true, 'checkbox']);
	assert.equal(await p.evaluate(() => view.getDisplayText()), '健身记录');
	assert.equal(await p.locator(error).count(), 0);
});

test('标题防抖保存失败保留可访问提示，键盘可选择重试且只提交一次', async t => {
	const p = await openSettings(t, { phone: true, w: 390, dark: true });
	await p.evaluate(() => { window.failSettings = true; });
	await p.fill(title, '训练手记');
	await p.waitForSelector(error);
	assert.equal(await p.inputValue(title), '训练手记');
	assert.equal(await p.getAttribute(title, 'aria-invalid'), 'true');
	assert.equal(await p.getAttribute(title, 'aria-errormessage'), await p.getAttribute(error, 'id'));
	assert.equal(await p.getAttribute(error, 'role'), 'alert');
	await p.keyboard.press('Tab');
	assert.ok(await p.locator(retry).evaluate(el => el === document.activeElement));
	assert.deepEqual(await p.evaluate(() => savedTitles), ['训练手记']);
	await p.evaluate(() => { window.failSettings = false; });
	await p.keyboard.press('Enter');
	await p.waitForFunction(() => view.getDisplayText() === '训练手记');
	assert.deepEqual(await p.evaluate(() => savedTitles), ['训练手记', '训练手记']);
	assert.equal(await p.locator(error + ', ' + retry).count(), 0);
	assert.equal(await p.getAttribute(title, 'aria-invalid'), null);
	assert.equal(await p.getAttribute(title, 'aria-errormessage'), null);
});

test('标题旧请求延迟失败不影响重新输入的同名标题或已隐藏的设置页', async t => {
	for (const hide of [false, true]) {
		const p = await openSettings(t);
		await p.evaluate(() => {
			const save = plug.saveData;
			plug.saveData = async () => {
				plug.saveData = save;
				await new Promise(resolve => { window.resume = resolve; });
				throw new Error('旧请求失败');
			};
		});
		await p.fill(title, '健身周记');
		await p.waitForFunction(() => !!window.resume);
		await p.evaluate(async hide => {
			if (hide) plug.settingsPage.hide();
			else {
				for (const value of ['健身周', '健身周记']) {
					titleField.value = value;
					titleField.dispatchEvent(new InputEvent('input'));
				}
			}
			resume();
			await plug.settingsQueue;
		}, hide);
		assert.equal(await p.locator(error + ', ' + retry).count(), 0);
		if (hide) {
			await p.evaluate(() => plug.settingsPage.display());
			assert.equal(await p.inputValue(title), '健身记录');
		} else {
			await p.waitForFunction(() => view.getDisplayText() === '健身周记');
			assert.deepEqual(await p.evaluate(() => savedTitles), ['健身周记']);
		}
	}
});
