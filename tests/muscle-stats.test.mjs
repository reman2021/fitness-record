import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	computeMuscleStats, formatVolume, heatScale, inHeatmapRange,
	parseFitnessData, renderFitnessDataFile,
} from '../node_modules/.cache/fitness-record-tests/workout-entry.js';

const now = new Date(2026, 0, 4, 0, 5);
const index = new Map([
	['press', { name: '推举', muscles: ['anterior-deltoid', 'middle-deltoid', 'triceps-brachii'] }],
	['other', { name: '推举', muscles: ['pectoralis-major'] }],
	['run', { name: '跑步', muscles: ['cardio', 'calves'] }],
]);
function record(date, ...entries) {
	return { cells: { date, actions: entries.map(([actionId, sets, duration]) => ({
		actionId, action: index.get(actionId)?.name ?? '历史动作', sets, duration,
	})) } };
}

test('本地统计时间包含今天与第七天，排除非法日期和未来记录', () => {
	assert.equal(inHeatmapRange('2025-12-29', 7, now), true);
	assert.equal(inHeatmapRange('2025-12-28', 7, now), false);
	assert.equal(inHeatmapRange('2026-01-04', 7, now), true);
	assert.equal(inHeatmapRange('2026-01-05', 'all', now), false);
	assert.equal(inHeatmapRange('2025-02-29', 'all', now), false);
	assert.equal(inHeatmapRange('2024-02-29', 'all', now), true);
});

test('训练总组数不按肌群重复累加，共用肩区去重，按动作 ID 保留详情', () => {
	const stats = computeMuscleStats([
		record('2026-01-04', ['press', 4], ['other', 3]),
		record('2026-01-04', ['press', 2]),
		record('2025-12-31', ['press', 3], ['removed', 5]),
		record('2025-12-28', ['press', 10]),
		record('2026-01-05', ['other', 7]),
	], index, 7, now);
	assert.equal(stats.sets, 17);
	assert.equal(stats.days, 2);
	const shoulder = stats.muscles.get('middle-deltoid');
	assert.equal(shoulder.sets, 9);
	assert.equal(shoulder.entries.length, 3);
	assert.equal(shoulder.dates.size, 2);
	assert.equal(shoulder.latest, '2026-01-04');
	assert.equal(stats.muscles.get('pectoralis-major').sets, 3);
	assert.equal(stats.muscles.get('triceps-brachii').sets, 9);
	assert.equal(stats.muscles.size, 3);
	assert.equal(heatScale('days', stats.muscles).label(shoulder), '2 天');
	assert.equal(heatScale('entries', stats.muscles).label(shoulder), '3 次');
	assert.equal(heatScale('recent', stats.muscles, now).level(shoulder), 4);
});

test('仅时长的动作保留日期和次数，不虚构组数，有氧单独汇总', () => {
	const stats = computeMuscleStats([
		record('2025-12-29', ['run', null, 12.1], ['run', 0, 10.2]),
		record('2026-01-03', ['press', 4]),
	], index, 7, now);
	const calves = stats.muscles.get('calves');
	assert.equal(stats.cardio, 2);
	assert.equal(stats.minutes, 22.3);
	assert.equal(stats.muscles.has('cardio'), false);
	assert.equal(heatScale('sets', stats.muscles).level(calves), 0);
	assert.equal(heatScale('days', stats.muscles).level(calves), 1);
	assert.equal(heatScale('entries', stats.muscles).level(calves), 2);
	const recent = heatScale('recent', stats.muscles, now);
	assert.equal(recent.level(calves), 2);
	assert.equal(recent.level(stats.muscles.get('triceps-brachii')), 3);
	assert.equal(recent.level(undefined), 0);
	assert.equal(formatVolume({ sets: 2, reps: 4, duration: 10 }), '2 组 · 4 次 · 10 min');
	assert.equal(formatVolume({ sets: 2, duration: 5 }), '2 组 · 5 min');
	assert.equal(formatVolume({ duration: 15 }), '15 min');
	assert.equal(formatVolume({ sets: 4, reps: 8 }), '4 组 · 8 次');
	assert.equal(formatVolume({ sets: 0, reps: 0 }), '');
});

test('新数据使用 7 天，旧范围及全部在读写后保留', () => {
	const { data } = parseFitnessData('');
	assert.equal(data.ui.heatmapDays, 7);
	for (const days of [7, 30, 90, 180, 365, 'all']) {
		data.ui.heatmapDays = days;
		assert.equal(parseFitnessData(renderFitnessDataFile(data)).data.ui.heatmapDays, days);
	}
});
