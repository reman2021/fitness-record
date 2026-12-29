import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { open } from './host.mjs';

async function edit(page) {
	await page.click('.fr-table-tools .mod-cta');
	await page.fill('textarea', '旧宿主兼容性验证');
}

const save = '.fr-workout-modal .mod-cta';

test('宿主缺少两种原子写入接口时保留草稿和原文，恢复后只保存一次', async t => {
	const page = await open(t);
	const original = await page.evaluate(() => {
		window.restoreProcess = vault.process;
		delete vault.process;
		return file.source;
	});
	await edit(page);
	await page.click(save);
	await page.waitForSelector('.fr-submit-error');
	assert.match(await page.textContent('.fr-submit-error'), /不支持安全写入/);
	assert.equal(await page.inputValue('textarea'), '旧宿主兼容性验证');
	assert.deepEqual(await page.evaluate(() => [file.source, writes.length]), [original, 0]);
	await page.evaluate(() => { vault.process = window.restoreProcess; });
	await page.click(save);
	await page.waitForSelector(save, { state: 'detached' });
	assert.equal(await page.evaluate(() => writes.length), 1);
});

test('只有适配器支持原子写入时按文件路径保存，冲突时拒绝覆盖外部内容', async t => {
	const page = await open(t);
	await page.evaluate(() => {
		const processFile = vault.process;
		delete vault.process;
		vault.adapter.process = (path, change) => {
			if (path !== file.path) throw Error('错误的适配器路径');
			// 在插件发起写入后、适配器调用更新函数前模拟磁盘竞争。
			if (window.raceOnWrite) file.source += '\n外部修改';
			return processFile(file, change);
		};
	});
	await edit(page);
	await page.click(save);
	await page.waitForSelector(save, { state: 'detached' });
	assert.equal(await page.evaluate(() => writes.length), 1);
	assert.match(await page.evaluate(() => file.source), /旧宿主兼容性验证/);
	await edit(page);
	const changed = await page.evaluate(() => {
		window.raceOnWrite = true;
		return file.source + '\n外部修改';
	});
	await page.click(save);
	await page.waitForSelector('.fr-submit-error, .fr-state-banner');
	assert.deepEqual(await page.evaluate(() => [file.source, writes.length]), [changed, 1]);
});

test('旧宿主缺少安全写入接口时阻止自动迁移并保持原文件', async t => {
	const initial = '前文\n```fitness-record\nschemaVersion: 2\nrecords: [{id: daily, cells: {date: "2026-10-12", notes: "旧记录"}}]\n```\n后文';
	const page = await open(t, { initial, closed: true });
	await page.evaluate(async () => {
		delete vault.process;
		await plug.openFitnessView();
	});
	await page.waitForSelector('.fr-state-page');
	assert.match(await page.textContent('.fr-state-page'), /不支持安全写入/);
	assert.deepEqual(await page.evaluate(() => [file.source, writes.length]), [initial, 0]);
});
