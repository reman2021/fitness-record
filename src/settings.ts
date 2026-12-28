import { App, Notice, PluginSettingTab, Setting } from 'obsidian';
import { checkDataFile, dataFilePath, InvalidDataFileError } from './data';
import type FitnessRecordPlugin from './main';
import { DEFAULT_SETTINGS, type FitnessSettings } from './types';

export function readFitnessSettings(saved: unknown): { settings: FitnessSettings; pathError?: InvalidDataFileError; warnings: string[] } {
	const settings = { ...DEFAULT_SETTINGS };
	const warnings: string[] = [];
	if (saved == null) return { settings, warnings };
	let pathError: InvalidDataFileError | undefined;
	const invalidPath = () => {
		settings.dataFile = '';
		pathError = new InvalidDataFileError('数据文件路径无效，请在健身记录设置中重新指定。');
	};
	if (typeof saved !== 'object' || Array.isArray(saved)) {
		invalidPath();
	} else {
		if ('dataFile' in saved) {
			if (typeof saved.dataFile !== 'string') invalidPath();
			else {
				try {
					settings.dataFile = dataFilePath(saved.dataFile);
				} catch (error) {
					if (!(error instanceof InvalidDataFileError)) throw error;
					settings.dataFile = saved.dataFile;
					pathError = error;
				}
			}
		}
		if ('viewTitle' in saved) {
			if (typeof saved.viewTitle === 'string' && saved.viewTitle.trim()) settings.viewTitle = saved.viewTitle.trim();
			else warnings.push('视图标题');
		}
		if ('openOnStartup' in saved) {
			if (typeof saved.openOnStartup === 'boolean') settings.openOnStartup = saved.openOnStartup;
			else warnings.push('启动时打开');
		}
	}
	return { settings, pathError, warnings };
}

let settingErrorId = 0;

export class FitnessSettingTab extends PluginSettingTab {
	private cleanup: Array<() => void> = [];
	private showingReadError = false;
	private syncVisible: Partial<Record<keyof FitnessSettings, () => void>> = {};

	constructor(app: App, private plugin: FitnessRecordPlugin) {
		super(app, plugin);
	}

	hide(): void {
		this.showingReadError = false;
		this.syncVisible = {};
		for (const dispose of this.cleanup.splice(0)) dispose();
	}

	refreshAfterRecovery(): void {
		if (this.showingReadError && this.containerEl.isConnected) this.display();
	}

	display(): void {
		this.hide();
		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass('fr-settings');
		containerEl.createEl('h2', { text: '健身记录设置' });
		if (this.plugin.settingsError) {
			this.showingReadError = true;
			new Setting(containerEl).setName('已暂停写入').setDesc(this.plugin.settingsError.message)
				.addButton(button => button.setButtonText('重新读取设置').onClick(() => this.plugin.retrySettings()));
			return;
		}
		let hidden = false;
		this.cleanup.push(() => { hidden = true; });
		const textSetting = (key: 'dataFile' | 'viewTitle', name: string, desc: string) => {
			const setting = new Setting(containerEl).setName(name).setDesc(desc);
			setting.addText(text => {
				const field = text.inputEl;
				const win = field.ownerDocument.defaultView ?? window;
				field.setAttribute('aria-label', name);
				text.setPlaceholder(DEFAULT_SETTINGS[key]).setValue(this.plugin.settings[key]);
				let generation = 0;
				let timer: number | undefined;
				let composing = false;
				let dirty = false;
				let pending: { token: number; raw: string } | undefined;
				let fieldError: HTMLElement | undefined;
				let retry: HTMLButtonElement;
				// 公共 showFieldError 会主动聚焦。失焦和延迟失败只在原设置项内提示。
				const showError = (message: string) => {
					if (!fieldError) {
						fieldError = field.ownerDocument.createElement('div');
						fieldError.className = 'setting-item-description rm-field-error';
						fieldError.id = 'fr-setting-error-' + ++settingErrorId;
						fieldError.setAttribute('role', 'alert');
						setting.descEl.after(fieldError);
						field.setAttribute('aria-invalid', 'true');
						field.setAttribute('aria-errormessage', fieldError.id);
					}
					fieldError.setText(message);
				};
				const clearError = () => {
					retry.hidden = true;
					if (!fieldError) return;
					fieldError.remove();
					fieldError = undefined;
					field.removeAttribute('aria-invalid');
					field.removeAttribute('aria-errormessage');
				};
				const preview = async () => {
					const token = ++generation;
					try {
						const status = await checkDataFile(this.app.vault, field.value);
						if (token === generation) setting.setDesc(desc + ' ' + status + '。');
					} catch (error) {
						if (token === generation) setting.setDesc(error instanceof Error ? error.message : desc);
					}
				};
				const commit = async () => {
					// 失焦可能早于 compositionend，不能把拼音候选写成标题或新文件路径。
					if (!dirty || composing || pending?.token === generation) return;
					if (timer !== undefined) win.clearTimeout(timer);
					const raw = field.value;
					// 相同文本可能已重新输入。只有这次提交仍对应当前输入时才更新提示。
					const submission = { token: ++generation, raw };
					pending = submission;
					try {
						const value = key === 'dataFile' ? dataFilePath(raw) : raw.trim() || DEFAULT_SETTINGS.viewTitle;
						await this.plugin.saveSettings({ [key]: value });
						if (hidden) return this.syncVisible[key]?.();
						if (submission.token !== generation || field.value !== raw) return;
						dirty = false;
						clearError();
						if (field !== field.ownerDocument.activeElement || key === 'dataFile') text.setValue(value);
						if (key === 'dataFile') await preview();
					} catch (error) {
						if (pending !== submission) return;
						if (hidden || !field.isConnected) {
							new Notice(`健身记录的${name}保存失败，请检查设置后重试。`);
						} else if (submission.token === generation && field.value === raw) {
							const message = error instanceof Error ? error.message : '保存失败，请重试。';
							setting.setDesc(desc);
							retry.hidden = error instanceof InvalidDataFileError;
							showError(message);
						}
					} finally {
						if (pending === submission) pending = undefined;
					}
				};
				setting.addButton(button => {
					retry = button.buttonEl;
					retry.addClass('fr-setting-retry');
					retry.hidden = true;
					button.setButtonText('重试').onClick(() => void commit());
				});
				const input = (event?: Event) => {
					dirty = true;
					clearError();
					if ((event as InputEvent | undefined)?.isComposing) composing = true;
					generation++;
					if (timer !== undefined) win.clearTimeout(timer);
					if (composing) return;
					timer = win.setTimeout(key === 'dataFile' ? preview : commit, 180);
				};
				const startComposition = () => {
					composing = true;
					if (timer !== undefined) win.clearTimeout(timer);
				};
				const endComposition = () => {
					composing = false;
					input();
				};
				const blur = () => {
					// 重新输入会清除错误。原值只接受 Enter 或重试按钮主动提交。
					if (fieldError || composing || pending?.token === generation) return;
					if (key === 'viewTitle') {
						if (dirty) void commit();
						else text.setValue(this.plugin.settings.viewTitle);
						return;
					}
					if (!pending && field.value === this.plugin.settings.dataFile) return;
					// 宿主可先让路径框失焦，再把已处理的 Esc 送到输入框。等本次按键结束再提交。
					if (timer !== undefined) win.clearTimeout(timer);
					timer = win.setTimeout(() => {
						if (field.isConnected) void commit();
					}, 0);
				};
				const restorePath = () => {
					if (this.plugin.pathError) {
						generation++;
						setting.setDesc(desc);
						showError(this.plugin.pathError.message);
					} else void preview();
				};
				const keydown = (event: KeyboardEvent) => {
					// 首尾按键可能只保留输入法的 229 键码。
					if (event.isComposing || composing || event.keyCode === 229) return;
					if (event.key === 'Enter') {
						event.preventDefault();
						if (event.repeat) return;
						if (key === 'dataFile' || fieldError) void commit();
						else field.blur();
					} else if (event.key === 'Escape' && key === 'dataFile' && pending?.token !== generation
						&& (fieldError || pending || field.value !== this.plugin.settings.dataFile)) {
						event.preventDefault();
						event.stopPropagation();
						if (timer !== undefined) win.clearTimeout(timer);
						clearError();
						if (pending) {
							// 仅撤销尚未提交的输入，之前明确提交的请求仍需显示成功或失败。
							pending.token = ++generation;
							text.setValue(pending.raw);
							setting.setDesc(desc);
							return;
						}
						dirty = false;
						text.setValue(this.plugin.settings.dataFile);
						restorePath();
					}
				};
				// 旧页的写入可能在重开设置后才完成，不能替换新草稿或把未编辑的旧值再次写回。
				this.syncVisible[key] = () => {
					if (dirty || composing || pending) return;
					text.setValue(this.plugin.settings[key]);
					if (key === 'dataFile') {
						clearError();
						restorePath();
					}
				};
				if (key === 'dataFile') restorePath();
				field.addEventListener('compositionstart', startComposition);
				field.addEventListener('compositionend', endComposition);
				field.addEventListener('input', input);
				field.addEventListener('blur', blur);
				field.addEventListener('keydown', keydown);
				this.cleanup.push(() => {
					if (timer !== undefined) win.clearTimeout(timer);
					if (key === 'viewTitle' && dirty && !fieldError) void commit();
					generation++;
					field.removeEventListener('input', input);
					field.removeEventListener('compositionstart', startComposition);
					field.removeEventListener('compositionend', endComposition);
					field.removeEventListener('blur', blur);
					field.removeEventListener('keydown', keydown);
					clearError();
				});
			});
		};
		textSetting('dataFile', '数据文件', '库内的 Markdown 文件路径。');
		textSetting('viewTitle', '视图标题', '健身记录标签页显示名称。');

		const startup = new Setting(containerEl).setName('启动时打开').setDesc('打开 Vault 时自动打开健身记录视图。');
		startup.addToggle(toggle => {
			let generation = 0;
			this.syncVisible.openOnStartup = () => {
				if (!generation) toggle.setValue(this.plugin.settings.openOnStartup);
			};
			toggle.setValue(this.plugin.settings.openOnStartup).onChange(async value => {
				const token = ++generation;
				try {
					await this.plugin.saveSettings({ openOnStartup: value });
					if (hidden) this.syncVisible.openOnStartup?.();
					else if (token === generation) startup.setDesc('打开 Vault 时自动打开健身记录视图。');
				} catch (error) {
					if (token !== generation) return;
					if (hidden || !containerEl.isConnected) {
						new Notice('健身记录的启动选项保存失败，请检查设置后重试。');
						return;
					}
					toggle.setValue(this.plugin.settings.openOnStartup);
					startup.setDesc(error instanceof InvalidDataFileError ? error.message : '设置保存失败，请重试。');
				}
			});
		});
	}
}
