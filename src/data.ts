import { TFile, type Vault } from 'obsidian';
import { parseFitnessData, renderFitnessDataFile, replaceFitnessData } from './data-format';
import { createDefaultData, type FitnessData } from './types';

export interface FitnessFile {
	file: TFile;
	path: string;
	source: string;
}

export class ExternalChangeError extends Error {
	constructor(message = '文件已在外部修改，请先选择要保留的版本。') {
		super(message);
	}
}

// 需要修正路径或文件内容的错误，与可直接重试的读写故障分开提示。
export class InvalidDataFileError extends Error {}

// 只有首次建档尚未成功时，重新加载才允许再次尝试创建。
export class DataFileCreationError extends Error {}

export function parseDataFile(source: string) {
	try {
		return parseFitnessData(source);
	} catch (error) {
		throw new InvalidDataFileError(error instanceof Error ? error.message : '请检查健身记录数据块。');
	}
}

export function dataFilePath(input: string): string {
	const path = (input.trim() || 'fitness-record.md').replace(/\\/g, '/');
	if (path.split('/').some(segment => !segment || segment === '..' || segment === '.') || /[:*?"<>|\x00-\x1f]/.test(path)) {
		throw new InvalidDataFileError('请填写库内的相对文件路径，例如「健身/训练.md」，不要包含上级目录或特殊字符。');
	}
	return /\.md$/i.test(path) ? path : path + '.md';
}

function checkParentFolder(vault: Vault, path: string): void {
	const slash = path.lastIndexOf('/');
	if (slash < 0) return;
	const parent = vault.getAbstractFileByPath(path.slice(0, slash));
	if (!parent || parent instanceof TFile) throw new InvalidDataFileError('目标文件夹不存在，请先在库中创建。');
}

export async function checkDataFile(vault: Vault, input: string): Promise<string> {
	const path = dataFilePath(input);
	const target = vault.getAbstractFileByPath(path);
	if (target) {
		if (!(target instanceof TFile)) throw new InvalidDataFileError('目标路径是文件夹，请指定 Markdown 文件。');
		const source = await vault.read(target);
		parseDataFile(source);
		return source.trim() ? '已有健身记录数据块' : '空文件，首次保存时写入数据块';
	}
	checkParentFolder(vault, path);
	return '打开视图时将创建新文件';
}

export async function loadFitnessData(vault: Vault, input: string, canWrite: () => boolean, allowCreate = true) {
	const path = dataFilePath(input);
	const existing = vault.getAbstractFileByPath(path);
	let file: TFile;
	if (existing) {
		if (!(existing instanceof TFile)) throw new InvalidDataFileError('目标路径是文件夹，请指定 Markdown 文件。');
		file = existing;
	} else {
		if (!allowCreate) throw new InvalidDataFileError('原文件已移走，请恢复文件或切换数据路径。');
		checkParentFolder(vault, path);
		try {
			file = await vault.create(path, renderFitnessDataFile(createDefaultData()));
		} catch (error) {
			throw new DataFileCreationError(error instanceof Error ? error.message : '创建数据文件失败，请重试。');
		}
	}
	const source = await vault.read(file);
	const { data, migrated } = parseDataFile(source);
	const target = { file, path, source };
	if (migrated) target.source = await saveFitnessData(vault, target, data, canWrite);
	return { target, data };
}

export function assertCurrentFile(vault: Vault, target: FitnessFile): void {
	if (target.file.path !== target.path || vault.getAbstractFileByPath(target.path) !== target.file) {
		throw new ExternalChangeError('文件已移动、删除或被替换，请重新加载后再保存。');
	}
}

// 只允许在同一文件、同一已验证的文本上提交。迁移、编辑和界面设置共用此入口。
export async function saveFitnessData(vault: Vault, target: FitnessFile, data: FitnessData, canWrite: () => boolean): Promise<string> {
	const update = (current: string) => {
		assertCurrentFile(vault, target);
		if (!canWrite() || current !== target.source) throw new ExternalChangeError();
		return replaceFitnessData(current, data);
	};
	assertCurrentFile(vault, target);
	if (typeof vault.process === 'function') return vault.process(target.file, update);
	if (typeof vault.adapter.process === 'function') return vault.adapter.process(target.path, update);
	throw new Error('当前 Obsidian 不支持安全写入，请升级后重试。');
}
