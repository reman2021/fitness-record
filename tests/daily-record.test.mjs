import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	buildWorkoutHistory, computeDailySeries, computeMuscleStats, computeWeightSeries, dailyReading, getHeaderSleepHours, splitDayRecords,
	getHeaderWeight, getRecordDeletion, getRecordName, isRating, isSleepHours, isWeather, WEATHER_ICONS, isWeightOnly, isNoteOnly, parseFitnessData, recordMatchesSearch,
	renderFitnessDataFile,
} from '../node_modules/.cache/fitness-record-tests/workout-entry.js';

const date = '2026-01-10';
const sleep = { id: 's', cells: { date, actions: [], sleepHours: 7.5, notes: '午睡' } };
const combined = { id: 'c', cells: { date, actions: [], sleepHours: 8, weight: 61.8 } };
const workout = { id: 'w', cells: { date, actions: [{ action: '卧推', sets: 3 }], sleepHours: 6 } };

test('删除单字段保留原名称，多字段明确删除整条，零小时也计入范围', () => {
	for (const [cells, title] of [
		[{ notes: '记录' }, '删除备注'], [{ rating: 5 }, '删除评分'], [{ weather: '晴天' }, '删除天气记录'],
		[{ weight: 63 }, '删除体重记录'], [{ sleepHours: 0 }, '删除睡眠记录'],
		[{ weather: '晴天', rating: 5 }, '删除整条记录'], [{ weight: 63, sleepHours: 0 }, '删除整条记录'],
	]) {
		const deletion = getRecordDeletion({ cells: { date, ...cells } });
		assert.equal(deletion.title, title);
		assert.equal(deletion.index, null);
		assert.ok(deletion.message.includes(date));
		if (cells.sleepHours === 0) assert.match(deletion.message, /睡眠 0 小时/);
	}
});

test('两项同名且训练量完全相同时，按位置区分确认内容和删除目标', () => {
	const record = { cells: { date, actions: ['卧推', '卧推'] } };
	for (const index of [0, 1]) {
		const deletion = getRecordDeletion(record, index);
		assert.equal(deletion.index, index);
		assert.ok(deletion.message.includes('第 ' + (index + 1) + ' 项「卧推」'));
	}
});

test('删除提示截取短备注预览，保留原始多行备注', () => {
	const notes = '晨练\n' + '🏋'.repeat(20) + '结束';
	const record = { cells: { date, notes } };
	const { message } = getRecordDeletion(record);
	assert.ok(message.includes('备注「晨练 ' + '🏋'.repeat(17) + '…」'));
	assert.equal(record.cells.notes, notes);
});

test('删除提示仅为同名项目补分类，历史快照无 ID 不按名称猜测分类', () => {
	const sections = [
		{ name: '肩部', actions: [{ id: 's', name: '侧平举' }, { id: 'u', name: '推举' }] },
		{ name: '康复', actions: [{ id: 'r', name: '侧平举' }] },
	];
	const record = { cells: { date, actions: [
		{ actionId: 's', action: '侧平举' }, { actionId: 'r', action: '侧平举' },
		{ actionId: 'u', action: '推举' }, { actionId: null, action: '侧平举' },
	] } };
	assert.match(getRecordDeletion(record, 0, sections).message, /侧平举.*肩部/);
	assert.match(getRecordDeletion(record, 1, sections).message, /侧平举.*康复/);
	for (const i of [2, 3]) assert.doesNotMatch(getRecordDeletion(record, i, sections).message, /肩部|康复/);
	sections[0].actions.push({ id: 's2', name: '侧平举' });
	assert.match(getRecordDeletion(record, 0, sections).message, /侧平举.*肩部 · 第 1 项/);
});

test('睡眠时长区分空值和零小时，支持小数，限一天内', () => {
	for (const h of [null, undefined, '', '8', -1, NaN, Infinity, 24.1]) assert.equal(isSleepHours(h), false);
	for (const h of [0, 0.25, 7.5, 24]) assert.equal(isSleepHours(h), true);
	assert.equal(dailyReading(null, 0).text, '睡眠 0 小时');
	assert.equal(dailyReading(null, null), null);
	assert.equal(dailyReading(61.8, 8).text, '61.8 kg · 睡眠 8 小时');
});

test('旧列定义也能保存和搜索睡眠，不影响原记录、体重图和训练统计', () => {
	const { data } = parseFitnessData('');
	data.columns = data.columns.filter(column => column.id !== 'sleepHours');
	const old = { id: 'old', cells: { date, weight: 61, actions: [] } };
	data.records = [old, sleep, combined];
	const { data: saved, migrated } = parseFitnessData(renderFitnessDataFile(data));
	assert.equal(migrated, false);
	assert.deepEqual(saved.records, data.records);
	assert.deepEqual(saved.records.map(getRecordName), ['体重记录', '睡眠记录', '体重和睡眠记录']);
	assert.equal(isWeightOnly(combined), false);
	assert.equal(recordMatchesSearch(saved.records[1], saved.columns, '睡眠 7.5', e => e.action, new WeakMap()), true);
	assert.equal(computeMuscleStats(saved.records, new Map(), 'all').days, 0);
	assert.equal(buildWorkoutHistory(saved.records).byActionKey.size, 0);
	assert.deepEqual(computeWeightSeries(saved.records, 'all'), [{ date, weight: 61.8 }]);
});

test('同日睡眠不累加，日期旁不重复显示独立记录中的数值', () => {
	assert.equal(getRecordName(workout), '训练记录');
	assert.equal(getHeaderSleepHours([sleep, workout], [sleep, workout]), 6);
	assert.equal(getHeaderSleepHours([workout, combined], [workout, combined]), null);
	assert.equal(getHeaderWeight([workout, combined], [workout, combined]), null);
	assert.equal(getHeaderSleepHours([workout, sleep], [workout]), 7.5);
	assert.equal(getHeaderSleepHours([workout, { cells: { sleepHours: 0 } }], [workout]), 0);
	assert.equal(getHeaderSleepHours([{ cells: {} }], []), null);
});

test('两张趋势图按日期分别取最后的有效读数，保留零小时、小数和独立睡眠记录', () => {
	const now = new Date(2026, 0, 10);
	const records = [
		combined, workout, { cells: { date, sleepHours: 25, weight: 62 } },
		{ cells: { date: '2026-01-04', sleepHours: 0 } },
		{ cells: { date: '2026-01-06', sleepHours: 7.25 } },
		{ cells: { date: '2026-01-06', sleepHours: null } },
		{ cells: { date: '2026-01-03', sleepHours: 24 } },
		{ cells: { date: '2026-01-11', sleepHours: 9 } },
		{ cells: { date: '2025-02-30', sleepHours: 8 } },
	];
	const week = [{ date: '2026-01-04', value: 0 }, { date: '2026-01-06', value: 7.25 }, { date, value: 6 }];
	assert.deepEqual(computeDailySeries(records, 'sleepHours', 7, now), week);
	assert.deepEqual(computeDailySeries(records, 'sleepHours', 'all', now), [{ date: '2026-01-03', value: 24 }, ...week]);
	assert.deepEqual(computeDailySeries(records, 'weight', 7, now), [{ date, value: 62 }]);
	assert.deepEqual(computeDailySeries([sleep], 'weight', 'all', now), []);
	assert.deepEqual(computeDailySeries([{ cells: { date, weight: 60 } }], 'sleepHours', 'all', now), []);
});

test('单记睡眠与合记体重睡眠均显示在日期旁，每条备注和操作对应原记录', () => {
	const both = { ...combined, cells: { ...combined.cells, notes: '晨起' } };
	const { readings, rows } = splitDayRecords([sleep, workout, both]);
	assert.deepEqual(rows, [workout]);
	assert.deepEqual(readings.map(item => item.text), ['睡眠 7.5 小时', '61.8 kg · 睡眠 8 小时']);
	assert.deepEqual(readings.map(item => item.record.cells.notes), ['午睡', '晨起']);
	assert.equal(readings[0].record, sleep);
	assert.equal(readings[1].record, both);
	assert.deepEqual(splitDayRecords([both]).rows, []);
});

test('零小时仍显示在标题中，缺少有效读数的旧记录保留原行', () => {
	const zero = { cells: { sleepHours: 0 } };
	const empty = { cells: { actions: [], sleepHours: null, weight: null } };
	const { readings, rows } = splitDayRecords([zero, empty]);
	assert.deepEqual(readings.map(item => item.text), ['睡眠 0 小时']);
	assert.deepEqual(rows, [empty]);
});

test('纯备注保留多行正文，可搜索，不生成训练日期、体重或睡眠数据', () => {
	const note = { id: 'note', cells: { date, notes: '休息日\n晚间散步', actions: [], weight: null, sleepHours: null, section: '' } };
	const { data } = parseFitnessData('');
	data.records = [note];
	const { data: saved } = parseFitnessData(renderFitnessDataFile(data));
	assert.deepEqual(saved.records, [note]);
	assert.ok(isNoteOnly(saved.records[0]));
	assert.equal(getRecordName(note), '备注');
	assert.deepEqual(splitDayRecords([note]), {
		weatherEntries: [], readings: [], ratings: [], rows: [], notes: [{ record: note, text: note.cells.notes, standalone: true }],
	});
	assert.ok(recordMatchesSearch(note, saved.columns, '晚间散步', e => e.action, new WeakMap()));
	assert.equal(computeMuscleStats([note], new Map(), 'all').days, 0);
	assert.deepEqual(computeWeightSeries([note], 'all'), []);
	assert.deepEqual(computeDailySeries([note], 'sleepHours', 'all'), []);
	assert.equal(buildWorkoutHistory([note]).byActionKey.size, 0);
});

test('同日纯备注与日常备注按序显示，训练备注随动作显示，空白文本不形成独立备注', () => {
	const first = { id: 'first', cells: { date, notes: '早晨' } };
	const last = { id: 'last', cells: { date, notes: '晚上' } };
	const training = { ...workout, cells: { ...workout.cells, notes: '训练后' } };
	const blank = { cells: { date, notes: '  \n ' } };
	const { notes, readings, rows } = splitDayRecords([first, sleep, training, last, blank]);
	assert.deepEqual(notes.map(n => [n.record.id, n.standalone]), [['first', true], ['s', false], ['last', true]]);
	assert.deepEqual(readings.map(r => r.record), [sleep]);
	assert.deepEqual(rows, [training, blank]);
	for (const record of [sleep, training, blank, { cells: { ...first.cells, sleepHours: 0 } }, { cells: { ...first.cells, weight: 60 } }]) {
		assert.equal(isNoteOnly(record), false);
	}
	assert.equal(computeMuscleStats([first, sleep, training, last], new Map(), 'all').days, 1);
});

test('评分只接受一到五星，旧列定义也能保存、读取和搜索评分', () => {
	for (const value of [undefined, null, '', '3', 0, -1, 2.5, 6, Infinity, NaN]) assert.equal(isRating(value), false);
	const { data } = parseFitnessData('');
	data.columns = data.columns.filter(c => c.id !== 'rating');
	data.records = [sleep, ...[1, 2, 3, 4, 5].map(rating => ({ id: String(rating), cells: { date, rating } }))];
	const { data: saved, migrated } = parseFitnessData(renderFitnessDataFile(data));
	assert.equal(migrated, false);
	assert.deepEqual(saved.records, data.records);
	assert.ok(saved.records.slice(1).every(r => isRating(r.cells.rating)));
	assert.equal(getRecordName(saved.records[1]), '评分');
	assert.equal(recordMatchesSearch(saved.records[4], saved.columns, '4星', e => e.action, new WeakMap()), true);
	assert.equal(computeMuscleStats(saved.records, new Map(), 'all').days, 0);
});

test('不同记录的评分分别归入日期标题，多项运动只显示一次评分', () => {
	const rated = { cells: { date, rating: 4 } };
	const note = { cells: { date, notes: '恢复日', rating: 2 } };
	const training = { cells: { ...workout.cells, actions: [{ action: '卧推' }, { action: '俯卧撑' }], rating: 5 } };
	const daily = { cells: { ...combined.cells, rating: 3 } };
	const { readings, ratings, notes, rows } = splitDayRecords([rated, note, training, daily]);
	assert.deepEqual(ratings, [
		{ record: rated, rating: 4, standalone: true },
		{ record: note, rating: 2, standalone: false },
		{ record: training, rating: 5, standalone: false },
		{ record: daily, rating: 3, standalone: false },
	]);
	assert.deepEqual(readings.map(r => r.record), [daily]);
	assert.deepEqual(notes.map(n => n.record), [note]);
	assert.deepEqual(rows, [training]);
});

test('天气可独立保存，旧列定义可回读和搜索，不影响训练天数', () => {
	for (const value of [undefined, null, '', 1, '未知', 'constructor', '__proto__']) assert.equal(isWeather(value), false);
	const { data } = parseFitnessData('');
	data.columns = data.columns.filter(c => c.id !== 'weather');
	data.records = Object.keys(WEATHER_ICONS).map(weather => ({ id: weather, cells: { date, weather } }));
	const { data: saved, migrated } = parseFitnessData(renderFitnessDataFile(data));
	assert.equal(migrated, false);
	assert.deepEqual(saved.records, data.records);
	assert.ok(saved.records.every(r => isWeather(r.cells.weather) && getRecordName(r) === '天气记录'));
	const matches = saved.records.filter(r => recordMatchesSearch(r, saved.columns, '雷雨', e => e.action, new WeakMap()));
	assert.deepEqual(matches.map(r => r.cells.weather), ['雷雨']);
	const dust = saved.records.find(r => r.cells.weather === '浮尘');
	assert.ok(dust);
	assert.equal(recordMatchesSearch(dust, saved.columns, '天气 浮尘', e => e.action, new WeakMap()), true);
	assert.equal(splitDayRecords([dust]).weatherEntries[0].weather, '浮尘');
	assert.equal(computeMuscleStats(saved.records, new Map(), 'all').days, 0);
});

test('同日天气保留各自的编辑入口，多项运动只显示一次天气，独立记录只需一个菜单', () => {
	const weatherOnly = { cells: { date, weather: '晴天' } };
	const rated = { cells: { date, weather: '多云', rating: 4 } };
	const training = { cells: { date, weather: '阴天', actions: [{ action: '卧推' }, { action: '俯卧撑' }] } };
	const { weatherEntries, ratings, rows } = splitDayRecords([weatherOnly, rated, training, sleep]);
	assert.deepEqual(weatherEntries, [
		{ record: weatherOnly, weather: '晴天', standalone: true },
		{ record: rated, weather: '多云', standalone: false },
		{ record: training, weather: '阴天', standalone: false },
	]);
	assert.equal(ratings[0].standalone, true);
	assert.deepEqual(rows, [training]);
});
