import { readFile, writeFile } from 'node:fs/promises';
import { checkMetadata, compare, notesFor, validVersion } from './release.mjs';

const paths = { pkg: 'package.json', lock: 'package-lock.json', manifest: 'manifest.json', versions: 'versions.json' };
const files = await Promise.all(Object.entries(paths).map(async ([name, path]) =>
	[name, JSON.parse(await readFile(path, 'utf8'))]));
const data = Object.fromEntries(files);
const { pkg, lock, manifest, versions } = data;
const [target, ...extra] = process.argv.slice(2);
if (extra.length) throw Error('只接受一个版本号');
if (target === '--check') {
	checkMetadata(data);
	notesFor(pkg.version, await readFile('CHANGELOG.md', 'utf8'), false);
	console.log('版本一致性检查通过：' + pkg.version);
} else {
	if (!validVersion(target)) throw Error('用法：npm run version:set -- <semver>');
	if (!validVersion(pkg.version) || compare(target, pkg.version) <= 0 ||
		Object.keys(versions).some(key => !validVersion(key) || compare(target, key) <= 0)) {
		throw Error('新版本必须高于当前版本及所有历史映射');
	}
	// 最低宿主可能已为新版本调整，不能用它重写旧映射。
	if ([lock, lock.packages?.[''], manifest].some(item => item?.version !== pkg.version)) {
		throw Error('请先核对现有版本文件');
	}
	pkg.version = lock.version = lock.packages[''].version = manifest.version = target;
	versions[target] = manifest.minAppVersion;
	checkMetadata(data);
	for (const [name, value] of files) {
		await writeFile(paths[name], JSON.stringify(value, null, '\t') + '\n', 'utf8');
	}
	console.log('版本已更新为 ' + target + '，请同步维护 CHANGELOG.md。');
}
