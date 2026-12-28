import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	buildWorkoutHistory, computeMuscleStats, computeWeightSeries, getHeaderWeight, getLatestWeight,
	isBodyWeight, isWeightOnly, parseFitnessData, renderFitnessDataFile, splitDayRecords,
} from '../node_modules/.cache/fitness-record-tests/workout-entry.js';

const now = new Date(2026, 0, 10);
const reading = { id: 'a', cells: { date: '2026-01-09', weight: 62.35, actions: [], section: '日常', notes: '晨起' } };
const later = { id: 'b', cells: { date: '2026-01-10', weight: 62.1, actions: [] } };
const workout = { id: 'c', cells: { date: '2026-01-10', weight: 63, actions: [{ action: '深蹲', sets: 4 }] } };

test('纯体重记录保留精度和备注，不产生动作、训练日期或最近训练量', () => {
	const { data } = parseFitnessData('');
	data.records = [reading, later];
	const { data: saved, migrated } = parseFitnessData(renderFitnessDataFile(data));
	assert.equal(migrated, false);
	assert.deepEqual(saved.records, data.records);
	assert.ok(saved.records.every(isWeightOnly));
	assert.equal(buildWorkoutHistory(saved.records).byActionKey.size, 0);
	assert.deepEqual(computeMuscleStats(saved.records, new Map(), 'all', now),
		{ muscles: new Map(), days: 0, sets: 0, cardio: 0, minutes: 0 });
	assert.deepEqual(computeWeightSeries(saved.records, 'all', now), [
		{ date: '2026-01-09', weight: 62.35 }, { date: '2026-01-10', weight: 62.1 },
	]);
});

test('同日多次记录只计一个训练日，体重图取当日最后一条有效读数', () => {
	const records = [workout, later, reading];
	const stats = computeMuscleStats(records, new Map(), 7, now);
	assert.equal(stats.days, 1);
	assert.equal(stats.sets, 4);
	assert.equal(getLatestWeight(records), 62.1);
	assert.equal(computeWeightSeries(records, 7, now).at(-1).weight, 62.1);
	assert.equal(getHeaderWeight([workout, later], [workout]), 62.1);
	assert.equal(getHeaderWeight([workout, later], [workout, later]), null);
	assert.equal(getHeaderWeight([later, workout], [later, workout]), 63);
	assert.equal(getHeaderWeight([reading], [reading]), null);
	assert.equal(isWeightOnly(workout), false);
});

test('空值、零、负数和非有限值不能作为体重，已有空记录仍能识别', () => {
	for (const weight of [null, undefined, '', '60', 0, -1, NaN, Infinity]) {
		assert.equal(isBodyWeight(weight), false);
		const invalid = { cells: { date: '2026-01-10', actions: [], weight } };
		assert.equal(isWeightOnly(invalid), false);
		assert.equal(getLatestWeight([reading, invalid]), 62.35);
		assert.deepEqual(computeWeightSeries([invalid], 'all', now), []);
	}
	assert.equal(isWeightOnly({ cells: { weight: 60 } }), true);
});

test('日期旁的纯体重保留各自的备注和编辑对象，不再生成动作行', () => {
	const first = { id: 'd', cells: { ...later.cells, weight: 61.95, notes: '晨起' } };
	const { readings, rows } = splitDayRecords([first, workout, later]);
	assert.deepEqual(readings.map(item => item.text), ['61.95 kg', '62.1 kg']);
	assert.equal(readings[0].record.cells.notes, '晨起');
	assert.equal(readings[1].record, later);
	assert.deepEqual(rows, [workout]);
	assert.equal(getHeaderWeight([first, workout, later], [first, workout, later]), null);
});
