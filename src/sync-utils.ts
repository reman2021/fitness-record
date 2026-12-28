export type ExternalUpdateDecision = 'ignore' | 'reload' | 'conflict';

// 相同时间戳不代表内容相同。无法读取或文件身份改变时，让加载流程重新校验目标。
export function decideExternalUpdate(
	source: string | undefined,
	expected: string,
	hasPendingLocalChanges: boolean,
): ExternalUpdateDecision {
	if (source === expected) return 'ignore';
	return hasPendingLocalChanges ? 'conflict' : 'reload';
}
