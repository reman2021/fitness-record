import { Notice, TFile, Vault } from 'obsidian';
import { parseFitnessData, renderFitnessDataFile } from './data-format';
import { createDefaultData, type FitnessData } from './types';

export async function loadFitnessData(vault: Vault, path: string): Promise<{ file: TFile; data: FitnessData }> {
	const file = await ensureDataFile(vault, path);
	const text = await vault.read(file);
	let data: FitnessData;
	let migrated: boolean;
	try {
		({ data, migrated } = parseFitnessData(text));
	} catch (error) {
		new Notice('健身记录数据解析失败，已停止加载以避免覆盖原数据。');
		console.error(error);
		throw error;
	}
	if (migrated) await saveFitnessData(vault, file, data);
	return { file, data };
}

export async function saveFitnessData(vault: Vault, file: TFile, data: FitnessData): Promise<void> {
	await vault.modify(file, renderFitnessDataFile(data));
}

async function ensureDataFile(vault: Vault, path: string): Promise<TFile> {
	const normalized = normalizePath(path);
	const existing = vault.getAbstractFileByPath(normalized);
	if (existing instanceof TFile) return existing;

	const data = createDefaultData();
	await vault.create(normalized, renderFitnessDataFile(data));
	const created = vault.getAbstractFileByPath(normalized);
	if (created instanceof TFile) return created;
	throw new Error(`Failed to create data file: ${normalized}`);
}

function normalizePath(path: string): string {
	const trimmed = path.trim() || 'fitness-record.md';
	return trimmed.endsWith('.md') ? trimmed : `${trimmed}.md`;
}
