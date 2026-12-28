import { formatLocalDate, parseLocalDate } from './input-utils';
import { MUSCLES, type FitnessAction, type FitnessRecord, type HeatmapDays, type WorkoutEntry } from './types';
import { recordedSets } from './workout-entry';
import { getRecordEntries } from './workout-history';

export const METRICS = { sets: '关联组数', days: '训练天数', recent: '最近训练', entries: '运动次数' };
export type Metric = keyof typeof METRICS;

// 正面肩区由前束和中束共用。一个动作同时关联两束时，该区域只统计一次。
export function regionKey(id: string): string {
	return id === 'anterior-deltoid' ? 'middle-deltoid' : id;
}

export const REGIONS = MUSCLES.filter(m => m.id !== 'anterior-deltoid' && m.id !== 'cardio')
	.map(m => ({ ...m, name: m.id === 'middle-deltoid' ? '三角肌前束和中束' : m.name }));

export interface MuscleStat {
	sets: number;
	dates: Set<string>;
	latest: string;
	entries: { key: string; date: string; action: FitnessAction; entry: WorkoutEntry }[];
}

export function inHeatmapRange(value: unknown, days: HeatmapDays, now = new Date()): boolean {
	const date = parseLocalDate(value);
	if (!date || date > now) return false;
	return days === 'all' || date >= new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1);
}

export function computeMuscleStats(records: FitnessRecord[], index: Map<string, FitnessAction>, days: HeatmapDays, now = new Date()) {
	const muscles = new Map<string, MuscleStat>();
	const trainingDays = new Set<string>();
	let sets = 0;
	let cardio = 0;
	let minutes = 0;
	for (const record of records) {
		if (!inHeatmapRange(record.cells.date, days, now)) continue;
		const date = String(record.cells.date);
		for (const [indexInRecord, entry] of getRecordEntries(record).entries()) {
			trainingDays.add(date);
			sets += recordedSets(entry);
			const action = entry.actionId && index.get(entry.actionId);
			if (!action) continue;
			for (const id of new Set(action.muscles.map(regionKey))) {
				if (id === 'cardio') {
					cardio++;
					if (typeof entry.duration === 'number' && entry.duration > 0) minutes += entry.duration;
					continue;
				}
				let stat = muscles.get(id);
				if (!stat) {
					stat = { sets: 0, dates: new Set(), latest: date, entries: [] };
					muscles.set(id, stat);
				}
				stat.sets += recordedSets(entry);
				stat.dates.add(date);
				if (date > stat.latest) stat.latest = date;
				stat.entries.push({ key: `${record.id}:${indexInRecord}`, date, action, entry });
			}
		}
	}
	return { muscles, days: trainingDays.size, sets, cardio, minutes: Math.round(minutes * 10) / 10 };
}

export function heatScale(metric: Metric, stats: Map<string, MuscleStat>, now = new Date()) {
	if (metric === 'recent') {
		const ago = (days: number) => formatLocalDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days));
		const thresholds = [ago(6), ago(2), ago(0)];
		return {
			compare: (a?: MuscleStat, b?: MuscleStat) => (b?.latest ?? '').localeCompare(a?.latest ?? ''),
			labels: ['无记录', '7天前及更早', '3–6天前', '1–2天前', '今天'],
			level: (s?: MuscleStat) => s ? 1 + thresholds.filter(d => s.latest >= d).length : 0,
			label: (s?: MuscleStat) => s?.latest ?? '无记录',
		};
	}
	const unit = metric === 'sets' ? '组' : metric === 'days' ? '天' : '次';
	const value = (s?: MuscleStat) => !s ? 0 : metric === 'sets' ? s.sets : metric === 'days' ? s.dates.size : s.entries.length;
	const max = Math.max(0, ...REGIONS.map(m => value(stats.get(m.id))));
	const step = Math.max(metric === 'sets' ? 3 : 1, Math.ceil(max / 4));
	const labels = ['0', ...[0, 1, 2].map(i => step === 1 ? String(i + 1) : `${i * step + 1}–${(i + 1) * step}`), `${3 * step + 1}+`];
	return {
		compare: (a?: MuscleStat, b?: MuscleStat) => value(b) - value(a),
		labels: labels.map(label => label + unit),
		level: (s?: MuscleStat) => Math.min(4, Math.ceil(value(s) / step)),
		label: (s?: MuscleStat) => `${value(s)} ${unit}`,
	};
}
