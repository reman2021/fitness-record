import { normalizePath, Notice, Plugin, type App } from 'obsidian';
import { checkDataFile, type InvalidDataFileError } from './data';
import { FitnessSettingTab, readFitnessSettings } from './settings';
import { DEFAULT_SETTINGS, type FitnessSettings } from './types';
import { FITNESS_VIEW_TYPE, FitnessView } from './view';

// 插件重载会重新执行模块。同一 App 的新实例须等旧设置落盘后再决定使用哪个数据文件。
const queueKey = Symbol.for('fitness-record.settings-queue');
function pendingSettings(host: Window & { [queueKey]?: WeakMap<App, Promise<void>> } = window) {
	return host[queueKey] ??= new WeakMap<App, Promise<void>>();
}

export default class FitnessRecordPlugin extends Plugin {
	settings: FitnessSettings = { ...DEFAULT_SETTINGS, dataFile: '' };
	settingsError?: Error;
	pathError?: InvalidDataFileError;
	private settingsTab?: FitnessSettingTab;
	private readingSettings?: Promise<void>;
	private unloaded = false;
	private settingsQueue = Promise.resolve();
	private switchingFile = false;
	private opening?: Promise<boolean>;

	get isUnloaded(): boolean {
		return this.unloaded;
	}

	async waitForFileSwitch() {
		if (this.switchingFile) await this.settingsQueue;
	}

	async onload(): Promise<void> {
		this.unloaded = false;
		await pendingSettings().get(this.app);
		if (this.unloaded) return;
		await this.loadSettings();
		if (this.unloaded) return;

		this.registerView(FITNESS_VIEW_TYPE, (leaf) => new FitnessView(leaf, this));

		this.addRibbonIcon('dumbbell', '打开健身记录', () => {
			void this.openFitnessView();
		});

		this.addCommand({
			id: 'open-fitness-record',
			name: '打开健身记录',
			callback: () => {
				void this.openFitnessView();
			},
		});

		this.addCommand({
			id: 'add-workout-row',
			name: '新增健身记录',
			callback: async () => {
				if (!await this.openFitnessView() || this.unloaded) return;
				try {
					await this.getFirstFitnessView()?.addRecord();
				} catch {
					new Notice('无法新增健身记录，请检查视图和数据文件。');
				}
			},
		});

		this.settingsTab = new FitnessSettingTab(this.app, this);
		this.addSettingTab(this.settingsTab);

		this.app.workspace.onLayoutReady(() => {
			if (this.settings.openOnStartup) void this.openFitnessView();
		});
	}

	onunload(): void {
		this.unloaded = true;
		this.settingsTab?.hide();
	}

	async loadSettings(): Promise<void> {
		let saved: unknown;
		try {
			saved = await this.loadData();
			// 宿主解析损坏的 data.json 时也可能返回空值，只有确认文件不存在才能按首次使用建档。
			if (saved == null && !this.unloaded) {
				const { vault } = this.app;
				const { dir, id } = this.manifest;
				const folder = dir || (vault.configDir && id && `${vault.configDir}/plugins/${id}`);
				if (!folder || await vault.adapter.exists(normalizePath(`${folder}/data.json`)) !== false) {
					throw new Error('无法确认设置文件不存在。');
				}
			}
		} catch {
			if (this.unloaded) return;
			this.settingsError = new Error('无法读取健身记录设置，请检查配置文件后重试。');
			new Notice(this.settingsError.message);
			return;
		}
		if (this.unloaded) return;
		const { settings, pathError, warnings } = readFitnessSettings(saved);
		this.settingsError = undefined;
		this.settings = settings;
		this.pathError = pathError;
		if (warnings.length) new Notice(`健身记录设置中的${warnings.join('、')}无效，已使用默认值。`);
		if (pathError) new Notice(pathError.message);
	}

	retrySettings(): Promise<void> {
		if (this.readingSettings) return this.readingSettings;
		if (!this.settingsError || this.unloaded) return Promise.resolve();
		this.readingSettings = this.loadSettings().then(async () => {
			if (this.settingsError || this.unloaded) return;
			this.settingsTab?.refreshAfterRecovery();
			this.updateViewTitles();
			await Promise.all(this.app.workspace.getLeavesOfType(FITNESS_VIEW_TYPE).map(({ view }) =>
				view instanceof FitnessView ? view.refresh() : undefined));
		}).finally(() => { this.readingSettings = undefined; });
		return this.readingSettings;
	}

	saveSettings(changes: Partial<FitnessSettings>): Promise<void> {
		// 读失败不同于首次使用。取得原设置前，即使只改一个字段也会丢失其他配置。
		if (this.unloaded) return Promise.reject(new Error('插件已卸载，无法保存设置。'));
		if (this.settingsError) return Promise.reject(this.settingsError);
		const save = async () => {
			// 未修复之前不能把用于显示的空路径写回，否则下次启动会在默认位置建档。
			if (this.pathError && changes.dataFile === undefined) throw this.pathError;
			const next = { ...this.settings, ...changes };
			if ((Object.keys(changes) as Array<keyof FitnessSettings>).every(key => next[key] === this.settings[key])) return;
			const switchFile = this.settings.dataFile !== next.dataFile;
			const views: FitnessView[] = [];
			if (switchFile) {
				await checkDataFile(this.app.vault, next.dataFile);
				for (const { view } of this.app.workspace.getLeavesOfType(FITNESS_VIEW_TYPE)) {
					if (!(view instanceof FitnessView)) continue;
					if (!view.canSwitchFile()) throw new Error('请先完成当前编辑、保存或外部冲突处理。');
					views.push(view);
				}
				// 检查旧视图和提交设置之间不能再打开编辑器或排入界面写入。
				this.switchingFile = true;
				for (const view of views) view.setSwitchingFile(true);
			}
			try {
				await this.saveData(next);
				this.settings = next;
				this.pathError = undefined;
			} finally {
				this.switchingFile = false;
				for (const view of views) view.setSwitchingFile(false);
			}
			if (this.unloaded) return;
			if (switchFile) await Promise.all(views.map(view => view.refresh()));
			if (changes.viewTitle !== undefined) this.updateViewTitles();
		};
		const result = this.settingsQueue.then(save);
		// 原始结果交还发起者处理，后续操作只需等待队列释放。
		const pending = pendingSettings();
		const release = () => {
			if (pending.get(this.app) === settled) pending.delete(this.app);
		};
		const settled = result.then(release, release);
		this.settingsQueue = settled;
		pending.set(this.app, settled);
		return result;
	}

	openFitnessView(): Promise<boolean> {
		if (this.unloaded) return Promise.resolve(false);
		if (this.opening) return this.opening;
		this.opening = this.activateView().catch(() => {
			if (!this.unloaded) new Notice('无法打开健身记录，请检查视图和数据文件。');
			return false;
		}).finally(() => { this.opening = undefined; });
		return this.opening;
	}

	private async activateView(): Promise<boolean> {
		await this.waitForFileSwitch();
		if (this.unloaded) return false;
		const [existing] = this.app.workspace.getLeavesOfType(FITNESS_VIEW_TYPE);
		const leaf = existing ?? this.app.workspace.getLeaf('tab');
		if (existing) await this.app.workspace.revealLeaf(leaf);
		else await leaf.setViewState({ type: FITNESS_VIEW_TYPE, active: true });
		if (this.unloaded) return false;
		this.app.workspace.setActiveLeaf(leaf, { focus: true });
		return true;
	}

	updateViewTitles(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(FITNESS_VIEW_TYPE)) {
			if (leaf.view instanceof FitnessView) leaf.view.updateTitle();
		}
	}

	private getFirstFitnessView(): FitnessView | null {
		const leaf = this.app.workspace.getLeavesOfType(FITNESS_VIEW_TYPE)[0];
		return leaf?.view instanceof FitnessView ? leaf.view : null;
	}
}
