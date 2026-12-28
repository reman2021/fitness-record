export const RECORD_PAGE_SIZE = 100;

export interface RecordPage<T> {
	items: T[];
	remaining: number;
	nextLimit: number;
}

export function getRecordPage<T>(items: T[], requestedLimit: number, pageSize = RECORD_PAGE_SIZE): RecordPage<T> {
	const normalizedPageSize = Number.isFinite(pageSize) ? Math.max(1, Math.floor(pageSize)) : RECORD_PAGE_SIZE;
	const normalizedLimit = Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : normalizedPageSize;
	const limit = Math.max(normalizedPageSize, normalizedLimit);
	const visibleCount = Math.min(items.length, limit);
	return {
		items: items.slice(0, visibleCount),
		remaining: items.length - visibleCount,
		nextLimit: Math.min(items.length, visibleCount + normalizedPageSize),
	};
}
