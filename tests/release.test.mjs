import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { releaseNotes, checkCI, checkMetadata } from '../scripts/release.mjs';

const tag = '1.12.0';
const pkg = { name: 'fitness-record', version: tag };
const data = {
	pkg, manifest: { id: pkg.name, name: '测试', author: '示例', description: '测试插件', isDesktopOnly: false, version: tag, minAppVersion: '1.8.7' },
	lock: { ...pkg, packages: { '': { ...pkg } } },
	versions: { '1.9.0': '1.7.0', [tag]: '1.8.7', '2.0.0': '2.0.0' },
	changelog: '# 变更\r\n## 未发布\r\n\r\n## 1.12.0（2024-02-29）\r\n- 改进\r\n## 1.2.0\r\n- 历史',
};

test('仅接受匹配的稳定标签、元数据和最低版本映射', () => {
	assert.equal(releaseNotes(tag, data), '- 改进');
	for (const wrong of [undefined, 'v1.12.0', '1.12.1', '01.12.0', '1.12.0-beta', '1.12.0+test']) {
		assert.throws(() => releaseNotes(wrong, data), /标签/);
	}
	for (const item of ['manifest', 'pkg', 'lock', 'root']) {
		const copy = structuredClone(data);
		(item === 'root' ? copy.lock.packages[''] : copy[item]).version = '1.1.0';
		assert.throws(() => releaseNotes(tag, copy));
	}
	for (const versions of [{}, { [tag]: '1.7.0' }]) {
		assert.throws(() => releaseNotes(tag, { ...data, versions }), /映射/);
	}
});

test('版本映射一致时仍拒绝已知无法安全保存的宿主下限', () => {
	for (const minAppVersion of ['0.16.3', '1.0.0']) {
		const manifest = { ...data.manifest, minAppVersion };
		assert.throws(() => releaseNotes(tag, { ...data, manifest, versions: { [tag]: minAppVersion } }), /安全写入/);
	}
});

test('防止将未发布、历史、重复或空白说明用于草稿', () => {
	for (const changelog of ['', '## 未发布\n新内容\n## 1.12.0\n历史', '## 1.12.0\n',
		'## 1.12.00\n内容', '## 1.12.0\nA\n## 1.12.0\nB', '## 1.13.0\nB\n## 1.12.0\nA']) {
		assert.throws(() => releaseNotes(tag, { ...data, changelog }));
	}
});

test('只认同提交、同工作流、主分支的成功推送检查', () => {
	const run = { head_sha: 'abc', head_branch: 'main', event: 'push', path: '.github/workflows/ci.yml',
		status: 'completed', conclusion: 'success' };
	checkCI({ workflow_runs: [run] }, 'abc');
	assert.throws(() => checkCI({ workflow_runs: [] }, 'abc'));
	for (const patch of [{ head_sha: 'old' }, { event: 'workflow_dispatch' }, { head_branch: 'dev' },
		{ path: 'other.yml' }, { status: 'queued' }, { conclusion: 'failure' }]) {
		assert.throws(() => checkCI({ workflow_runs: [{ ...run, ...patch }, run] }, 'abc'));
	}
});

test('发布仅由数字标签触发，核对跟踪文件与差异后只创建草稿', () => {
	const workflow = parse(readFileSync('.github/workflows/release.yml', 'utf8'));
	assert.deepEqual(workflow.on, { push: { tags: ['[0-9]+.[0-9]+.[0-9]+'] } });
	assert.equal(workflow.jobs.release.if, 'github.event.created && !github.event.deleted');
	const steps = workflow.jobs.release.steps;
	const commands = steps.map(s => s.run ?? '').join('\n');
	let last = -1;
	for (const text of ['node scripts/release.mjs "$GITHUB_REF_NAME"', 'head_sha=$sha', 'node scripts/release.mjs --ci "$sha"',
		'npm ci', 'npm test', 'npm run build', 'git ls-files --error-unmatch -- main.js manifest.json styles.css',
		'git diff --exit-code HEAD -- main.js manifest.json styles.css', 'gh release create']) {
		assert.ok(commands.indexOf(text) > last, text);
		last = commands.indexOf(text);
	}
	assert.ok(steps.at(-1).run.includes('commits/$GITHUB_REF'));
	assert.ok(steps.at(-1).run.includes('test "$remote" = "$(git rev-parse HEAD)"'));
	assert.match(steps.at(-1).run, /--verify-tag --draft/);
	assert.match(steps.at(-1).run, /main\.js manifest\.json styles\.css/);
});

test('日常检查核对实际清单、锁文件和兼容映射', () => {
	const json = name => JSON.parse(readFileSync(name + '.json', 'utf8'));
	checkMetadata({ manifest: json('manifest'), versions: json('versions'), pkg: json('package'), lock: json('package-lock') });
	for (const patch of [{ name: '' }, { author: null }, { description: ' ' }, { isDesktopOnly: 'false' }]) {
		assert.throws(() => checkMetadata({ ...data, manifest: { ...data.manifest, ...patch } }));
	}
});

test('拒绝草稿标题、无效日期、较新历史版本、错位的未发布节及空说明', () => {
	for (const changelog of ['## 1.12.0 草稿\n内容', '## 1.12.0（2026-02-29）\n内容',
		'## 1.12.0（未定）\n内容', '## 1.12.0\n说明\n## 未发布\n其他', '## 未发布\n## 未发布\n## 1.12.0\n内容',
		'## 1.12.0\n说明\n## 1.13.0\n其他', '## 1.12.0\n### 新增\n<!-- 待填 -->']) {
		assert.throws(() => releaseNotes(tag, { ...data, changelog }), undefined, changelog);
	}
	assert.equal(releaseNotes(tag, { ...data, changelog: '## 1.12.0\n### 修改\n- 条目' }), '### 修改\n- 条目');
});

test('拒绝重复、降版及历史映射冲突，保留预发布到正式版的升级路径', t => {
	const cwd = mkdtempSync(join(tmpdir(), 'fitness-versions-'));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const files = ['manifest', 'package', 'package-lock', 'versions'];
	const path = name => join(cwd, name + '.json');
	const read = () => files.map(name => readFileSync(path(name), 'utf8'));
	const run = (...args) => execFileSync(process.execPath, [resolve('scripts/version.mjs'), ...args], { cwd, stdio: 'pipe' });
	const history = { '1.9.0': '1.4.0', [tag]: '1.7.0' };
	[data.manifest, data.pkg, data.lock, history].forEach((value, i) => writeFileSync(path(files[i]), JSON.stringify(value)));
	const before = read();
	for (const value of ['1.9.0', tag, tag + '-beta.1', '1.13.0-beta.01']) assert.throws(() => run(value));
	assert.throws(() => run('1.13.0', 'unexpected'));
	assert.deepEqual(read(), before);
	run('1.13.0-beta.2');
	run('1.13.0-beta.10');
	assert.throws(() => run('1.13.0-beta.3'));
	run('1.13.0');
	assert.deepEqual(JSON.parse(read()[3]), { ...history, '1.13.0-beta.2': '1.8.7', '1.13.0-beta.10': '1.8.7', '1.13.0': '1.8.7' });
	const log = join(cwd, 'CHANGELOG.md');
	writeFileSync(log, '## 1.13.0 草稿\n说明');
	assert.throws(() => run('--check'));
	writeFileSync(log, '## 未发布\n后续功能\n## 1.13.0\n说明');
	run('--check');
});
