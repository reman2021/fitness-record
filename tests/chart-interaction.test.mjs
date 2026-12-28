import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closestDateIndex, pointDensity, computeDateRatios, trendReadingIndex } from '../node_modules/.cache/fitness-record-tests/workout-entry.js';

test('趋势读数优先同日，缺失时按日历天数选最近点，等距时选较新一天', () => {
	const series = ['2025-12-26', '2026-01-03', '2026-01-04'].map(date => ({ date }));
	assert.equal(trendReadingIndex([]), -1);
	assert.equal(trendReadingIndex([], '2026-01-03'), -1);
	assert.equal(trendReadingIndex(series), 2);
	assert.equal(trendReadingIndex(series, '2026-01-03'), 1);
	assert.equal(trendReadingIndex(series, '2025-12-25'), 0);
	assert.equal(trendReadingIndex(series, '2025-12-29'), 0);
	assert.equal(trendReadingIndex(series, '2025-12-30'), 1);
	assert.equal(trendReadingIndex(series, '2026-01-06'), 2);
});

test('按真实日期坐标查找最近读数，支持空序列、单点、两端和不规则间隔', () => {
	assert.equal(closestDateIndex([], 0), -1);
	assert.equal(closestDateIndex([0.5], 0), 0);
	const ratios = computeDateRatios(['2026-01-01', '2026-01-02', '2026-01-11']);
	for (const [x, expected] of [[-1, 0], [.01, 0], [.07, 1], [.53, 1], [.7, 2], [1, 2], [1.5, 2]]) {
		assert.equal(closestDateIndex(ratios, x), expected);
	}
});

test('按真实最小像素间隙选择圆点密度，调整侧栏宽度后重新判断', () => {
	const days = n => Array.from({ length: n }, (_, i) => i / (n - 1));
	assert.equal(pointDensity([.5], 260), 'sparse');
	assert.equal(pointDensity(days(7), 260), 'sparse');
	assert.equal(pointDensity(days(30), 260), 'medium');
	assert.equal(pointDensity(days(30), 600), 'sparse');
	assert.equal(pointDensity(days(365), 600), 'dense');
	assert.equal(pointDensity([0, .01, 1], 320), 'dense');
});
