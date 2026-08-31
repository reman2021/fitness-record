import type { FitnessAction, FitnessRecord, FitnessSection, WorkoutEntry } from './types';

export type RawWorkoutEntry = string | Partial<WorkoutEntry> | null | undefined;

export function normalizeWorkoutEntry(
	item: RawWorkoutEntry,
	sections: FitnessSection[] = [],
	sectionName = '',
): WorkoutEntry {
	const raw = typeof item === 'string'
		? { action: item }
		: item && typeof item === 'object' ? item : {};
	const snapshot = raw.action?.trim() ?? '';
	const storedId = typeof raw.actionId === 'string' && raw.actionId.trim() ? raw.actionId : null;
	const resolved = storedId
		? findActionById(sections, storedId)
		: findLegacyAction(sections, sectionName, snapshot);
	return {
		actionId: storedId ?? resolved?.id ?? null,
		action: resolved?.name ?? snapshot,
		sets: raw.sets ?? null,
		reps: raw.reps ?? null,
		weight: raw.weight ?? null,
	};
}

export function findActionById(sections: FitnessSection[], actionId: string | null): FitnessAction | undefined {
	if (!actionId) return undefined;
	return sections.flatMap((section) => section.actions).find((action) => action.id === actionId);
}

export function getWorkoutEntryName(sections: FitnessSection[], entry: WorkoutEntry): string {
	return findActionById(sections, entry.actionId)?.name ?? entry.action;
}

export function getWorkoutEntryKey(entry: WorkoutEntry): string {
	return entry.actionId ? `id:${entry.actionId}` : `snapshot:${entry.action}`;
}

export function syncWorkoutEntrySnapshots(records: FitnessRecord[], sections: FitnessSection[]): void {
	for (const record of records) {
		const raw = record.cells.actions;
		if (!Array.isArray(raw)) continue;
		for (const item of raw) {
			if (typeof item === 'string') continue;
			const action = findActionById(sections, item.actionId);
			if (action) item.action = action.name;
		}
	}
}

function findLegacyAction(sections: FitnessSection[], sectionName: string, actionName: string): FitnessAction | undefined {
	if (!actionName) return undefined;
	const sectionMatches = sections
		.filter((section) => section.name === sectionName)
		.flatMap((section) => section.actions)
		.filter((action) => action.name === actionName);
	if (sectionMatches.length === 1) return sectionMatches[0];

	const globalMatches = sections
		.flatMap((section) => section.actions)
		.filter((action) => action.name === actionName);
	return globalMatches.length === 1 ? globalMatches[0] : undefined;
}
