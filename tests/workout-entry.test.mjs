import assert from 'node:assert/strict';
import { test } from 'node:test';
import { optimizeEmbeddedSvg } from '../scripts/optimize-svg.mjs';

import {
	assertSupportedSchemaVersion,
	buildWorkoutHistory,
	computeDateRatios,
	decideExternalUpdate,
	findActionById,
	formatLocalDate,
	formatWorkoutEntry,
	getRecordPage,
	getWorkoutEntryKey,
	getWorkoutEntryName,
	normalizeWorkoutEntry,
	normalizeSourceSchemaVersion,
	validateTrainingValue,
	parseFitnessData,
	recordMatchesSearch,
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

test('运动记录和肌群详情共用训练量格式，重量在前，省略零值', () => {
	assert.equal(formatWorkoutEntry({ action: '羽毛球', sets: 0, reps: 0, weight: 0, duration: 90 }), '90 min');
	assert.equal(formatWorkoutEntry({ action: '卧推', sets: 4, reps: 10, weight: 60, duration: 0 }), '60 kg · 4 组 · 10 次');
	assert.equal(formatWorkoutEntry({ weight: 32.5, sets: 3, reps: 8, duration: 15 }), '32.5 kg · 3 组 · 8 次 · 15 min');
	assert.equal(formatWorkoutEntry({ weight: 20 }), '20 kg');
	assert.equal(formatWorkoutEntry({ sets: 2, reps: 4 }), '2 组 · 4 次');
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

test('本地日期格式不依赖 UTC 日期边界', () => {
	assert.equal(formatLocalDate(new Date(2026, 0, 2, 23, 30)), '2026-01-02');
});

test('训练数字保留空值与小数，整数列、负数和非数字给出错误', () => {
	for (const value of ['', '0', '4']) assert.equal(validateTrainingValue(value, true), undefined);
	for (const value of ['22.75', '1.5']) assert.equal(validateTrainingValue(value, false), undefined);
	assert.match(validateTrainingValue('3.7', true), /非负整数/);
	for (const value of ['-4', 'invalid', 'Infinity']) assert.match(validateTrainingValue(value, false), /非负数/);
});

test('大量历史记录按固定窗口渐进展示', () => {
	for (const size of [100, 1000, 5000]) {
		const records = Array.from({ length: size }, (_, index) => index);
		const firstPage = getRecordPage(records, 100);
		assert.equal(firstPage.items.length, Math.min(100, size));
		assert.equal(firstPage.remaining, Math.max(0, size - 100));
		assert.equal(firstPage.nextLimit, Math.min(size, 200));
	}
});

test('只声明日期列时仍可检索内置字段，同时保留自定义列检索', () => {
	const record = { id: 'simple', cells: {
		date: '2026-12-01', section: '腿', weight: 65, notes: '恢复训练', weather: '雨天', rating: 4, sleepHours: 0,
		actions: [{ actionId: 'squat', action: '深蹲', weight: 82.5, sets: 3 }], custom: '室外训练', hidden: '内部值',
	} };
	for (const columns of [[{ id: 'date' }], [{ id: 'custom' }]]) {
		const cache = new WeakMap();
		const matches = query => recordMatchesSearch(record, columns, query, entry => entry.action, cache);
		for (const term of ['2026-12-01', '65', '恢复训练', '天气 雨天', '4星', '睡眠 0', '深蹲', '82.5', '腿']) {
			assert.ok(matches(term), term);
		}
		assert.equal(matches('室外训练'), columns[0].id === 'custom');
		assert.equal(matches('内部值'), false);
	}
});

test('分页前搜索全部 5000 条历史记录并复用搜索缓存', () => {
	const columns = [
		{ id: 'date', title: '日期', type: 'date', wrap: false, sort: 'none', suffix: '' },
		{ id: 'actions', title: '动作', type: 'multi-tag', wrap: true, sort: 'none', suffix: '' },
		{ id: 'notes', title: '备注', type: 'text', wrap: true, sort: 'none', suffix: '' },
	];
	const records = Array.from({ length: 5000 }, (_, index) => ({
		id: `record-${index}`,
		cells: {
			date: '2026-10-22',
			actions: [{ actionId: 'run', action: '跑步', sets: 0, reps: 0, weight: 0, duration: index }],
			notes: `训练记录 ${index}`,
		},
	}));
	const cache = new WeakMap();
	const matches = records.filter((record) => recordMatchesSearch(record, columns, '训练记录 4999', (entry) => entry.action, cache));
	assert.deepEqual(matches.map((record) => record.id), ['record-4999']);
	assert.equal(cache.has(records[0]), true);
	assert.equal(getRecordPage(matches, 100).items.length, 1);
});

test('最近训练量按日期和同日写入顺序提取', () => {
	const records = [
		{ id: 'old', cells: { date: '2026-10-20', actions: [{ actionId: 'run', action: '跑步', sets: 1, reps: 1, weight: 0, duration: 20 }] } },
		{ id: 'new-a', cells: { date: '2026-10-22', actions: [{ actionId: 'run', action: '跑步', sets: 2, reps: 2, weight: 0, duration: 30 }] } },
		{ id: 'new-b', cells: { date: '2026-10-22', actions: [{ actionId: 'row', action: '划船', sets: 4, reps: 10, weight: 40, duration: 0 }] } },
	];
	const history = buildWorkoutHistory(records);
	assert.equal(history.byActionKey.get('id:run').duration, 30);
	assert.equal(history.recentActionKeys[0], 'id:row');
});

test('体重图横轴按真实日期间隔计算', () => {
	assert.deepEqual(computeDateRatios(['2026-01-01', '2026-01-02', '2026-01-11']), [0, 0.1, 1]);
	assert.deepEqual(computeDateRatios(['2026-01-01']), [0.5]);
});

test('按原文区分内部写入和外部更新，不依赖修改时间', () => {
	assert.equal(decideExternalUpdate('当前', '当前', false), 'ignore');
	assert.equal(decideExternalUpdate('当前', '当前', true), 'ignore');
	assert.equal(decideExternalUpdate('新版本', '当前', false), 'reload');
	assert.equal(decideExternalUpdate('新版本', '当前', true), 'conflict');
	assert.equal(decideExternalUpdate(undefined, '', true), 'conflict');
	assert.equal(decideExternalUpdate(undefined, '', false), 'reload');
});

test('嵌入 SVG 压缩保留肌群定位信息', () => {
	const source = '<?xml version="1.0"?><svg><sodipodi:namedview id="editor"></sodipodi:namedview><path id="front-chest" inkscape:label="front-chest" sodipodi:nodetypes="cc" d="m 0  0  l 1  1" /></svg>';
	const optimized = optimizeEmbeddedSvg(source);
	assert.match(optimized, /id="front-chest"/);
	assert.match(optimized, /inkscape:label="front-chest"/);
	assert.doesNotMatch(optimized, /namedview|nodetypes|<\?xml/);
});
