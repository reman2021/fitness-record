import { CURRENT_SCHEMA_VERSION } from './types';

export class UnsupportedSchemaVersionError extends Error {
	constructor(version: number) {
		super(`数据 schema 版本 ${version} 高于当前支持的 ${CURRENT_SCHEMA_VERSION}，已停止加载以避免覆盖数据。`);
	}
}

export class InvalidSchemaVersionError extends Error {
	constructor(value: unknown) {
		super(`数据 schema 版本无效：${String(value)}`);
	}
}

export function normalizeSourceSchemaVersion(value: unknown): number {
	if (value === undefined) return 1;
	if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
		throw new InvalidSchemaVersionError(value);
	}
	return value;
}

export function assertSupportedSchemaVersion(version: number): void {
	if (version > CURRENT_SCHEMA_VERSION) throw new UnsupportedSchemaVersionError(version);
}
