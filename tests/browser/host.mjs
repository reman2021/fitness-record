// 在空白浏览器上下文中加载生产产物。所有文件、设置和写入事件都保存在内存中。
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import { after, before } from 'node:test';

const { chromium } = createRequire(import.meta.url)('playwright');
const bundle = readFileSync(new URL('../../main.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../styles.css', import.meta.url), 'utf8');
let browser;

before(async () => { browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined }); });
after(async () => { await browser?.close(); });

function mockHost({ phone, dark, font, panel, count, range, initial, duplicate, closed, settings, failSettingsRead }) {
	document.body.className = dark ? 'theme-dark' : 'theme-light';
	const style = document.body.style;
	style.fontSize = font + 'px';
	for (const [key, factor] of Object.entries({ medium: 1, small: .9, smaller: .82, large: 1.15 })) {
		style.setProperty('--font-ui-' + key, font * factor + 'px');
	}
	document.body.innerHTML = '<main><div></div><div class="view-content"></div></main>';
	document.querySelector('main').style.width = panel + 'px';
	Object.assign(HTMLElement.prototype, {
		empty() { this.replaceChildren(); },
		setText(x) { this.textContent = x; },
		addClass(...a) { this.classList.add(...a); },
		removeClass(...a) { this.classList.remove(...a); },
		toggleClass(n, b) { this.classList.toggle(n, b); },
		hasClass(n) { return this.classList.contains(n); },
		createEl(name, o = {}) {
			if (typeof o === 'string') o = { cls: o };
			const el = document.createElement(name);
			this.append(el);
			if (o.cls) el.className = o.cls;
			if (o.text != null) el.textContent = o.text;
			if (o.value != null) el.value = o.value;
			for (const [k, v] of Object.entries(o.attr || {})) el.setAttribute(k, v);
			return el;
		},
		createDiv(o) { return this.createEl('div', o); },
		createSpan(o) { return this.createEl('span', o); },
	});
	const notices = [], commands = [], dialogs = [], writes = [], listeners = new Set();
	const fileEvents = new Map();
	const observing = new Set();
	for (const key of ['ResizeObserver', 'MutationObserver']) {
		const Original = window[key];
		window[key] = class extends Original {
			observe(...args) { observing.add(this); return super.observe(...args); }
			disconnect() { observing.delete(this); return super.disconnect(); }
		};
	}
	window.resources = () => [observing.size, [...fileEvents.values()].reduce((sum, handlers) => sum + handlers.size, 0)];
	class TFile {
		constructor(path, source) { this.path = path; this.stat = { mtime: 1 }; this.source = source; }
	}
	class ItemView {
		constructor(leaf) { this.app = leaf.app; this.leaf = leaf; this.containerEl = document.querySelector('main'); this.disposers = []; }
		register(fn) { this.disposers.push(fn); }
		registerEvent(dispose) { this.register(dispose); }
		async dispose() { await this.onClose(); for (const fn of this.disposers.splice(0)) fn(); }
	}
	class Plugin {
		constructor(app) { this.app = app; this.manifest = { id: 'fitness-record' }; }
		registerView(k, factory) { this.factory = factory; }
		addSettingTab(tab) { this.settingsPage = tab; }
		addRibbonIcon(icon, title, onClick) { this.ribbon = onClick; }
		addCommand(c) { commands.push(c); }
		async loadData() {
			if (failSettingsRead) throw new Error('模拟设置读取失败');
			return settings;
		}
		async saveData(data) {
			if (window.failSettings) throw new Error('设置写入失败');
			this.saved = { ...data };
		}
	}
	class PluginSettingTab {
		constructor(app) { this.app = app; this.containerEl = document.createElement('div'); }
	}
	class Setting {
		constructor(parent) { this.el = parent.createDiv(); this.descEl = this.el.createDiv({ cls: 'setting-item-description' }); }
		setName(t) { this.el.createDiv({ text: t }); return this; }
		setDesc(t) { this.descEl.setText(t); return this; }
		addText(f) {
			const inputEl = this.el.createEl('input');
			f({ inputEl, getValue: () => inputEl.value, setPlaceholder(x) { inputEl.placeholder = x; return this; },
				setValue(x) { inputEl.value = x; return this; }, onChange(fn) { inputEl.oninput = () => fn(inputEl.value); return this; } });
			return this;
		}
		addButton(f) {
			const buttonEl = this.el.createEl('button');
			f({ buttonEl, setButtonText(s) { buttonEl.textContent = s; return this; }, onClick(fn) { buttonEl.onclick = fn; return this; } });
			return this;
		}
		addToggle(f) {
			const input = this.el.createEl('input', { attr: { type: 'checkbox' } });
			f({ setValue(x) { input.checked = x; return this; }, onChange(fn) { input.onchange = () => fn(input.checked); } });
			return this;
		}
	}
	class Notice { constructor(msg) { notices.push(msg); } }
	// 原生宿主先分发当前快捷键作用域，再到 DOM。模拟这个顺序以检出 Esc 误关。
	const scopes = [];
	class Scope {
		register(modifiers, key, callback) { if (key === 'Escape') this.escape = callback; }
	}
	const keymap = {
		pushScope(scope) { scopes.push(scope); },
		popScope(scope) {
			const at = scopes.lastIndexOf(scope);
			if (at >= 0) scopes.splice(at, 1);
		},
	};
	window.scopeCount = () => scopes.length;
	window.addEventListener('keydown', event => {
		if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
		if (scopes.at(-1)?.escape?.(event) === false) event.preventDefault();
	}, true);
	class Modal {
		constructor(app) {
			this.app = app;
			this.scope = new Scope();
			this.containerEl = document.createElement('div');
			this.containerEl.className = 'modal-container';
			this.modalEl = this.containerEl.createDiv({ cls: 'modal' });
			this.titleEl = this.modalEl.createDiv({ cls: 'modal-title' });
			this.contentEl = this.modalEl.createDiv({ cls: 'modal-content' });
			this.scope.register([], 'Escape', () => { this.close(); return false; });
			this.containerEl.addEventListener('click', e => { if (e.target === this.containerEl) this.close(); });
		}
		open() {
			this.opener = document.activeElement;
			this.shouldRestoreSelection = true;
			document.body.append(this.containerEl);
			dialogs.push(this);
			keymap.pushScope(this.scope);
			this.onOpen();
		}
		close() {
			if (!this.containerEl.isConnected) return;
			keymap.popScope(this.scope);
			this.containerEl.remove();
			dialogs.splice(dialogs.indexOf(this), 1);
			this.onClose?.();
			if (this.shouldRestoreSelection && this.opener?.isConnected) this.opener.focus({ preventScroll: true });
		}
	}
	class Menu {
		constructor() { this.items = []; window.menu = this; }
		addItem(f) {
			const item = { setTitle(t) { this.title = t; return this; }, setIcon() { return this; }, setWarning() { return this; },
				setDisabled() { return this; }, onClick(fn) { this.fire = fn; return this; } };
			f(item);
			this.items.push(item);
			return this;
		}
		addSeparator() {}
		onHide(f) { this.done = f; }
		hide() { this.done?.(); }
		showAtPosition() {}
		showAtMouseEvent() {}
	}
	const obs = { TFile, ItemView, Plugin, PluginSettingTab, Setting, Notice, Modal, Menu, Scope, Platform: { isMobile: phone },
		normalizePath: x => x, setIcon(el, icon) {
			el.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" d="M3 12H21 M12 3V21"/></svg>';
			el.firstElementChild.dataset.icon = icon;
		} };
	const date = n => {
		const d = new Date();
		d.setDate(d.getDate() - n);
		return [d.getFullYear(), ('0' + (d.getMonth() + 1)).slice(-2), ('0' + d.getDate()).slice(-2)].join('-');
	};
	const block = obj => '\x60\x60\x60fitness-record\n' + JSON.stringify(obj) + '\n\x60\x60\x60';
	const seed = { schemaVersion: 3, ui: { heatmapDays: range }, records: Array.from({ length: count }, (_, i) => ({
		id: 'r' + i, cells: { date: date(i), weather: ['晴天', '雨天', '多云'][i % 3], sleepHours: 7 + i % 3 * .5,
			rating: i % 5 + 1, weight: (658 + i % 5) / 10, notes: i % 3 === 0 ? '训练后拉伸十分钟。' : '', section: '胸',
			actions: [{ actionId: 'bench-press', action: '卧推', sets: 4, reps: 8, weight: 67.5 },
				duplicate ? { actionId: 'bench-press', action: '卧推', sets: 2, weight: 50 }
					: { actionId: 'push-up', action: '俯卧撑', sets: 3, reps: 12 }] },
	})) };
	const file = new TFile('fitness-record.md', initial ?? block(seed));
	const files = new Map([[file.path, file]]);
	const external = source => {
		file.source = source;
		file.stat.mtime++;
		for (const listener of listeners) listener(file);
	};
	const vault = {
		configDir: '.obsidian',
		adapter: { exists: async () => false },
		on(event, fn) {
			const handlers = event === 'modify' ? listeners : (fileEvents.get(event) ?? new Set());
			fileEvents.set(event, handlers);
			handlers.add(fn);
			return () => handlers.delete(fn);
		},
		emit(event, ...args) { for (const fn of fileEvents.get(event) ?? []) fn(...args); },
		getAbstractFileByPath: path => files.get(path),
		getFolderByPath: () => null,
		read: async target => target.source,
		async create(path, source) {
			if (files.has(path)) throw new Error('文件已存在');
			const next = new TFile(path, source);
			files.set(path, next);
			return next;
		},
		async process(target, change) {
			if (window.delaySave) await new Promise(resolve => { window.finishSave = resolve; });
			const next = change(target.source);
			if (window.fail) throw new Error('模拟写入失败');
			writes.push({ path: target.path, text: next });
			target.source = next;
			target.stat.mtime++;
			for (const listener of listeners) listener(target);
			return next;
		},
	};
	const app = { vault, keymap, workspace: {
		onLayoutReady(callback) { this.ready = callback; }, async revealLeaf() {}, getLeavesOfType() { return window.view ? [view.leaf] : []; }, setActiveLeaf() {},
		getLeaf() { return { app, async setViewState() { window.view = this.view = plug.factory(this); await view.onOpen(); } }; },
	} };
	Object.assign(window, {
		require: () => obs, module: { exports: {} }, notices, commands, dialogs, writes, app, vault, file, files, seed, block, external, date,
		hostStart: async () => {
			observing.clear();
			window.plug = new module.exports.default(app);
			await plug.onload();
			if (!closed) await plug.openFitnessView();
		},
	});
}

const hostStyle = `
* { box-sizing: border-box }
body { margin:0; font-family:var(--font-interface); color:var(--text-normal); --font-interface:"Microsoft Yahei",sans-serif;
	--background-primary:#fff; --background-secondary:#f6f6f6; --background-modifier-border:#dedede;
	--background-modifier-hover:#ddd; --text-normal:#222; --text-muted:#666; --text-faint:#888;
	--text-accent:#7552da; --interactive-accent:#7552da; --text-on-accent:white; --text-error:#b63232; --text-warning:#d99b00 }
body.theme-dark { color-scheme:dark; --background-primary:#1e1e1e; --background-secondary:#252525; --background-modifier-border:#3a3a3a;
	--background-modifier-hover:#3e3e3e; --text-normal:#ddd; --text-muted:#aaa; --text-faint:#888;
	--interactive-accent:#8866df; --text-accent:#a68af9; --text-error:#ed6565 }
main { height:100vh; background:var(--background-primary) }
.modal-container { position:fixed; z-index:1000; inset:0; display:flex; align-items:center; justify-content:center; background:#0005 }
.modal { display:flex; flex-direction:column; max-width:100%; padding:1.25em; background:var(--background-primary); border-radius:8px }
.modal-title { font-size:1.2em; font-weight:600; margin-bottom:.7em }
input,select,textarea,button { font:inherit; background:var(--background-primary); color:var(--text-normal);
	border:1px solid var(--background-modifier-border); border-radius:4px; padding:0 .65em; height:2em }
button { display:inline-flex; align-items:center; justify-content:center; white-space:nowrap }
select { appearance:none }
button.mod-cta { color:white; background:var(--interactive-accent) }
button.mod-warning { color:white; background:var(--text-error) }`;

export async function open(t, { w = 1370, h = 850, dark = false, font = 16, phone = false, panel = w,
	count = 8, range = 7, initial, duplicate = false, closed = false, settings = {}, failSettingsRead = false } = {}) {
	const page = await browser.newPage({ viewport: { width: w, height: h }, hasTouch: phone, isMobile: phone,
		locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
	page.setDefaultTimeout(4500);
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	t.after(async () => {
		await page.close();
		assert.deepEqual(errors, []);
	});
	await page.route('**/*', r => r.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><meta name="viewport" content="width=device-width,initial-scale=1"><body></body>' }));
	await page.goto('https://fitness-test.invalid');
	await page.evaluate(mockHost, { dark, font, phone, panel, count, range, initial, duplicate, closed, settings, failSettingsRead });
	await page.addStyleTag({ content: hostStyle + css });
	// 在插件启动前初始化测试驱动自身的观察器，资源检查只统计插件创建的实例。
	await page.locator('main').evaluate(el => el.tagName);
	await page.addScriptTag({ content: bundle });
	await page.evaluate(() => hostStart());
	return page;
}

export async function recordMenu(page, index = 0) {
	await page.locator('.fr-record-content').nth(index).press('Shift+F10');
	return page.evaluate(() => menu.items.map(item => item.title));
}

export async function choose(page, title) {
	await page.evaluate(name => {
		const item = menu.items.find(action => action.title === name);
		menu.hide();
		item.fire();
	}, title);
}
