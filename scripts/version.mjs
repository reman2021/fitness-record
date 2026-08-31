import { readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';

const packagePath = 'package.json';
const lockPath = 'package-lock.json';
const manifestPath = 'manifest.json';
const versionsPath = 'versions.json';

const [packageJson, packageLock, manifest, versions, changelog] = await Promise.all([
	readJson(packagePath),
	readJson(lockPath),
	readJson(manifestPath),
	readJson(versionsPath),
	readFile('CHANGELOG.md', 'utf8'),
]);

const requestedVersion = process.argv[2];
if (requestedVersion === '--check') {
	checkVersions(packageJson, packageLock, manifest, versions, changelog);
	console.log(`版本一致性检查通过：${packageJson.version}`);
} else {
	if (!requestedVersion || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?$/.test(requestedVersion)) {
		throw new Error('用法：npm run version:set -- <semver>');
	}
	packageJson.version = requestedVersion;
	packageLock.version = requestedVersion;
	packageLock.packages[''].version = requestedVersion;
	manifest.version = requestedVersion;
	versions[requestedVersion] = manifest.minAppVersion;
	await Promise.all([
		writeJson(packagePath, packageJson),
		writeJson(lockPath, packageLock),
		writeJson(manifestPath, manifest),
		writeJson(versionsPath, versions),
	]);
	console.log(`版本已更新为 ${requestedVersion}，请同步维护 CHANGELOG.md。`);
}

function checkVersions(packageJson, packageLock, manifest, versions, changelog) {
	const expected = packageJson.version;
	const actual = {
		'package-lock.json': packageLock.version,
		'package-lock.json packages[""]': packageLock.packages?.['']?.version,
		'manifest.json': manifest.version,
	};
	for (const [source, version] of Object.entries(actual)) {
		if (version !== expected) throw new Error(`${source} 的版本 ${version} 与 package.json 的 ${expected} 不一致`);
	}
	if (versions[expected] !== manifest.minAppVersion) {
		throw new Error(`versions.json 未记录 ${expected} 对应的最低 Obsidian 版本 ${manifest.minAppVersion}`);
	}
	const escapedVersion = expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	if (!new RegExp(`^## ${escapedVersion}(?:[（(\\s]|$)`, 'm').test(changelog)) {
		throw new Error(`CHANGELOG.md 未记录当前版本 ${expected}`);
	}
}

async function readJson(path) {
	return JSON.parse(await readFile(path, 'utf8'));
}

async function writeJson(path, value) {
	await writeFile(path, `${JSON.stringify(value, null, '\t')}\n`, 'utf8');
}
