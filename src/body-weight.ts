import { computeDailySeries } from './chart-utils';
import type { FitnessRecord, HeatmapDays } from './types';
import { getRecordEntries } from './workout-history';
import { isBodyWeight, isSleepHours } from './daily-record';

export function isWeightOnly(record: FitnessRecord): boolean {
	return isBodyWeight(record.cells.weight) && !isSleepHours(record.cells.sleepHours) && !getRecordEntries(record).length;
}

// 日常记录按钮已显示的体重无需在标题旁重复显示。
export function getHeaderWeight(records: FitnessRecord[], visible: FitnessRecord[]): number | null {
	const weight = getLatestWeight(records);
	return visible.some(record => record.cells.weight === weight && !getRecordEntries(record).length) ? null : weight;
}

export function getLatestWeight(records: FitnessRecord[]): number | null {
	let latestDate = '';
	let latestWeight: number | null = null;
	for (const { cells } of records) {
		const date = String(cells.date ?? '');
		if (isBodyWeight(cells.weight) && date >= latestDate) {
			latestDate = date;
			latestWeight = cells.weight;
		}
	}
	return latestWeight;
}

export function computeWeightSeries(records: FitnessRecord[], days: HeatmapDays, now = new Date()): { date: string; weight: number }[] {
	return computeDailySeries(records, 'weight', days, now).map(({ date, value }) => ({ date, weight: value }));
}
