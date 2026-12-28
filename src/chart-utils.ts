import { isBodyWeight, isSleepHours } from './daily-record';
import { inHeatmapRange } from './muscle-stats';
import type { FitnessRecord, HeatmapDays } from './types';

export type TrendMetric = 'weight' | 'sleepHours';

// 两项指标分别取每天最后一笔有效读数，缺失值不覆盖已有读数。
export function computeDailySeries(records: FitnessRecord[], metric: TrendMetric, days: HeatmapDays, now = new Date()) {
	const valid = metric === 'weight' ? isBodyWeight : isSleepHours;
	const byDate = new Map<string, number>();
	for (const { cells } of records) {
		const value = cells[metric];
		if (valid(value) && inHeatmapRange(cells.date, days, now)) byDate.set(String(cells.date), value);
	}
	return Array.from(byDate, ([date, value]) => ({ date, value }))
		.sort((a, b) => a.date.localeCompare(b.date));
}

export function computeDateRatios(dates: string[]): number[] {
	if (dates.length === 0) return [];
	if (dates.length === 1) return [0.5];
	const timestamps = dates.map(parseLocalDateTimestamp);
	if (timestamps.some((value) => value === null)) return dates.map((_, index) => index / (dates.length - 1));
	const numeric = timestamps as number[];
	const min = Math.min(...numeric);
	const max = Math.max(...numeric);
	if (max === min) return dates.map((_, index) => index / (dates.length - 1));
	return numeric.map((value) => (value - min) / (max - min));
}

function parseLocalDateTimestamp(value: string): number | null {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
	const [year, month, day] = value.split('-').map(Number);
	const date = new Date(year, month - 1, day);
	if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
	return date.getTime();
}

// 返回横坐标最近的真实记录，空日期不参与选择。
export function closestDateIndex(ratios: readonly number[], x: number): number {
	if (!ratios.length) return -1;
	let left = 0, right = ratios.length - 1;
	while (left < right) {
		const mid = (left + right) >>> 1;
		if (ratios[mid] < x) left = mid + 1;
		else right = mid;
	}
	return left > 0 && x - ratios[left - 1] < ratios[left] - x ? left - 1 : left;
}

// 序列按有效日历日期升序排列。首次显示最新点，已选日期缺失时按天数就近恢复。
export function trendReadingIndex(series: readonly { date: string }[], selected?: string): number {
	if (!selected) return series.length - 1;
	const index = series.findIndex(point => point.date === selected);
	if (index >= 0) return index;
	return closestDateIndex(series.map(point => Date.parse(point.date)), Date.parse(selected));
}

export function pointDensity(ratios: readonly number[], pixels: number) {
	let gap = Infinity;
	for (let i = 1; i < ratios.length; i++) gap = Math.min(gap, (ratios[i] - ratios[i - 1]) * pixels);
	return gap >= 12 ? 'sparse' : gap >= 5 ? 'medium' : 'dense';
}
