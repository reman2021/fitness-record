import type { FitnessRecord, FitnessSection, WorkoutEntry } from './types';
import { buildActionContexts, formatWorkoutEntry, getWorkoutEntryKey } from './workout-entry';
import { getRecordEntries } from './workout-history';

export const WEATHER_ICONS = {
	晴天: 'sun', 多云: 'cloud-sun', 阴天: 'cloud', 雨天: 'cloud-rain',
	雷雨: 'cloud-lightning', 雪天: 'cloud-snow', 雾天: 'cloud-fog', 大风: 'wind', 浮尘: 'haze',
} as const;
export type Weather = keyof typeof WEATHER_ICONS;

export function isWeather(value: unknown): value is Weather {
	return typeof value === 'string' && Object.prototype.hasOwnProperty.call(WEATHER_ICONS, value);
}

export function isBodyWeight(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export function isRating(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5;
}

export function isSleepHours(value: unknown): value is number {
	return typeof value === 'number' && value >= 0 && value <= 24;
}

// 不把未选择运动的日常记录当作训练项目。
export function dailyReading(weight: unknown, sleepHours: unknown) {
	if (isSleepHours(sleepHours)) {
		const sleep = `睡眠 ${sleepHours} 小时`;
		return isBodyWeight(weight)
			? { name: '体重和睡眠', text: `${weight} kg · ${sleep}` }
			: { name: '睡眠', text: sleep };
	}
	return isBodyWeight(weight) ? { name: '体重', text: `${weight} kg` } : null;
}

export function isNoteOnly(record: FitnessRecord): boolean {
	return Boolean(String(record.cells.notes ?? '').trim())
		&& !dailyReading(record.cells.weight, record.cells.sleepHours)
		&& !getRecordEntries(record).length;
}

// 日常记录的备注按原顺序排在日期下方，纯备注本身就是编辑入口。
export function splitDayRecords(visible: FitnessRecord[]) {
	const readings: { record: FitnessRecord; name: string; text: string }[] = [];
	const weatherEntries: { record: FitnessRecord; weather: Weather; standalone: boolean }[] = [];
	const ratings: { record: FitnessRecord; rating: number; standalone: boolean }[] = [];
	const notes: { record: FitnessRecord; text: string; standalone: boolean }[] = [];
	const rows: FitnessRecord[] = [];
	for (const record of visible) {
		const hasTraining = getRecordEntries(record).length > 0;
		const reading = dailyReading(record.cells.weight, record.cells.sleepHours);
		const text = String(record.cells.notes ?? '').trim();
		const { weather, rating } = record.cells;
		const standalone = !hasTraining && !reading && !text;
		// 只有天气和评分时，共用评分旁的记录菜单。
		if (isWeather(weather)) weatherEntries.push({ record, weather, standalone: standalone && !isRating(rating) });
		if (isRating(rating)) ratings.push({ record, rating, standalone });
		if (hasTraining) {
			rows.push(record);
			continue;
		}
		if (reading) readings.push({ record, ...reading });
		if (text) notes.push({ record, text, standalone: !reading });
		if (standalone && !isRating(rating) && !isWeather(weather)) rows.push(record);
	}
	return { weatherEntries, readings, ratings, notes, rows };
}

export function getRecordName(record: FitnessRecord): string {
	if (getRecordEntries(record).length) return '训练记录';
	const reading = dailyReading(record.cells.weight, record.cells.sleepHours);
	if (reading) return `${reading.name}记录`;
	if (String(record.cells.notes ?? '').trim()) return '备注';
	if (isWeather(record.cells.weather)) return '天气记录';
	return isRating(record.cells.rating) ? '评分' : '训练记录';
}

// 菜单、长按确认与实际删除共用同一个范围，避免把整条记录描述成单个字段。
export function getRecordDeletion(record: FitnessRecord, index?: number, sections: FitnessSection[] = []) {
	const { date, weather, rating, weight, sleepHours, notes } = record.cells;
	const day = date ? ` ${date} 的` : '未注明日期的';
	const entries = getRecordEntries(record);
	const contexts = entries.length ? buildActionContexts(sections, entries) : undefined;
	const entryName = (entry: WorkoutEntry) => {
		const context = contexts?.get(getWorkoutEntryKey(entry));
		return context ? entry.action + ' · ' + context : entry.action;
	};
	const describe = (entry: WorkoutEntry) => `「${entryName(entry)}」（${formatWorkoutEntry(entry)}）`;
	if (entries.length > 1 && index !== undefined) {
		return {
			title: '删除此运动项目', index,
			confirmLabel: `删除第 ${index + 1} 项「${entryName(entries[index])}」`,
			message: `确定删除${day}第 ${index + 1} 项${describe(entries[index])}吗？其余运动和当日信息将保留。此操作不能撤销。`,
		};
	}
	const fields: string[] = [];
	if (isWeather(weather)) fields.push(`天气（${weather}）`);
	if (isBodyWeight(weight)) fields.push(`体重 ${weight} kg`);
	if (isSleepHours(sleepHours)) fields.push(`睡眠 ${sleepHours} 小时`);
	if (isRating(rating)) fields.push(`评分 ${rating} 星`);
	const note = String(notes ?? '').trim().replace(/\s+/g, ' ');
	if (note) {
		const preview = Array.from(note).slice(0, 20).join('');
		fields.push(`备注「${preview}${note.length > preview.length ? '…' : ''}」`);
	}
	const name = !entries.length && fields.length > 1 ? '整条记录' : getRecordName(record);
	const target = entries.length ? '整条训练记录' : fields.length === 1 ? fields[0] : name;
	const contents = [...entries.map(describe), ...fields];
	const details = entries.length || fields.length > 1 ? `将删除${contents.join('、')}。` : '';
	const confirmLabel = entries.length === 1 ? `删除包含「${entryName(entries[0])}」的整条训练记录` : undefined;
	return { title: '删除' + name, index: null, confirmLabel, message: `确定删除${day}${target}吗？${details}此操作不能撤销。` };
}

// 同日取最后一次填写的时长。日常记录按钮已显示的时长不再重复显示。
export function getHeaderSleepHours(records: FitnessRecord[], visible: FitnessRecord[]): number | null {
	for (let i = records.length - 1; i >= 0; i--) {
		const hours = records[i].cells.sleepHours;
		if (isSleepHours(hours)) {
			return visible.some(r => r.cells.sleepHours === hours && !getRecordEntries(r).length) ? null : hours;
		}
	}
	return null;
}
