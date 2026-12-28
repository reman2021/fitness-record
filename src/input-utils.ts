export function formatLocalDate(date: Date): string {
	return [
		String(date.getFullYear()).padStart(4, '0'),
		String(date.getMonth() + 1).padStart(2, '0'),
		String(date.getDate()).padStart(2, '0'),
	].join('-');
}

export function parseLocalDate(value: unknown): Date | undefined {
	if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
	const date = new Date(value + 'T00:00:00');
	// Date 会把 2 月 30 日等越界输入归到下一月。
	return date.getFullYear() > 0 && formatLocalDate(date) === value ? date : undefined;
}

export function validateTrainingValue(value: string, integer: boolean): string | undefined {
	if (value === '') return;
	const n = Number(value);
	if (!Number.isFinite(n) || n < 0 || (integer && !Number.isSafeInteger(n))) {
		return integer ? '请填非负整数' : '请填非负数，可含小数';
	}
	return undefined;
}
