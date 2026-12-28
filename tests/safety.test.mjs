import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	parseFitnessData, replaceFitnessData, workoutDrafts, withoutEntry, getEntrySection, getRecordEntries,
} from '../node_modules/.cache/fitness-record-tests/workout-entry.js';

const block = body => '\x60\x60\x60fitness-record\n' + body + '\n\x60\x60\x60';

test('各版日期按真实日历校验，旧版未填日期仍可无损往返', () => {
	for (const schemaVersion of [1, 2, 3]) {
		const source = date => block(JSON.stringify({ schemaVersion, records: [{ id: 'old', cells: { date } }] }));
		for (const bad of ['2026-02-30', '2025-02-29', '0000-01-01', '2026-01-01T12:00:00Z', '01/02/2026']) {
			assert.throws(() => parseFitnessData(source(bad)), /old.*cells\.date/);
		}
		for (const date of ['2024-02-29', '2026-12-31', '', null, undefined]) {
			const original = source(date);
			const { data } = parseFitnessData(original);
			assert.equal(parseFitnessData(replaceFitnessData(original, data)).data.records[0].cells.date, date);
		}
	}
});

test('迁移前检查界面设置类型，保留旧版字符串天数和扩展配置', () => {
	for (const schemaVersion of [1, 2, 3]) {
		const parse = ui => parseFitnessData(block(JSON.stringify({ schemaVersion, ui }))).data.ui;
		for (const key of ['leftCollapsed', 'rightCollapsed']) {
			for (const invalid of ['false', 1, null]) assert.throws(() => parse({ [key]: invalid }), new RegExp('ui\\.' + key));
		}
		for (const invalid of [[7], false, 'bad', -1]) assert.throws(() => parse({ heatmapDays: invalid }), /ui\.heatmapDays/);
		const ui = { leftCollapsed: false, rightCollapsed: true, extra: '保留' };
		assert.deepEqual(parse({ ...ui, heatmapDays: '30' }), { ...ui, heatmapDays: 30 });
	}
});

for (const schemaVersion of [2, 3]) {
	test('v' + schemaVersion + ' 非法日常字段与训练量在写回前定位到记录及字段', () => {
		const source = cells => block(JSON.stringify({ schemaVersion, records: [{ id: 'bad-42', cells }] }));
		for (const [key, value] of [
			['weight', '70'], ['weight', 0], ['sleepHours', 30], ['rating', 8], ['rating', 1.5],
			['weather', '未知'], ['notes', ['旧备注']], ['date', 20260228], ['section', []],
		]) assert.throws(() => parseFitnessData(source({ [key]: value })), new RegExp('bad-42.*cells\\.' + key));
		for (const [key, value] of [
			['sets', -1], ['reps', .5], ['sets', 2 ** 53], ['duration', -1], ['weight', '70'], ['weight', -.5],
		]) assert.throws(() => parseFitnessData(source({ actions: [{ action: '卧推', [key]: value }] })),
			new RegExp('bad-42.*actions\\[0\\]\\.' + key));
	});

	test('v' + schemaVersion + ' 只改备注保留日常数据、零训练量和扩展字段', () => {
		const cells = {
			weight: 70.5, sleepHours: 0, rating: 5, weather: '大风', notes: '原文', mood: '愉快',
			actions: [{ actionId: 'bench-press', action: '卧推', sets: 0, reps: 0, weight: 0, duration: 0, rpe: 5 }],
		};
		const source = block(JSON.stringify({ schemaVersion, records: [{ id: 'r', cells }] }));
		const { data, migrated } = parseFitnessData(source);
		assert.equal(migrated, schemaVersion === 2);
		data.records[0].cells.notes = '新备注';
		assert.deepEqual(parseFitnessData(replaceFitnessData(source, data)).data.records[0].cells, { ...cells, notes: '新备注' });
	});
}

test('只有旧版缺失 ID 时可唯一匹配，明确空值、歧义和失效 ID 往返后不重绑', () => {
	const source = schemaVersion => block(JSON.stringify({ schemaVersion, sections: [{ id: 'a', name: '分类', actions: [
		{ id: 'first', name: '同名', muscles: [] }, { id: 'second', name: '同名', muscles: [] },
		{ id: 'unique', name: '唯一', muscles: [] },
	] }], records: [{ id: 'r', cells: { actions: [
		'同名', { action: '同名', actionId: null }, { action: '唯一', actionId: null }, { action: '唯一', actionId: 'gone' },
		'唯一', { action: '唯一' }, { action: '同名', actionId: 'second' },
	] } }] }));
	const old = source(2);
	const { data } = parseFitnessData(old);
	const entries = data => data.records[0].cells.actions;
	const ids = data => entries(data).map(item => item.actionId);
	const expected = [null, null, null, 'gone', 'unique', 'unique', 'second'];
	assert.deepEqual(ids(data), expected);
	data.sections[0].actions.shift();
	const reopened = parseFitnessData(replaceFitnessData(old, data)).data;
	assert.deepEqual(ids(reopened), expected);
	reopened.sections[0].actions[0].name = '改名';
	const renamed = parseFitnessData(replaceFitnessData(old, reopened)).data;
	assert.deepEqual(entries(renamed).map(item => item.action), ['同名', '同名', '唯一', '唯一', '唯一', '唯一', '改名']);
	assert.deepEqual(ids(parseFitnessData(source(3)).data), [null, null, null, 'gone', null, null, 'second']);
});

test('非空普通笔记、错误围栏、多块和错误结构均拒绝覆盖', () => {
	const one = block('schemaVersion: 3');
	for (const input of ['正文', '正文 \x60\x60\x60fitness-record', one.slice(0, -1), one + '\n' + one,
		block('records: 错误'), block('sections: {}'), block('records: [{}]'), block('records: [')]) {
		assert.throws(() => parseFitnessData(input));
	}
	const { data } = parseFitnessData('');
	assert.throws(() => replaceFitnessData('普通笔记', data));
	assert.equal(parseFitnessData(replaceFitnessData('', data)).data.schemaVersion, 3);
});

test('保留围栏外的原文、BOM、CRLF 和备注中的行内反引号', () => {
	const before = '\uFEFF---\r\nkey: 示例\r\n---\r\n\x60\x60\x60\x60md\r\n' + block('schemaVersion: 8') + '\r\n\x60\x60\x60\x60\r\n';
	const after = '\r\n附注\r\n';
	const source = before + block('schemaVersion: 2\nrecords: []').replaceAll('\n', '\r\n') + after;
	const { data, migrated } = parseFitnessData(source);
	assert.equal(migrated, true);
	data.records.push({ id: 'r', cells: { notes: '记录中有 \x60\x60\x60 示例' } });
	const saved = replaceFitnessData(source, data);
	assert.ok(saved.startsWith(before) && saved.endsWith(after));
	assert.ok(!saved.slice(before.length).match(/(?<!\r)\n/));
	assert.deepEqual(parseFitnessData(saved).data.records, data.records);
});

test('同一个动作的不同训练条目独立编辑、移除，保留原始顺序', () => {
	const record = { id: 'r', cells: { actions: [
		{ actionId: 'bench-press', action: '卧推', weight: 30 },
		{ actionId: 'bench-press', action: '卧推', weight: 50 },
		{ action: '历史动作', weight: 20 }, { action: '历史动作', weight: 10 },
	] } };
	const drafts = workoutDrafts(getRecordEntries(record));
	assert.equal(drafts.size, 4);
	drafts.get('id:bench-press').weight = 40;
	assert.deepEqual([...drafts.values()].map(a => a.weight), [40, 50, 20, 10]);
	assert.deepEqual(withoutEntry(record, 1).cells.actions.map(a => a.weight), [30, 20, 10]);
	assert.deepEqual(withoutEntry(record, 2).cells.actions.map(a => a.weight), [30, 50, 10]);
	assert.equal(record.cells.actions.length, 4);
	assert.throws(() => withoutEntry(record, 4));
});

test('移除首项后分类跟随下一项的 ID，失效 ID 不继承已删除项目的分类', () => {
	const { data } = parseFitnessData('');
	const record = { id: 'mixed', cells: { section: '胸', actions: [
		{ actionId: 'bench-press', action: '卧推' }, { actionId: 'squat', action: '深蹲' },
		{ actionId: 'removed', action: '卧推' },
	] } };
	const remaining = withoutEntry(record, 0, data.sections);
	assert.equal(remaining.cells.section, '腿');
	assert.equal(record.cells.section, '胸');
	const last = withoutEntry(remaining, 0, data.sections);
	assert.equal(last.cells.section, '');
	assert.deepEqual(last.cells.actions, [{ actionId: 'removed', action: '卧推' }]);
	assert.equal(withoutEntry(remaining, 1, data.sections).cells.section, '腿');
});

test('跨分类训练按动作 ID 获取所属标签，失效 ID 不按同名误配', () => {
	const { data } = parseFitnessData('');
	assert.equal(getEntrySection(data.sections, { actionId: 'bench-press' }, '背'), '胸');
	assert.equal(getEntrySection(data.sections, { actionId: 'row' }, '胸'), '背');
	assert.equal(getEntrySection(data.sections, { actionId: 'deleted', action: '划船' }, '原标签'), '原标签');
});

test('缩进围栏内的示例不视为数据，损坏的旧版动作和重复标识在迁移前拦截', () => {
	const example = '  ~~~~md\n' + block('schemaVersion: 1') + '\n  ~~~~';
	assert.throws(() => parseFitnessData(example), /缺少/);
	for (const invalid of [
		'sections: [{id: bad, name: 胸}]',
		'sections: [{id: a, name: 胸, actions: [{id: b, name: 卧推}]}]',
		'sections: [{id: a, name: 胸, actions: []}, {id: a, name: 背, actions: []}]',
		'records: [{id: r, cells: {actions: [{actionId: absent, weight: 22}]}}]',
		'records: [{id: r, cells: {actions: [{name: 哑铃, sets: 4}]}}]',
		'records: [{id: r, cells: {actions: [1]}}]',
		'records: [{id: r, cells: {actions: [{action: 卧推, weight: 错误}]}}]',
	]) assert.throws(() => parseFitnessData(block('schemaVersion: 1\n' + invalid)));
	const input = block('schemaVersion: 1\nrecords: [{id: r, cells: {actions: [null, 卧推, {action: 跑步, distance: 4}]}}]');
	const { data } = parseFitnessData(input);
	assert.equal(getRecordEntries(data.records[0])[1].distance, 4);
	assert.equal(parseFitnessData(replaceFitnessData(input, data)).data.records[0].cells.actions[1].distance, 4);
});

test('俯卧撑前锯肌仅在旧版迁移时补充，保留当前版用户的肌群选择', () => {
	const input = version => block('schemaVersion: ' + version + '\nsections: [{id: chest, name: 胸, actions: [{id: push-up, name: 俯卧撑, muscles: [pectoralis-major]}]}]');
	const muscles = version => parseFitnessData(input(version)).data.sections[0].actions[0].muscles;
	assert.deepEqual(muscles(2), ['pectoralis-major', 'serratus-anterior']);
	assert.deepEqual(muscles(3), ['pectoralis-major']);
});
