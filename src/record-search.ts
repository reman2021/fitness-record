import { isRating, isSleepHours, isWeather } from './daily-record';
import { DEFAULT_COLUMNS, type CellValue, type FitnessColumn, type FitnessRecord, type WorkoutEntry } from './types';
import { normalizeWorkoutEntry, stringifyWorkoutEntries, type RawWorkoutEntry } from './workout-entry';

export type ActionNameResolver = (entry: WorkoutEntry) => string;

export function recordMatchesSearch(
	record: FitnessRecord,
	columns: FitnessColumn[],
	filter: string,
	resolveActionName: ActionNameResolver,
	cache: WeakMap<FitnessRecord, string>,
): boolean {
	const query = filter.trim().toLowerCase();
	if (!query) return true;
	let haystack = cache.get(record);
	if (haystack === undefined) {
		const actionNames = getSearchWorkoutEntries(record).map(resolveActionName);
		// 精简列配置不会隐藏日志中的内置字段。自定义字段仍按配置检索。
		const fields = new Set(columns.map(column => column.id));
		for (const column of DEFAULT_COLUMNS) fields.add(column.id);
		haystack = [
			...Array.from(fields, id => stringifyCell(record.cells[id])),
			...actionNames,
			isWeather(record.cells.weather) ? `天气 ${record.cells.weather}` : '',
			isRating(record.cells.rating) ? `${record.cells.rating}星` : '',
			isSleepHours(record.cells.sleepHours) ? `睡眠 ${record.cells.sleepHours} 小时` : '',
		].join(' ').toLowerCase();
		cache.set(record, haystack);
	}
	return haystack.includes(query);
}

export function stringifyCell(value: CellValue): string {
	if (value === null || value === undefined) return '';
	if (Array.isArray(value) && value.every((item) => typeof item === 'object')) {
		return stringifyWorkoutEntries((value as WorkoutEntry[]).map((item) => normalizeWorkoutEntry(item)));
	}
	if (Array.isArray(value)) return value.join(', ');
	return String(value);
}

function getSearchWorkoutEntries(record: FitnessRecord): WorkoutEntry[] {
	const raw = record.cells.actions;
	if (!Array.isArray(raw)) return [];
	return raw.map((item) => normalizeWorkoutEntry(item as RawWorkoutEntry)).filter((entry) => entry.action);
}
