import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export function validVersion(value) {
	if (typeof value !== 'string') return false;
	const [core] = value.split('-', 1);
	if (!versionPattern.test(core) || !core.split('.').every(n => Number.isSafeInteger(Number(n)))) return false;
	return core === value || value.slice(core.length + 1).split('.').every(
		part => /^(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)$/.test(part)
	);
}

export function compare(a, b) {
	const [left, right] = [a, b].map(v => v.split('-', 1)[0]);
	const core = left.localeCompare(right, 'en', { numeric: true });
	if (core || a === b) return core;
	if (a === left || b === right) return a === left ? 1 : -1;
	const items = v => v.slice(left.length + 1).split('.');
	const x = items(a), y = items(b);
	for (let i = 0; i < Math.min(x.length, y.length); i++) {
		if (x[i] === y[i]) continue;
		const numeric = /^\d+$/.test(x[i]), other = /^\d+$/.test(y[i]);
		if (numeric !== other) return numeric ? -1 : 1;
		if (numeric && x[i].length !== y[i].length) return x[i].length - y[i].length;
		return x[i] < y[i] ? -1 : 1;
	}
	return x.length - y.length;
}

export function checkMetadata({ manifest, pkg, lock, versions }) {
	const tag = manifest.version;
	if (!validVersion(tag) || typeof manifest.isDesktopOnly !== 'boolean' ||
		[manifest.name, manifest.author, manifest.description].some(value => typeof value !== 'string' || !value.trim())) {
		throw Error('清单字段或版本无效');
	}
	if (manifest.id !== 'fitness-record' || [pkg, lock, lock.packages?.['']].some(
		item => item?.name !== manifest.id || item.version !== tag
	)) throw Error('插件 ID 或版本与包及锁文件不一致');
	if (!versions || typeof versions !== 'object' || Array.isArray(versions) ||
		Object.entries(versions).some(([key, value]) => !validVersion(key) || !validVersion(value) || !versionPattern.test(value)) ||
		!Object.hasOwn(versions, tag) || versions[tag] !== manifest.minAppVersion) {
		throw Error('最低 Obsidian 版本映射不一致');
	}
}

export function notesFor(tag, changelog, publishing = true) {
	const sections = changelog.replaceAll('\r\n', '\n').replace(/<!--[\s\S]*?-->/g, '').split(/^ {0,3}##[ \t]+/m).slice(1);
	const title = section => section?.split('\n', 1)[0].trim();
	const body = section => section.split('\n').slice(1).join('\n').trim();
	if (title(sections[0]) === '未发布') {
		const pending = body(sections.shift());
		if (publishing && pending) throw Error('请先归档未发布变更');
	}
	const versions = sections.map(section => {
		const heading = title(section);
		const version = heading.split(/[（(]/, 1)[0];
		const suffix = heading.slice(version.length);
		if (!validVersion(version)) throw Error('更新日志版本标题无效 ' + heading);
		if (suffix) {
			const date = suffix.slice(1, -1);
			if (!/^（\d{4}-\d{2}-\d{2}）$/.test(suffix) || !Number.isFinite(Date.parse(date))
				|| new Date(date).toISOString().slice(0, 10) !== date) throw Error('更新日志日期无效 ' + heading);
		}
		return version;
	});
	if (versions[0] !== tag || new Set(versions).size !== versions.length ||
		versions.slice(1).some(version => compare(version, tag) >= 0)) {
		throw Error('更新日志须以当前版本作为最新且唯一对应的版本节');
	}
	const notes = body(sections[0]);
	if (!notes.replace(/^ {0,3}#{1,6}(?:[ \t].*)?$/gm, '').trim()) throw Error('发布说明不能为空');
	return notes;
}

export function releaseNotes(tag, data) {
	if (typeof tag !== 'string' || !versionPattern.test(tag) || tag !== data.manifest.version) {
		throw Error('标签必须与清单版本完全一致，使用不带 v 的 x.y.z');
	}
	checkMetadata(data);
	if (compare(data.manifest.minAppVersion, '1.0.0') <= 0) {
		throw Error('Obsidian 1.0.0 缺少安全写入接口，请实测并更新最低版本后再发布');
	}
	return notesFor(tag, data.changelog);
}

export function checkCI(runs, sha) {
	const run = runs.workflow_runs?.[0];
	if (!sha || run?.head_sha !== sha || run.event !== 'push' || run.head_branch !== 'main'
		|| run.path !== '.github/workflows/ci.yml' || run.status !== 'completed' || run.conclusion !== 'success') {
		throw Error('未找到同一提交在 main 上通过的最新 push CI');
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const json = file => JSON.parse(readFileSync(file, 'utf8'));
	if (process.argv[2] === '--ci') {
		checkCI(json(0), process.argv[3] ?? process.env.GITHUB_SHA);
	} else {
		const tag = process.argv[2] ?? process.env.GITHUB_REF_NAME;
		console.log(releaseNotes(tag, {
			manifest: json('manifest.json'), pkg: json('package.json'), lock: json('package-lock.json'),
			versions: json('versions.json'), changelog: readFileSync('CHANGELOG.md', 'utf8'),
		}));
	}
}
