import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
	assertSupportedSchemaVersion,
	findActionById,
	formatWorkoutEntry,
	getWorkoutEntryKey,
	getWorkoutEntryName,
	normalizeWorkoutEntry,
	normalizeSourceSchemaVersion,
	parseFitnessData,
	renderFitnessDataFile,
	stringifyWorkoutEntries,
	syncWorkoutEntrySnapshots,
} from '../node_modules/.cache/fitness-record-tests/workout-entry.js';

const sections = [
	{
		id: 'chest',
		name: '胸',
		collapsed: false,
		actions: [
			{ id: 'bench-press', name: '卧推', muscles: ['pectoralis-major'], description: '' },
			{ id: 'shared-chest', name: '共同动作', muscles: [], description: '' },
		],
	},
	{
		id: 'back',
		name: '背',
		collapsed: false,
		actions: [
			{ id: 'row', name: '划船', muscles: ['latissimus-dorsi'], description: '' },
			{ id: 'shared-back', name: '共同动作', muscles: [], description: '' },
		],
	},
];

test('schema 版本缺失时按旧版迁移，未来版本会被拒绝', () => {
	assert.equal(normalizeSourceSchemaVersion(undefined), 1);
	assert.doesNotThrow(() => assertSupportedSchemaVersion(3));
	assert.throws(() => assertSupportedSchemaVersion(4), /高于当前支持的 3/);
	assert.throws(() => normalizeSourceSchemaVersion('invalid'), /版本无效/);
	assert.throws(() => normalizeSourceSchemaVersion(3.5), /版本无效/);
});

test('真实数据块迁移到 schema 3 并输出 actionId 与 duration', () => {
	const source = [
		'```fitness-record',
		'schemaVersion: 1',
		'sections:',
		'  - id: chest',
		'    name: 胸',
		'    collapsed: false',
		'    actions:',
		'      - id: bench-press',
		'        name: 卧推',
		'        muscles: [pectoralis-major]',
		'        description: ""',
		'records:',
		'  - id: record-1',
		'    cells:',
		'      section: 胸',
		'      actions: [卧推]',
		'```',
	].join('\n');
	const result = parseFitnessData(source);
	const entry = result.data.records[0].cells.actions[0];
	assert.equal(result.migrated, true);
	assert.equal(result.data.schemaVersion, 3);
	assert.equal(entry.actionId, 'bench-press');
	assert.equal(entry.duration, null);
	assert.match(renderFitnessDataFile(result.data), /actionId: bench-press/);
});

test('非法或未来 schema 数据块停止解析', () => {
	assert.throws(() => parseFitnessData('```fitness-record\nschemaVersion: invalid\n```'), /版本无效/);
	assert.throws(() => parseFitnessData('```fitness-record\nschemaVersion: 4\n```'), /高于当前支持/);
	assert.throws(() => parseFitnessData('```fitness-record\n- invalid-root\n```'), /根节点必须是 YAML 对象/);
});

test('旧记录优先按板块动作名称迁移到稳定 ID', () => {
	assert.deepEqual(normalizeWorkoutEntry('共同动作', sections, '胸'), {
		actionId: 'shared-chest',
		action: '共同动作',
		sets: null,
		reps: null,
		weight: null,
		duration: null,
	});
	assert.equal(normalizeWorkoutEntry('划船', sections).actionId, 'row');
});

test('名称存在歧义时保留快照但不错误绑定', () => {
	const entry = normalizeWorkoutEntry({ action: '共同动作', sets: 3 }, sections);
	assert.equal(entry.actionId, null);
	assert.equal(entry.action, '共同动作');
	assert.equal(entry.sets, 3);
});

test('异常空动作项被安全归一化并可过滤', () => {
	assert.deepEqual(normalizeWorkoutEntry(null, sections), {
		actionId: null,
		action: '',
		sets: null,
		reps: null,
		weight: null,
		duration: null,
	});
});

test('动作改名后按 ID 显示当前名称并同步快照', () => {
	const entry = normalizeWorkoutEntry({ actionId: 'bench-press', action: '旧名称', sets: 4 }, sections);
	assert.equal(getWorkoutEntryName(sections, entry), '卧推');
	const records = [{ id: 'record-1', cells: { actions: [entry] } }];
	findActionById(sections, 'bench-press').name = '杠铃卧推';
	syncWorkoutEntrySnapshots(records, sections);
	assert.equal(entry.action, '杠铃卧推');
	assert.equal(getWorkoutEntryName(sections, entry), '杠铃卧推');
});

test('动作删除后显示最后同步的历史快照', () => {
	const entry = { actionId: 'deleted-action', action: '已删除动作', sets: 3, reps: 10, weight: 20, duration: 30 };
	assert.equal(getWorkoutEntryName(sections, entry), '已删除动作');
	assert.deepEqual([entry.sets, entry.reps, entry.weight, entry.duration], [3, 10, 20, 30]);
});

test('同名动作使用 ID 作为选择和删除键', () => {
	const chest = { actionId: 'shared-chest', action: '共同动作', sets: 0, reps: 0, weight: 0, duration: 0 };
	const back = { actionId: 'shared-back', action: '共同动作', sets: 0, reps: 0, weight: 0, duration: 0 };
	assert.notEqual(getWorkoutEntryKey(chest), getWorkoutEntryKey(back));
});

test('训练量格式隐藏零值并显示分钟', () => {
	assert.equal(formatWorkoutEntry({ action: '羽毛球', sets: 0, reps: 0, weight: 0, duration: 90 }), '90分钟');
	assert.equal(formatWorkoutEntry({ action: '卧推', sets: 4, reps: 10, weight: 60, duration: 0 }), '4组 · 10次 · 60kg');
	assert.equal(formatWorkoutEntry({ action: '滑雪', sets: 0, reps: 0, weight: 0, duration: 0 }), '未填写训练量');
});

test('旧对象记录兼容缺失的 duration 和 actionId', () => {
	assert.deepEqual(normalizeWorkoutEntry({ action: '跑步', sets: 0, reps: 0, weight: 0 }), {
		actionId: null,
		action: '跑步',
		sets: 0,
		reps: 0,
		weight: 0,
		duration: null,
	});
});

test('搜索文本包含非零训练时长', () => {
	assert.equal(
		stringifyWorkoutEntries([{ action: '羽毛球', sets: 0, reps: 0, weight: 0, duration: 90 }]),
		'羽毛球 90',
	);
});
