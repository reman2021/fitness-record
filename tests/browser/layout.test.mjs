import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { open, recordMenu, choose } from './host.mjs';

const sizes = [
	{ w: 1440, h: 900, font: 14 },
	{ w: 1200, h: 650, panel: 310, font: 20, dark: true },
	{ w: 390, h: 716, font: 16, dark: true, phone: true },
	{ w: 320, h: 540, font: 20, phone: true },
	{ w: 720, h: 340, font: 20, phone: true, dark: true },
];
const viewport = async (p, selector) => {
	const overflow = await p.locator(selector).evaluateAll(els => els.filter(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1)
		.map(el => [el.className, el.scrollWidth, el.clientWidth]));
	assert.deepEqual(overflow, []);
};
const actions = '.fr-modal-actions button.mod-cta';
const onScreen = async (p, selector) => {
	assert.ok(await p.locator(selector).evaluate(el => {
		const rect = el.getBoundingClientRect();
		return rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth
			&& el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
	}), selector);
};

for (const opts of sizes) {
	test(`布局、主题、聚焦与保存区 ${opts.panel ?? opts.w} × ${opts.h} / ${opts.font}px / ${opts.dark ? '深' : '浅'}`, async t => {
		const p = await open(t, opts);
		await p.emulateMedia({ reducedMotion: 'reduce' });
		await viewport(p, '.fitness-record-view,.fr-main-header,.fr-timeline-wrap,.fr-sidebar-body,.fr-table-tools');
		await p.locator('.fr-record-content').first().focus();
		assert.ok(await p.locator('.fr-record-content').first().evaluate(el => getComputedStyle(el).outlineStyle !== 'none'));
		const motion = await p.locator('.fr-record-item').first().evaluate(el => parseFloat(getComputedStyle(el).transitionDuration));
		assert.ok(motion < .001);
		await recordMenu(p);
		await choose(p, '编辑训练记录');
		await p.getByRole('button', { name: '全部指标' }).click();
		await p.locator('.fr-modal-body').evaluate(el => { el.scrollTop = 0; });
		await viewport(p, '.fr-modal-body,.fr-workout-meta,.fr-workout-entry,.fr-workout-number,.fr-modal-actions');
		await onScreen(p, actions);
		assert.ok(await p.locator('.fr-modal-body').evaluate(el => {
			const get = (name) => getComputedStyle(el).getPropertyValue(name).trim();
			return get('--fr-border') && get('--rm-bg') && get('--rm-space-xs')
				&& [...el.querySelectorAll('input,select,textarea')].every(field => field.labels.length || field.getAttribute('aria-label'))
				&& [...el.querySelectorAll('button')].every(b => b.textContent.trim() || b.getAttribute('aria-label'));
		}));
		await p.locator('.fr-workout-entry .fr-metric-weight input').last().focus();
		await onScreen(p, actions);
		await p.locator('.fr-workout-notes textarea').focus();
		await p.keyboard.press('Escape');
		await p.getByRole('button', { name: '运动库', exact: true }).click();
		await p.locator('.fr-library-edit').first().click();
		await viewport(p, '.fr-modal-body,.fr-action-top,.fr-muscle-group,.fr-modal-actions');
		await onScreen(p, actions);
		await p.click('.fr-change-icon');
		await p.waitForSelector('.fr-icon-popover:visible');
		assert.ok(await p.locator('.fr-icon-popover').evaluate(el => {
			const box = el.getBoundingClientRect();
			return box.width && box.height && box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth;
		}));
		await p.keyboard.press('Escape');
		assert.equal(await p.locator('.modal').count(), 1);
		await p.click('.fr-back');
		await p.click('.fr-library-tab-add');
		await viewport(p, '.fr-modal-body,.fr-section-manager-row,.fr-section-manager-add');
		await onScreen(p, actions);
		assert.equal(await p.evaluate(() => writes.length), 0);
	});
}

test('无边框桌面短窗口的系统按钮不遮挡弹窗，底部操作仍可用', async t => {
	const p = await open(t, { w: 720, h: 340, dark: true });
	await p.evaluate(() => {
		document.body.classList.add('is-frameless');
		document.body.style.setProperty('--header-height', '40px');
		document.body.style.setProperty('--titlebar-height', '30px');
		document.querySelector('main').style.paddingTop = '40px';
		const bar = document.body.createDiv();
		bar.style.cssText = 'position:fixed;right:0;top:0;width:140px;height:40px;z-index:2000';
	});
	await p.click('.fr-primary-button');
	await p.locator('.fr-pick-action').first().click();
	for (const [width, height] of [[720, 340], [390, 540]]) {
		await p.setViewportSize({ width, height });
		const box = await p.locator('.modal').boundingBox();
		assert.ok(box.y >= 40);
		await onScreen(p, actions);
		await p.locator('textarea').focus();
		await onScreen(p, actions);
	}
	await p.click('.fr-modal-actions button:first-child');
	assert.equal(await p.locator('.modal').count(), 0);
});

test('宿主按钮使用 flex 时，运动库长名称和说明仍按行排版，说明最多两行', async t => {
	for (const w of [390, 1250]) {
		const p = await open(t, { w, h: 740, dark: w === 390 });
		await p.evaluate(() => {
			const action = view.data.sections[0].actions[0];
			action.name = '上斜哑铃卧推（慢速离心，肩胛骨保持后缩）';
			action.description = '双脚稳踩地面，充分热身。'.repeat(10);
		});
		await p.click('.fr-library-button');
		const edit = p.locator('.fr-library-edit').first();
		const title = await edit.locator('.fr-library-title').boundingBox();
		const desc = edit.locator('.fr-library-desc');
		const box = await desc.boundingBox();
		assert.ok(box.y >= title.y + title.height - 1);
		assert.ok(title.width >= (await edit.boundingBox()).width * .9);
		assert.ok(await desc.evaluate(el => el.scrollHeight > el.clientHeight
			&& el.clientHeight <= 2 * parseFloat(getComputedStyle(el).lineHeight) + 1));
		await desc.hover();
		assert.equal(await desc.getAttribute('title'), await desc.textContent());
	}
});

test('统计和评分保留下拉提示，日志悬停不会重复显示备注和读数', async t => {
	const p = await open(t);
	assert.equal(await p.locator('.fr-sidebar select.dropdown').count(), 2);
	assert.equal(await p.locator('.fitness-record-view [aria-label][title]').count(), 0);
	const note = p.locator('.fr-note-content').first();
	assert.equal(await note.getAttribute('aria-label'), '编辑备注');
	assert.equal(await note.getAttribute('aria-description'), await note.textContent());
	await p.click('.fr-primary-button');
	assert.equal(await p.locator('.fr-workout-meta select').evaluate(el => getComputedStyle(el).appearance), 'auto');
});

test('插件以外同名类的布局、颜色、焦点和动效不受影响', async t => {
	const p = await open(t);
	const altered = await p.evaluate(() => {
		const shell = document.body.createDiv({ cls: 'modal' });
		const surface = shell.createDiv({ cls: 'modal-content' });
		const target = surface.createDiv();
		const props = ['display', 'padding', 'border', 'background', 'color', 'fontSize', 'borderRadius', 'gap', 'transitionDuration'];
		const style = () => props.map(prop => getComputedStyle(target)[prop]).join('|');
		const original = style();
		return ['fr-form-row', 'fr-table', 'fr-workout-entry', 'fr-library-action', 'fr-workout-tabs', 'fr-pill-list',
			'fr-section-manager-row', 'fr-record-meta', 'fr-state-banner', 'rm-button rm-ghost', 'rm-field', 'rm-popover'].filter(cls => {
			target.className = cls;
			return style() !== original;
		});
	});
	assert.deepEqual(altered, []);
});

test('点按进入编辑，滑动时取消长按，长按进入单个训练动作删除确认且取消不写入', async t => {
	const p = await open(t, { phone: true, w: 390, h: 740, count: 20, dark: true });
	const row = p.locator('.fr-record-content').first();
	await row.tap();
	assert.equal(await p.textContent('.modal-title'), '编辑训练记录');
	await p.tap('.fr-modal-actions button:first-child');
	const cdp = await p.context().newCDPSession(p);
	const box = await row.boundingBox();
	const send = (type, dy = 0) => cdp.send('Input.dispatchTouchEvent', { type,
		touchPoints: type === 'touchEnd' ? [] : [{ x: box.x + 55, y: box.y + box.height / 2 + dy }] });
	await send('touchStart');
	await send('touchMove', -38);
	await p.waitForTimeout(620);
	await send('touchEnd');
	assert.equal(await p.locator('.modal').count(), 0);
	await p.locator('.fr-timeline-wrap').evaluate(el => { el.scrollTop = 0; });
	await send('touchStart');
	await p.waitForSelector('.fr-confirm-delete-modal');
	await send('touchEnd');
	assert.equal(await p.textContent('.modal-title'), '删除此运动项目');
	await p.tap('.fr-modal-actions button:first-child');
	assert.deepEqual(await p.evaluate(() => [dialogs.length, writes.length]), [0, 0]);
	await cdp.detach();
});

test('反复切换、弹窗关闭和视图卸载后释放观察器、菜单、输入定时器和浮层', async t => {
	const p = await open(t);
	const baseline = await p.evaluate(() => resources());
	for (const days of ['30', '7', '90']) {
		await p.selectOption('.fr-sidebar-header select', days);
		await p.getByRole('tab', { name: '肌群详情' }).click();
		await p.click('.fr-muscle-picker input');
		await p.keyboard.press('Escape');
		await p.getByRole('tab', { name: '肌肉热力图' }).click();
		assert.deepEqual(await p.evaluate(() => resources()), baseline);
	}
	await p.getByRole('button', { name: '运动库', exact: true }).click();
	await p.locator('.fr-library-edit').first().click();
	await p.click('.fr-change-icon');
	await p.evaluate(() => dialogs[0].close());
	assert.deepEqual(await p.evaluate(() => resources()), baseline);
	await recordMenu(p);
	await p.evaluate(async () => {
		const field = document.querySelector('.fr-table-search');
		field.value = '待清理的查询';
		field.dispatchEvent(new Event('input'));
		await view.dispose();
	});
	await p.waitForTimeout(230);
	assert.deepEqual(await p.evaluate(() => resources()), [0, 0]);
	assert.deepEqual(await p.evaluate(() => [dialogs.length, document.querySelectorAll('.rm-popover:popover-open').length, view.pressTimer, view.saveTimer, view.externalReloadTimer]), [0, 0, null, null, null]);
});
