import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { isBodyWeight, isRating, isSleepHours, isWeather } from './daily-record';
import { parseLocalDate, validateTrainingValue } from './input-utils';
import { assertSupportedSchemaVersion, normalizeSourceSchemaVersion } from './schema';
import { createDefaultData, CURRENT_SCHEMA_VERSION, DEFAULT_COLUMNS, DEFAULT_HEATMAP_DAYS, HEATMAP_DAY_OPTIONS, type FitnessData, type FitnessRecord, type HeatmapDays } from './types';
import { normalizeWorkoutEntry, type RawWorkoutEntry } from './workout-entry';

const DATA_BLOCK_START = '```fitness-record';
const DATA_BLOCK_END = '```';

// 只识别独立围栏，忽略其他代码块里的示例以及备注中的行内反引号。
function dataBlock(text: string) {
	const fences = /^(?:\uFEFF)?( {0,3})(\x60{3,}|~{3,})([^\r\n]*)(?:\r?\n|$)/gm;
	let open: { marker: string; start: number; fitness: boolean } | undefined;
	let block: { start: number; end: number } | undefined;
	let match: RegExpExecArray | null;
	while ((match = fences.exec(text))) {
		const [, indent, marker, info] = match;
		const label = info.trim();
		if (!open) {
			const fitness = !indent && marker === DATA_BLOCK_END && label === 'fitness-record';
			if (fitness && block) throw new Error('存在多个 fitness-record 数据块，请只保留一个。');
			open = { marker, start: fences.lastIndex, fitness };
		} else if (!label && (!open.fitness || !indent) && marker.startsWith(open.marker)) {
			if (open.fitness) block = { start: open.start, end: match.index };
			open = undefined;
		}
	}
	if (open?.fitness) throw new Error('fitness-record 数据块缺少结束标记。');
	if (!block && text.trim()) throw new Error('文件已有正文且缺少 fitness-record 数据块，请选择专用文件。');
	return block;
}

export function parseFitnessData(text: string): { data: FitnessData; migrated: boolean } {
	const block = dataBlock(text);
	if (!block) return { data: createDefaultData(), migrated: false };
	const parsed = parseYaml(text.slice(block.start, block.end)) as unknown;
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error('fitness-record 数据块根节点必须是 YAML 对象。');
	}

	const input = parsed as Partial<FitnessData>;
	const sourceVersion = normalizeSourceSchemaVersion(input.schemaVersion);
	assertSupportedSchemaVersion(sourceVersion);
	return {
		data: normalizeData(input, sourceVersion < CURRENT_SCHEMA_VERSION),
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
		stringifyYaml(data).trimEnd(),
		DATA_BLOCK_END,
		'',
	].join('\n');
}

export function replaceFitnessData(text: string, data: FitnessData): string {
	const block = dataBlock(text);
	if (!block) return text + renderFitnessDataFile(data);
	const newline = text.slice(0, block.start).endsWith('\r\n') ? '\r\n' : '\n';
	return text.slice(0, block.start) + stringifyYaml(data).replace(/\n/g, newline) + text.slice(block.end);
}

function normalizeData(input: Partial<FitnessData>, migrate: boolean): FitnessData {
	for (const key of ['sections', 'columns', 'records'] as const) {
		if (key in input && !Array.isArray(input[key])) throw new Error(`数据块中的 ${key} 应为数组。`);
	}
	if (input.records?.some(record => !record || !record.cells || typeof record.cells !== 'object' || Array.isArray(record.cells))) {
		throw new Error('训练记录缺少有效的 cells 字段。');
	}
	if (input.ui !== undefined && (!input.ui || typeof input.ui !== 'object' || Array.isArray(input.ui))) {
		throw new Error('界面设置应为对象。');
	}
	for (const key of ['leftCollapsed', 'rightCollapsed'] as const) {
		if (input.ui?.[key] !== undefined && typeof input.ui[key] !== 'boolean') throw new Error(`ui.${key} 须为 true 或 false。`);
	}
	const heatmapDays = normalizeHeatmapDays(input.ui?.heatmapDays);
	const defaults = createDefaultData();
	const sections = Array.isArray(input.sections) ? input.sections : defaults.sections;
	validateLibrary(sections);
	validateIds(input.columns ?? [], '列');
	validateIds(input.records ?? [], '记录');
	const records = normalizeRecords(input.records, sections, migrate);
	if (migrate) normalizeActionMuscles(sections);
	return {
		...input,
		schemaVersion: CURRENT_SCHEMA_VERSION,
		sections,
		columns: Array.isArray(input.columns) && input.columns.length > 0 ? input.columns : DEFAULT_COLUMNS.map((column) => ({ ...column })),
		records,
		ui: {
			...input.ui,
			leftCollapsed: input.ui?.leftCollapsed ?? false,
			rightCollapsed: input.ui?.rightCollapsed ?? false,
			heatmapDays,
		},
	};
}

function validateIds(items: { id: string }[], label: string) {
	const seen = new Set<string>();
	for (const item of items) {
		if (typeof item?.id !== 'string' || !item.id.trim() || seen.has(item.id)) {
			throw new Error(label + '标识缺失或重复，请检查数据文件。');
		}
		seen.add(item.id);
	}
}

function validateLibrary(sections: FitnessData['sections']) {
	validateIds(sections, '分类');
	for (const section of sections) {
		if (typeof section.name !== 'string' || !section.name.trim() || !Array.isArray(section.actions)) {
			throw new Error('运动分类缺少名称或动作列表。');
		}
	}
	const actions = sections.flatMap(s => s.actions);
	validateIds(actions, '运动项目');
	for (const action of actions) {
		if (typeof action.name !== 'string' || !action.name.trim() || !Array.isArray(action.muscles)
			|| action.muscles.some(id => typeof id !== 'string')
			|| (action.icon != null && typeof action.icon !== 'string')
			|| (action.description != null && typeof action.description !== 'string')) {
			throw new Error('运动项目格式有误，请检查名称、肌群、说明和图标。');
		}
	}
}

const cellChecks = {
	weight: isBodyWeight, sleepHours: isSleepHours, rating: isRating, weather: isWeather,
	notes: (v: unknown) => typeof v === 'string',
	date: (v: unknown) => v === '' || !!parseLocalDate(v),
	section: (v: unknown) => typeof v === 'string',
};

function normalizeRecords(records: FitnessData['records'] | undefined, sections: FitnessData['sections'], migrate: boolean): FitnessRecord[] {
	if (!Array.isArray(records)) return [];
	return records.map((record) => {
		const cells = { ...record.cells };
		const invalid = (field: string) => new Error(`记录「${record.id}」的 cells.${field} 格式有误，请修复后重新加载。`);
		// 旧版会自动写回。表单无法表示的值不能在只编辑备注时被当成空值清除。
		for (const [key, valid] of Object.entries(cellChecks)) {
			if (cells[key] != null && !valid(cells[key])) throw invalid(key);
		}
		const sectionName = String(cells.section ?? '');
		if (cells.actions != null && !Array.isArray(cells.actions)) throw invalid('actions');
		if (Array.isArray(cells.actions)) {
			cells.actions = cells.actions.flatMap((item: RawWorkoutEntry, index) => {
				if (item == null || (typeof item === 'string' && !item.trim())) return [];
				const path = `actions[${index}]`;
				if (typeof item !== 'string') {
					if (typeof item !== 'object' || Array.isArray(item)) throw invalid(path);
					if (item.action != null && typeof item.action !== 'string') throw invalid(path + '.action');
					if (item.actionId != null && typeof item.actionId !== 'string') throw invalid(path + '.actionId');
					for (const key of ['sets', 'reps', 'weight', 'duration'] as const) {
						const n = item[key];
						if (n != null && (typeof n !== 'number' || validateTrainingValue(String(n), key === 'sets' || key === 'reps'))) {
							throw invalid(path + '.' + key);
						}
					}
				}
				const entry = normalizeWorkoutEntry(item, sections, sectionName, migrate);
				if (!entry.action) throw invalid(path + '.action');
				return [entry];
			});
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
	if (value === undefined) return DEFAULT_HEATMAP_DAYS;
	const days = HEATMAP_DAY_OPTIONS.find(option => option === value || String(option) === value);
	if (days === undefined) throw new Error(`ui.heatmapDays 须为 ${HEATMAP_DAY_OPTIONS.join('、')} 之一。`);
	return days;
}
