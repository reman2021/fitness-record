import type { FitnessAction, FitnessRecord, FitnessSection, WorkoutEntry } from './types';

export type RawWorkoutEntry = string | Partial<WorkoutEntry> | null | undefined;

export function normalizeWorkoutEntry(
	item: RawWorkoutEntry,
	sections: FitnessSection[] = [],
	sectionName = '',
	migrate = true,
): WorkoutEntry {
	const raw = typeof item === 'string'
		? { action: item }
		: item && typeof item === 'object' ? item : {};
	const snapshot = raw.action?.trim() ?? '';
	const storedId = typeof raw.actionId === 'string' && raw.actionId.trim() ? raw.actionId : null;
	// null 是未关联快照。库中同名项目后来变成唯一，也不能改变这段历史。
	const resolved = migrate && !('actionId' in raw)
		? findLegacyAction(sections, sectionName, snapshot)
		: findActionById(sections, storedId);
	return {
		...raw,
		actionId: storedId ?? resolved?.id ?? null,
		action: resolved?.name ?? snapshot,
		sets: raw.sets ?? null,
		reps: raw.reps ?? null,
		weight: raw.weight ?? null,
		duration: raw.duration ?? null,
	};
}

export function findActionById(sections: FitnessSection[], actionId: string | null): FitnessAction | undefined {
	if (!actionId) return undefined;
	return sections.flatMap((section) => section.actions).find((action) => action.id === actionId);
}

export function getWorkoutEntryName(sections: FitnessSection[], entry: WorkoutEntry): string {
	return findActionById(sections, entry.actionId)?.name ?? entry.action;
}

// 以动作键区分在库项目、已移除项目和仅有名称的快照。重复行共用动作键，行号由编辑器标记。
export function buildActionContexts(sections: FitnessSection[], entries: WorkoutEntry[] = []): Map<string, string> {
	const groups = new Map<string, Map<string, string[]>>();
	const seen = new Set<string>();
	const add = (key: string, name: string, category: string) => {
		if (seen.has(key)) return;
		seen.add(key);
		const categories = groups.get(name) ?? new Map<string, string[]>();
		const keys = categories.get(category) ?? [];
		keys.push(key);
		categories.set(category, keys);
		groups.set(name, categories);
	};
	// 先计入所有可选项目，之后从选择器加入同名项目也无需改变既有行的名称。
	for (const section of sections) {
		for (const action of section.actions) add('id:' + action.id, action.name, section.name);
	}
	for (const entry of entries) {
		add(getWorkoutEntryKey(entry), entry.action, entry.actionId ? '历史动作' : '名称快照');
	}
	const contexts = new Map<string, string>();
	for (const categories of groups.values()) {
		for (const [category, keys] of categories) {
			if (categories.size === 1 && keys.length === 1) continue;
			keys.forEach((key, i) => contexts.set(key, keys.length === 1 ? category : category + ' · 第 ' + (i + 1) + ' 项'));
		}
	}
	return contexts;
}

export function getWorkoutEntryKey(entry: WorkoutEntry): string {
	return entry.actionId ? `id:${entry.actionId}` : `snapshot:${entry.action}`;
}

export function getEntrySection(sections: FitnessSection[], entry: WorkoutEntry, fallback = ''): string {
	return sections.find(section => section.actions.some(action => action.id === entry.actionId))?.name ?? fallback;
}

// actionId 指向运动库，条目位置只在当前记录的这次编辑中有效。
export function workoutDrafts(entries: WorkoutEntry[]): Map<string, WorkoutEntry> {
	const drafts = new Map<string, WorkoutEntry>();
	entries.forEach((entry, index) => {
		const key = getWorkoutEntryKey(entry);
		drafts.set(drafts.has(key) ? `row:${index}` : key, { ...entry });
	});
	return drafts;
}

export function withoutEntry(record: FitnessRecord, index: number, sections: FitnessSection[] = []): FitnessRecord {
	const actions = record.cells.actions;
	if (!Array.isArray(actions) || index < 0 || index >= actions.length) throw new Error('未找到要移除的运动项目。');
	const remaining = actions.filter((_, i) => i !== index) as WorkoutEntry[];
	const cells: FitnessRecord['cells'] = { ...record.cells, actions: remaining };
	// 分类随首项变化。历史快照缺少有效 ID 时不沿用已删除项目的分类。
	if (index === 0) cells.section = remaining.length ? getEntrySection(sections, remaining[0]) : '';
	return { ...record, cells };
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

export function recordedSets(entry: WorkoutEntry): number {
	const n = entry.sets;
	return n && Number.isInteger(n) && n > 0 ? n : 0;
}

export function workoutMetrics(entry: WorkoutEntry): [string, string][] {
	const metrics: [string, string][] = [];
	if (isVisibleTrainingValue(entry.weight)) metrics.push(['weight', `${entry.weight} kg`]);
	const sets = recordedSets(entry);
	if (sets) metrics.push(['sets', `${sets} 组`]);
	if (isVisibleTrainingValue(entry.reps)) metrics.push(['reps', `${entry.reps} 次`]);
	if (isVisibleTrainingValue(entry.duration)) metrics.push(['duration', `${entry.duration} min`]);
	return metrics;
}

export function formatVolume(entry: WorkoutEntry): string {
	return workoutMetrics(entry).map(([, text]) => text).join(' · ');
}

export function formatWorkoutEntry(entry: WorkoutEntry): string {
	return formatVolume(entry) || '未填写训练量';
}

export function stringifyWorkoutEntries(entries: WorkoutEntry[]): string {
	return entries.map((entry) => {
		const parts: Array<string | number> = [entry.action];
		if (isVisibleTrainingValue(entry.sets)) parts.push(entry.sets);
		if (isVisibleTrainingValue(entry.reps)) parts.push(entry.reps);
		if (isVisibleTrainingValue(entry.weight)) parts.push(entry.weight);
		if (isVisibleTrainingValue(entry.duration)) parts.push(entry.duration);
		return parts.join(' ');
	}).join(', ');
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

function isVisibleTrainingValue(value: number | null): value is number {
	return typeof value === 'number' && value > 0;
}
