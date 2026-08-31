import YAML from 'yaml';
import { assertSupportedSchemaVersion, normalizeSourceSchemaVersion } from './schema';
import { createDefaultData, CURRENT_SCHEMA_VERSION, DEFAULT_COLUMNS, DEFAULT_HEATMAP_DAYS, HEATMAP_DAY_OPTIONS, type FitnessData, type FitnessRecord, type HeatmapDays } from './types';
import { normalizeWorkoutEntry, type RawWorkoutEntry } from './workout-entry';

const DATA_BLOCK_START = '```fitness-record';
const DATA_BLOCK_END = '```';

export function parseFitnessData(text: string): { data: FitnessData; migrated: boolean } {
	const start = text.indexOf(DATA_BLOCK_START);
	if (start < 0) return { data: createDefaultData(), migrated: false };
	const contentStart = start + DATA_BLOCK_START.length;
	const end = text.indexOf(DATA_BLOCK_END, contentStart);
	if (end < 0) throw new Error('fitness-record 数据块缺少结束标记。');
	const parsed = YAML.parse(text.slice(contentStart, end).trim()) as unknown;
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error('fitness-record 数据块根节点必须是 YAML 对象。');
	}

	const input = parsed as Partial<FitnessData>;
	const sourceVersion = normalizeSourceSchemaVersion(input.schemaVersion);
	assertSupportedSchemaVersion(sourceVersion);
	return {
		data: normalizeData(input),
		migrated: sourceVersion < CURRENT_SCHEMA_VERSION,
	};
}

export function renderFitnessDataFile(data: FitnessData): string {
	return [
		'# 健身记录',
		'',
		'该文件由 Fitness Record 插件维护。可以手动编辑下方数据块，但请保持 YAML 格式有效。',
		'',
		DATA_BLOCK_START,
		YAML.stringify(data).trimEnd(),
		DATA_BLOCK_END,
		'',
	].join('\n');
}

function normalizeData(input: Partial<FitnessData>): FitnessData {
	const defaults = createDefaultData();
	const sections = Array.isArray(input.sections) ? input.sections : defaults.sections;
	normalizeActionMuscles(sections);
	return {
		schemaVersion: CURRENT_SCHEMA_VERSION,
		sections,
		columns: Array.isArray(input.columns) && input.columns.length > 0 ? input.columns : DEFAULT_COLUMNS.map((column) => ({ ...column })),
		records: normalizeRecords(input.records, sections),
		ui: {
			leftCollapsed: Boolean(input.ui?.leftCollapsed ?? false),
			rightCollapsed: Boolean(input.ui?.rightCollapsed ?? false),
			heatmapDays: normalizeHeatmapDays(input.ui?.heatmapDays),
		},
	};
}

function normalizeRecords(records: FitnessData['records'] | undefined, sections: FitnessData['sections']): FitnessRecord[] {
	if (!Array.isArray(records)) return [];
	return records.map((record) => {
		const cells = { ...record.cells };
		const sectionName = String(cells.section ?? '');
		if (Array.isArray(cells.actions)) {
			cells.actions = cells.actions
				.map((item) => normalizeWorkoutEntry(item as RawWorkoutEntry, sections, sectionName))
				.filter((entry) => entry.action);
		}
		return { ...record, cells };
	});
}

function normalizeActionMuscles(sections: FitnessData['sections']): void {
	for (const section of sections) {
		for (const action of section.actions ?? []) {
			if (action.id === 'push-up' && !action.muscles.includes('serratus-anterior')) {
				action.muscles = [...action.muscles, 'serratus-anterior'];
			}
		}
	}
}

function normalizeHeatmapDays(value: unknown): HeatmapDays {
	if (value === 'all') return 'all';
	const days = Number(value);
	return HEATMAP_DAY_OPTIONS.includes(days as HeatmapDays) ? days as HeatmapDays : DEFAULT_HEATMAP_DAYS;
}
