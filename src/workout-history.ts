import type { FitnessRecord, WorkoutEntry } from './types';
import { getWorkoutEntryKey, normalizeWorkoutEntry, type RawWorkoutEntry } from './workout-entry';

export interface WorkoutHistory {
	byActionKey: Map<string, WorkoutEntry>;
	recentActionKeys: string[];
}

export function buildWorkoutHistory(records: FitnessRecord[]): WorkoutHistory {
	const byActionKey = new Map<string, WorkoutEntry>();
	const recentActionKeys: string[] = [];
	for (const record of sortRecordsNewestFirst(records)) {
		for (const entry of getRecordEntries(record)) {
			const key = getWorkoutEntryKey(entry);
			if (byActionKey.has(key)) continue;
			byActionKey.set(key, cloneWorkoutEntry(entry));
			recentActionKeys.push(key);
		}
	}
	return { byActionKey, recentActionKeys };
}

export function cloneWorkoutEntry(entry: WorkoutEntry): WorkoutEntry {
	return { ...entry };
}

export function getRecordEntries(record: FitnessRecord): WorkoutEntry[] {
	const raw = record.cells.actions;
	if (!Array.isArray(raw)) return [];
	return raw.map((item) => normalizeWorkoutEntry(item as RawWorkoutEntry)).filter((entry) => entry.action);
}

function sortRecordsNewestFirst(records: FitnessRecord[]): FitnessRecord[] {
	return records
		.map((record, index) => ({ record, index, date: String(record.cells.date ?? '') }))
		.sort((left, right) => right.date.localeCompare(left.date) || right.index - left.index)
		.map((item) => item.record);
}
