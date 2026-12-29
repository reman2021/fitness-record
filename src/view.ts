import { bindActionMenu, closeMenusIn, showActionMenu, type MenuGroups, type MenuAction, createButton, createEmptyState, createList, createSearchInput, createIconButton, createToolbar, createTabs, createSearchSelect, type SearchItem } from '@reman/obsidian-ui';
import { captureModalEscape, confirmDelete, fitPopover, setConflictPending } from './ui';
import { ItemView, Modal, Notice, Platform, setIcon, TFile, WorkspaceLeaf } from 'obsidian';
import { computeMuscleStats, heatScale, inHeatmapRange, METRICS, regionKey, REGIONS, type Metric, type MuscleStat } from './muscle-stats';
import { getHeaderWeight, getLatestWeight } from './body-weight';
import { dailyReading, splitDayRecords, getHeaderSleepHours, isBodyWeight, isRating, isSleepHours, isWeather, WEATHER_ICONS, getRecordDeletion, getRecordName, isNoteOnly } from './daily-record';
import { closestDateIndex, pointDensity, computeDailySeries, computeDateRatios, trendReadingIndex, type TrendMetric } from './chart-utils';
import { assertCurrentFile, DataFileCreationError, dataFilePath, ExternalChangeError, InvalidDataFileError, loadFitnessData, parseDataFile, saveFitnessData, type FitnessFile } from './data';
import { DEFAULT_ACTION_ICON, getActionIconFolder, renderActionIcon } from './icons';
import { formatLocalDate } from './input-utils';
import { ActionLibraryModal, WorkoutRecordModal, type SaveWorkoutPayload } from './modals';
import { decideExternalUpdate } from './sync-utils';
import { recordMatchesSearch } from './record-search';
import { getRecordPage, RECORD_PAGE_SIZE } from './timeline';
import { DEFAULT_HEATMAP_DAYS, HEATMAP_DAY_OPTIONS, MUSCLES, type CellValue, type FitnessAction, type FitnessColumn, type FitnessData, type FitnessRecord, type FitnessSection, type HeatmapDays, type WorkoutEntry } from './types';
import { workoutMetrics, formatWorkoutEntry, getEntrySection, getWorkoutEntryKey, withoutEntry, recordedSets, syncWorkoutEntrySnapshots } from './workout-entry';
import { buildWorkoutHistory, cloneWorkoutEntry, getRecordEntries } from './workout-history';
import type FitnessRecordPlugin from './main';
import bodyBackSvg from '../人体背面.svg';
import bodyFrontSvg from '../人体正面.svg';

export const FITNESS_VIEW_TYPE = 'fitness-record-view';

const DEFAULT_SIDEBAR_WIDTH = 420;
const DETAIL_PAGE_SIZE = 5;
let viewSequence = 0;
type TimelineEntry = WorkoutEntry & { index: number };
type DayGroup = { date: string; records: FitnessRecord[]; all: FitnessRecord[]; sections: FitnessSection[]; compact: boolean };

export class FitnessView extends ItemView {
	private readonly tabPrefix = `fr-stats-${++viewSequence}`;
	private trendMetric: TrendMetric = 'weight';
	private trendDates: Partial<Record<TrendMetric, string>> = {};
	private detailLimit = DETAIL_PAGE_SIZE;
	private lastDetailMuscle = 'pectoralis-major';
	private recordMenuDisposers = new WeakMap<HTMLElement, () => void>();
	private updateTimeline?: (locate?: string) => void;
	private returnFocus?: string;
	private selectedRow?: { recordId: string; index: number; actionId: string; occurrences: number };

	private clearRecordMenus(parent: HTMLElement = this.containerEl): void {
		closeMenusIn(parent);
		for (const more of Array.from(parent.querySelectorAll<HTMLElement>('.fr-record-more'))) {
			this.recordMenuDisposers.get(more)?.();
			this.recordMenuDisposers.delete(more);
		}
	}
	private data: FitnessData | null = null;
	private target: FitnessFile | null = null;
	private readingPath?: string;
	private loadVersion = 0;
	private closed = false;
	private switchingFile = false;
	private uiDirty = false;
	private committing = false;
	private releaseSaveEscape?: () => void;
	private editor?: Modal;
	private overwrite?: { editor: Modal; source: string };
	private saveTimer: number | null = null;
	private saveStatusTimer: number | null = null;
	private saveChain: Promise<void> = Promise.resolve();
	private queuedSaveCount = 0;
	private saveState: 'idle' | 'saving' | 'saved' | 'error' = 'idle';
	private savingStats = false;
	private destroyTimeline?: () => void;
	private visibleRecordLimit = RECORD_PAGE_SIZE;
	private recordSearchTextCache = new WeakMap<FitnessRecord, string>();
	private actionIndex: ActionIndex = new Map();
	private rightPinned = localStorage.getItem('fitness-record-heatmap-pinned') !== 'false';
	private rightSidebarWidth = readStoredSidebarWidth();
	private layoutFontSize = 16;
	private tableFilter = '';
	private actionIconFolder: string;
	private mobileHeatmapOpen = false;
	private lastStatsFocus?: string;
	private statsScrollTop = 0;
	private metric: Metric = 'sets';
	private selectedMuscle = '';
	private muscleLinkCleared = false;
	private pressTimer: number | null = null;
	private stopResize?: () => void;
	private renderSelection?: () => void;
	private disposeStats: Array<() => void> = [];

	private clearStats(): void {
		for (const dispose of this.disposeStats.splice(0).reverse()) dispose();
		this.renderSelection = undefined;
	}
	private compactLayout = false;
	private loadError: Error | null = null;
	private externalConflict = false;
	private fileRevision = 0;
	private externalReloadTimer: number | null = null;

	constructor(leaf: WorkspaceLeaf, private plugin: FitnessRecordPlugin) {
		super(leaf);
		this.actionIconFolder = getActionIconFolder(plugin.manifest.dir, plugin.manifest.id);
	}

	getViewType(): string {
		return FITNESS_VIEW_TYPE;
	}

	getDisplayText(): string {
		return this.plugin.settings.viewTitle || '健身记录';
	}

	getIcon(): string {
		return 'dumbbell';
	}

	async onOpen(): Promise<void> {
		this.closed = false;
		const version = this.loadVersion;
		await this.plugin.waitForFileSwitch();
		if (this.plugin.isUnloaded || this.closed) return;
		const root = this.containerEl.children[1] as HTMLElement;
		root.addClass('fitness-record-view');
		// 命令面板和宿主激活视图时都可能先把焦点从统计控件移走。
		const rememberStatsFocus = (event: FocusEvent) => {
			const el = event.target as HTMLElement;
			if (el.closest('.fr-sidebar')) this.lastStatsFocus = el.dataset.focus;
		};
		root.addEventListener('focusin', rememberStatsFocus);
		this.register(() => root.removeEventListener('focusin', rememberStatsFocus));
		const measureFont = () => parseFloat(root.ownerDocument.defaultView?.getComputedStyle(root).fontSize ?? '16');
		this.layoutFontSize = measureFont();
		this.compactLayout = isCompactWidth(root.clientWidth, this.layoutFontSize);
		const updateLayout = () => {
			this.layoutFontSize = measureFont();
			const nextCompact = isCompactWidth(root.clientWidth, this.layoutFontSize);
			if (nextCompact !== this.compactLayout) {
				const active = root.ownerDocument.activeElement;
				this.mobileHeatmapOpen = nextCompact && !!active?.closest('.fr-sidebar:not(.fr-collapsed)') && root.contains(active);
				this.compactLayout = nextCompact;
				if (this.data) this.refreshPanels();
				else root.toggleClass('is-compact', nextCompact);
			}
			const sidebar = root.querySelector<HTMLElement>('.fr-sidebar');
			if (sidebar && !nextCompact) this.applyHeatmapSidebarWidth(sidebar);
			this.updateMobileHeight(root);
		};
		// 宿主切换字号时，固定宽度面板自身的尺寸可能不变。
		const fontObserver = new MutationObserver(() => {
			if (measureFont() !== this.layoutFontSize) updateLayout();
		});
		const observer = new ResizeObserver(updateLayout);
		const updateViewportHeight = () => this.updateMobileHeight(root);
		let viewport: VisualViewport | Window | null;
		const detach = () => {
			viewport?.removeEventListener('resize', updateViewportHeight);
			observer.disconnect();
			fontObserver.disconnect();
		};
		const observeWindow = () => {
			detach();
			const doc = root.ownerDocument;
			const win = doc.defaultView;
			viewport = win?.visualViewport ?? win;
			viewport?.addEventListener('resize', updateViewportHeight);
			for (const el of [doc.documentElement, doc.body, root]) {
				fontObserver.observe(el, { attributeFilter: ['style', 'class'] });
			}
			observer.observe(root);
			updateLayout();
		};
		observeWindow();
		this.register(detach);
		if (root.onWindowMigrated) this.register(root.onWindowMigrated(observeWindow));
		const changed = (file: unknown, oldPath?: string) => {
			if (file instanceof TFile) this.handleExternalFileModify(file, oldPath);
		};
		this.registerEvent(this.app.vault.on('modify', changed));
		this.registerEvent(this.app.vault.on('delete', changed));
		this.registerEvent(this.app.vault.on('rename', changed));
		if (version === this.loadVersion) await this.refresh();
	}

	async onClose(): Promise<void> {
		this.closed = true;
		this.loadVersion++;
		this.stopResize?.();
		this.clearRecordMenus();
		this.clearStats();
		this.clearPress();
		this.destroyTimeline?.();
		this.destroyTimeline = undefined;
		this.clearSaveEscape();
		this.editor?.close();
		if (this.saveStatusTimer !== null) window.clearTimeout(this.saveStatusTimer);
		this.saveStatusTimer = null;
		this.cancelReload();
		await this.flushPendingSave();
	}

	setSwitchingFile(value: boolean): void {
		this.switchingFile = value;
		(this.containerEl.children[1] as HTMLElement).inert = value;
		if (value) {
			this.clearPress();
			closeMenusIn(this.containerEl);
		}
	}

	canSwitchFile(): boolean {
		return !this.hasPendingLocalChanges();
	}

	async refresh(allowCreate = true): Promise<void> {
		if (this.closed || this.plugin.isUnloaded) return;
		this.uiDirty = false;
		const version = ++this.loadVersion;
		const path = this.plugin.settings.dataFile;
		const current = () => !this.closed && !this.plugin.isUnloaded && version === this.loadVersion && path === this.plugin.settings.dataFile;
		this.cancelReload();
		// 加载失败会清空写入目标，仍需记住筛选与分页所属的文件。
		const sameFile = this.readingPath === path;
		const restore = sameFile && this.data && !this.externalConflict
			? this.rememberReading(this.containerEl.children[1] as HTMLElement) : undefined;
		if (!sameFile) {
			this.readingPath = path;
			this.visibleRecordLimit = RECORD_PAGE_SIZE;
			this.selectedRow = undefined;
			this.selectedMuscle = this.tableFilter = '';
			this.muscleLinkCleared = false;
			this.detailLimit = DETAIL_PAGE_SIZE;
			this.trendDates = {};
			this.lastDetailMuscle = 'pectoralis-major';
			this.mobileHeatmapOpen = false;
			this.lastStatsFocus = undefined;
			this.statsScrollTop = 0;
		}
		this.target = null;
		this.data = null;
		this.loadError = null;
		this.externalConflict = false;
		this.overwrite = undefined;
		this.setSaveState('idle');
		this.render();
		try {
			if (this.plugin.settingsError) throw this.plugin.settingsError;
			if (this.plugin.pathError) throw this.plugin.pathError;
			// 迁移本身也会发出 modify。仅接收期间未变的快照，重读不能重建已移走的文件。
			for (let attempt = 0; current(); attempt++) {
				if (attempt >= 4) throw new Error('读取期间文件持续变化，请稍后重试。');
				const revision = this.fileRevision;
				const unchanged = () => current() && revision === this.fileRevision;
				try {
					const result = await loadFitnessData(this.app.vault, path, unchanged, allowCreate && attempt === 0);
					if (!unchanged()) continue;
					this.target = result.target;
					this.data = result.data;
					break;
				} catch (error) {
					if (unchanged()) throw error;
				}
			}
			if (!current()) return;
			this.invalidateTimelineCache();
			this.render();
			restore?.();
		} catch (error) {
			if (!current()) return;
			this.target = null;
			this.data = null;
			this.loadError = error instanceof Error ? error : new Error('无法读取数据文件');
			this.render();
		}
	}

	async addRecord(): Promise<void> {
		if (this.switchingFile) return;
		if (!this.data || this.externalConflict) {
			new Notice('请先处理健身记录视图中的文件提示。');
			return;
		}
		this.openWorkoutModal();
	}

	updateTitle(): void {
		const title = this.getDisplayText();
		this.containerEl.querySelector<HTMLElement>('.fr-main-title')?.setText(title);
		// 桌面端的页签、视图导航栏和窗口标题由宿主分别维护。
		const view = this as ItemView & { titleEl?: HTMLElement };
		view.titleEl?.setText(title);
		const leaf = this.leaf as WorkspaceLeaf & { updateHeader?: () => void };
		leaf.updateHeader?.();
		const workspace = this.app.workspace as typeof this.app.workspace & { updateTitle?: () => void };
		workspace.updateTitle?.();
	}

	private renderLoadError(root: HTMLElement): void {
		const panel = root.createDiv({ cls: 'fr-state-page is-error', attr: { role: 'alert' } });
		const text = panel.createDiv({ cls: 'fr-state-text' });
		text.createDiv({ cls: 'fr-state-title', text: '无法加载健身记录，已暂停写入' });
		text.createDiv({ cls: 'fr-state-message', text: this.plugin.settings.dataFile });
		text.createDiv({ cls: 'fr-state-message', text: this.loadError?.message ?? '请检查数据文件。' });
		if (this.plugin.settingsError) {
			createButton(panel, '重新读取设置').onclick = () => this.plugin.retrySettings();
			return;
		}
		const invalid = this.loadError instanceof InvalidDataFileError;
		if (invalid) text.createDiv({ cls: 'fr-state-message',
			text: '请在「设置 → 健身记录 → 数据文件」选择专用 Markdown 文件，或修复原文件后重新加载。' });
		const retryCreation = this.loadError instanceof DataFileCreationError;
		createButton(panel, { text: '重新加载', variant: invalid ? 'ghost' : 'primary' }).onclick = () => void this.refresh(retryCreation);
	}

	private renderExternalConflict(root: HTMLElement): void {
		const editor = this.editor?.contentEl === root ? this.editor : undefined;
		const editing = !!editor;
		root.querySelector('.fr-state-banner')?.remove();
		root.querySelector('.fr-conflict-bar')?.remove();
		const banner = root.createDiv({ cls: 'fr-state-banner is-warning', attr: { role: 'alert' } });
		root.prepend(banner);
		const text = banner.createDiv({ cls: 'fr-state-text' });
		// 长表单只固定一行提示，给当前输入和下方的草稿留出空间。
		const bar = editing ? root.createDiv({ cls: 'fr-conflict-bar' }) : undefined;
		if (bar) root.prepend(bar);
		const title = (bar ?? text).createDiv({ cls: 'fr-state-title', text: editing ? '外部更新，已暂停保存' : '文件已在外部更新，已暂停保存' });
		const message = text.createDiv({ cls: 'fr-state-message', text: editing
			? '加载外部版本会放弃当前编辑。保留当前内容后，再次提交将覆盖外部数据块。'
			: '加载外部版本会放弃本地修改。保留当前内容将覆盖外部数据块。' });
		if (bar) {
			title.id = this.tabPrefix + '-conflict';
			banner.setAttribute('aria-labelledby', title.id);
			const jump = createButton(bar, { text: '查看选项', variant: 'ghost' });
			jump.onclick = () => {
				root.scrollTop = 0;
				message.tabIndex = -1;
				message.focus({ preventScroll: true });
			};
		}
		const actions = banner.createDiv({ cls: 'fr-state-actions' });
		const reload = createButton(actions, '加载外部版本');
		const keep = createButton(actions, '保留当前内容');
		const choose = async (local: boolean) => {
			const target = this.target;
			if (!target || this.closed || this.switchingFile || !this.externalConflict || this.editor !== editor || reload.disabled || keep.disabled) return;
			const revision = this.fileRevision;
			reload.disabled = keep.disabled = true;
			try {
				await this.saveChain;
				if (local) assertCurrentFile(this.app.vault, target);
				const file = this.app.vault.getAbstractFileByPath(target.path);
				if (!(file instanceof TFile)) throw new InvalidDataFileError('原文件已移走，请恢复文件或取消编辑后切换数据路径。');
				const source = await this.app.vault.read(file);
				// 加载失败时保留弹窗草稿，禁止用本地旧版覆盖损坏或版本过高的文件。
				parseDataFile(source);
				if (this.closed || !banner.isConnected || this.target !== target || this.editor !== editor || !this.externalConflict) return;
				// 文件在确认后的读取期间又被修改，返回的文本可能已不是确认时的版本。
				if (local && revision !== this.fileRevision) throw new ExternalChangeError();
				if (!local) {
					this.editor?.close();
					await this.refresh(false);
					return;
				}
				if (editor) {
					// 编辑器仍持有草稿，只有再次提交才允许写入已核对的外部版本。
					this.overwrite = { editor, source };
					setConflictPending(root, false);
				} else {
					message.setText('正在保存当前内容…');
					await this.queueSave(undefined, source);
					if (this.closed || this.target !== target) return;
				}
				this.externalConflict = false;
				bar?.remove();
				banner.remove();
				this.render();
			} catch (error) {
				if (this.closed || !banner.isConnected || this.target !== target) return;
				const reason = error instanceof Error ? error.message : '读取失败，请检查文件后重试。';
				if (!local && !editing) {
					// 已明确放弃本地版本。读取失败保持只读，允许改选其他路径。
					this.target = this.data = null;
					this.externalConflict = this.uiDirty = false;
					this.loadError = error instanceof Error ? error : new Error(reason);
					this.render();
				} else message.setText(reason);
			} finally {
				reload.disabled = keep.disabled = false;
			}
		};
		reload.onclick = () => choose(false);
		keep.onclick = () => choose(true);
		if (editing) {
			setConflictPending(root, true);
			const active = root.ownerDocument.activeElement;
			if (active && root.contains(active) && active.matches('textarea, input:not(:disabled)')) {
				active.scrollIntoView({ block: 'nearest' });
				return;
			}
			// 回车不能默认放弃草稿或确认删除。
			title.tabIndex = -1;
			root.scrollTop = 0;
			title.focus({ preventScroll: true });
		}
	}

	private cancelReload(): void {
		if (this.externalReloadTimer !== null) window.clearTimeout(this.externalReloadTimer);
		this.externalReloadTimer = null;
	}

	private showConflict(): void {
		if (this.closed || !this.target || this.externalConflict) return;
		this.cancelReload();
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = null;
		this.overwrite = undefined;
		this.externalConflict = true;
		this.setSaveState('idle');
		this.render();
		if (this.editor) this.renderExternalConflict(this.editor.contentEl);
	}

	private handleExternalFileModify(file: TFile, oldPath?: string): void {
		const target = this.target;
		if (this.closed || this.plugin.isUnloaded) return;
		if (!target) {
			if (this.readingPath && (file.path === this.readingPath || oldPath === this.readingPath)) this.fileRevision++;
			return;
		}
		if (file !== target.file && file.path !== target.path) return;
		const revision = ++this.fileRevision;
		// 写入期间也可能收到外部事件。等队列结束后按实际内容去重，不仅比较 mtime。
		this.cancelReload();
		this.externalReloadTimer = window.setTimeout(async () => {
			this.externalReloadTimer = null;
			await this.saveChain;
			if (this.closed || this.target !== target || this.fileRevision !== revision) return;
			let source: string | undefined;
			try {
				assertCurrentFile(this.app.vault, target);
				if (file === target.file) source = await this.app.vault.read(file);
			} catch {
				// 删除、改名、替换或读取失败时不把旧文件视为当前版本。
			}
			if (this.closed || this.target !== target || this.fileRevision !== revision) return;
			const decision = decideExternalUpdate(source, this.overwrite?.source ?? target.source,
				this.hasPendingLocalChanges() || this.externalConflict);
			if (decision === 'conflict') this.showConflict();
			else if (decision === 'reload') await this.refresh(false);
		}, 100);
	}

	private hasPendingLocalChanges(): boolean {
		return this.uiDirty || !!this.editor || this.saveTimer !== null || this.queuedSaveCount > 0 || this.saveState === 'error';
	}

	private openEditor(modal: WorkoutRecordModal | ActionLibraryModal): void {
		if (this.editor || this.committing || this.switchingFile || this.externalConflict || !this.target || this.closed) return;
		this.returnFocus = (this.containerEl.ownerDocument.activeElement as HTMLElement | null)?.dataset.focus;
		if (this.mobileHeatmapOpen) this.returnFocus = this.lastStatsFocus ?? 'stats-toggle';
		this.editor = modal;
		modal.onDismiss = () => this.editorClosed(modal);
		modal.open();
		if (this.mobileHeatmapOpen) modal.shouldRestoreSelection = false;
	}

	private editorClosed(modal: Modal): void {
		if (this.editor !== modal) return;
		this.clearSaveEscape();
		this.editor = undefined;
		const refocus = this.returnFocus;
		this.returnFocus = undefined;
		if (!this.closed && refocus) {
			const target = this.findFocus(refocus);
			const fallback = this.mobileHeatmapOpen ? 'stats-toggle' : 'add';
			(target?.getClientRects().length ? target : this.findFocus(fallback))?.focus({ preventScroll: true });
		}
		if (this.overwrite?.editor === modal) {
			this.overwrite = undefined;
			if (!this.committing) this.showConflict();
		}
	}

	private render(): void {
		this.stopResize?.();
		this.clearRecordMenus();
		this.clearStats();
		this.clearPress();
		this.destroyTimeline?.();
		this.destroyTimeline = undefined;
		const root = this.containerEl.children[1] as HTMLElement;
		root.empty();
		root.addClass('fitness-record-view');
		root.toggleClass('is-compact', this.compactLayout);
		if (!this.data) {
			if (this.loadError) this.renderLoadError(root);
			else createEmptyState(root, { cls: 'fr-loading', title: '正在加载健身记录…' });
			return;
		}
		if (this.externalConflict) {
			this.renderExternalConflict(root);
			return;
		}
		this.checkSelectedRow(this.data);
		this.renderMainTimeline(root);
		this.renderHeatmap(root, this.data);
	}

	private matchesFilter(record: FitnessRecord, data: FitnessData): boolean {
		return recordMatchesSearch(
			record, data.columns, this.tableFilter,
			entry => getIndexedActionName(this.actionIndex, entry) + ' ' + getEntrySection(data.sections, entry),
			this.recordSearchTextCache,
		);
	}

	private renderMainTimeline(root: HTMLElement): void {
		const main = root.createDiv({ cls: 'fr-main' });
		main.addEventListener('click', event => {
			const target = event.target as HTMLElement;
			if (!target.closest('button, input, select, textarea, a, .fr-record-item')) void this.collapseUnpinnedSidebars();
		});
		const header = main.createDiv({ cls: 'fr-main-header' });
		const title = header.createDiv({ cls: 'fr-title-block' });
		const heading = title.createDiv({ cls: 'fr-main-title', text: this.getDisplayText() });
		heading.id = this.tabPrefix + '-log';
		title.createDiv({ cls: 'fr-main-subtitle' });
		title.createDiv({ cls: 'fr-save-status', attr: { 'aria-live': 'polite' } });
		const searchBar = header.createDiv({ cls: 'fr-search-bar' });
		const tools = createToolbar(header, '记录操作', 'fr-table-tools');
		const library = createButton(tools, { text: '运动库', variant: 'ghost', cls: 'fr-library-button' });
		library.dataset.focus = 'library';
		library.onclick = () => this.openActionLibrary();
		const add = createButton(tools, { text: '添加记录', icon: 'plus', variant: 'primary', cls: 'fr-primary-button' });
		add.dataset.focus = 'add';
		add.onclick = () => this.openWorkoutModal();
		const feedback = main.createDiv({ cls: 'fr-filter-feedback', attr: { role: 'status' } });
		feedback.hidden = true;
		feedback.createSpan({ text: '已保存，当前筛选未显示' });
		const show = createButton(feedback, { text: '查看', variant: 'ghost' });
		show.dataset.focus = 'show-saved';
		const search = createSearchInput(searchBar, {
			cls: 'rm-input fr-table-search', label: '搜索记录', value: this.tableFilter, delay: 120,
			onInput: value => {
				feedback.hidden = true;
				if (this.tableFilter !== value) this.visibleRecordLimit = RECORD_PAGE_SIZE;
				this.tableFilter = value;
			},
			onSearch: () => {
				this.updateTimeline?.();
				wrap.scrollTop = 0;
			},
		});
		search.input.dataset.focus = 'search';
		const wrap = main.createDiv({ cls: 'fr-timeline-wrap' });
		show.onclick = () => {
			const id = show.dataset.record;
			if (!id) return;
			feedback.hidden = true;
			search.setValue('');
			this.tableFilter = '';
			this.visibleRecordLimit = RECORD_PAGE_SIZE;
			this.updateTimeline?.(id);
			const target = this.recordTarget(wrap, id);
			(target ?? search.input).focus({ preventScroll: true });
			target?.scrollIntoView({ block: 'nearest' });
		};
		const days = createList<DayGroup>(wrap, {
			label: '训练日志', items: [], key: group => group.date, cls: 'fr-day-list', rowClass: 'fr-day-group',
			render: (row, group) => {
				row.dataset.date = group.date;
				this.renderDay(row, group);
				return () => this.clearRecordMenus(row);
			},
			emptyText: '点击上方按钮添加第一条训练记录',
		});
		// 宿主会将列表的 aria-label 当作整片日志的悬停提示。
		days.root.removeAttribute('aria-label');
		days.root.setAttribute('aria-labelledby', heading.id);
		const empty = wrap.querySelector<HTMLElement>('.rm-collection-empty')!;
		empty.addClass('fr-timeline-empty');
		const footer = wrap.createDiv({ cls: 'fr-timeline-load-more' });
		const progress = footer.createDiv({ cls: 'fr-timeline-progress' });
		const more = createButton(footer, { text: '加载更多', variant: 'ghost' });
		more.dataset.focus = 'load-more';
		let previous = new Map<string, DayGroup>();
		this.updateTimeline = (locate?: string) => {
			const data = this.data;
			if (!data) return;
			this.clearPress();
			const { sections } = data;
			const records = getSortedRecords(data).filter(record => this.matchesFilter(record, data));
			if (this.editor) feedback.hidden = true;
			if (locate) {
				const index = records.findIndex(record => record.id === locate);
				if (index >= this.visibleRecordLimit) this.visibleRecordLimit = Math.ceil((index + 1) / RECORD_PAGE_SIZE) * RECORD_PAGE_SIZE;
				// 只有用户主动查看才清除筛选。外部刷新恢复锚点时不显示保存提示。
				if (this.editor && index < 0 && this.tableFilter.trim()) {
					feedback.hidden = false;
					show.dataset.record = locate;
					this.returnFocus = show.dataset.focus;
					this.editor.shouldRestoreSelection = false;
				}
			}
			const page = getRecordPage(records, this.visibleRecordLimit);
			const full = new Map(groupRecordsByDate(records).map(group => [group.date, group.records]));
			const groups = groupRecordsByDate(page.items).map(group => {
				const prior = previous.get(group.date);
				const all = full.get(group.date)!;
				// 编辑使用新对象，未变日期保留 DOM、菜单和键盘焦点。
				if (prior && prior.sections === sections && prior.compact === this.useTouchActions
					&& prior.records.length === group.records.length && prior.all.length === all.length
					&& prior.all.every((record, index) => record === all[index])) return prior;
				return { ...group, all, sections, compact: this.useTouchActions };
			});
			previous = new Map(groups.map(group => [group.date, group]));
			days.setItems(groups);
			this.highlightRecords();
			empty.setText(this.tableFilter.trim() ? '没有匹配的记录' : '点击上方按钮添加第一条训练记录');
			footer.hidden = !page.remaining;
			if (!page.remaining) return;
			progress.setText(`已显示 ${page.items.length} / ${records.length} 条记录`);
			more.setText(`加载更多（还剩 ${page.remaining} 条）`);
			more.onclick = event => {
				const top = wrap.scrollTop;
				const next = records[page.items.length];
				this.visibleRecordLimit = page.nextLimit;
				this.updateTimeline?.();
				wrap.scrollTop = top;
				// 键盘或辅助技术触发时，下一条可能仍在同一日期分组中。
				if (!event.detail && next) {
					const first = this.recordTarget(wrap, next.id);
					first?.focus({ preventScroll: true });
					first?.scrollIntoView({ block: 'nearest' });
				}
			};
		};
		const unwatch = this.watchTimelineWidth(wrap, days.root);
		this.destroyTimeline = () => {
			unwatch();
			search.destroy();
			days.destroy();
			this.updateTimeline = undefined;
			this.destroyTimeline = undefined;
		};
		this.updateTimeline();
	}

	// ResizeObserver 回调时网格已换行，必须在滚动时记住换行前的日期和偏移。
	private watchTimelineWidth(wrap: HTMLElement, list: HTMLElement) {
		let width = wrap.clientWidth;
		let compact = this.useTouchActions;
		let anchor: { date: string; offset: number } | undefined;
		const remember = () => {
			if (!width || wrap.clientWidth !== width || compact !== this.useTouchActions) return;
			const top = wrap.getBoundingClientRect().top;
			let lo = 0, hi = list.children.length;
			while (lo < hi) {
				const mid = (lo + hi) >>> 1;
				if (list.children[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
				else hi = mid;
			}
			const day = list.children[lo] as HTMLElement | undefined;
			anchor = day && wrap.scrollTop ? { date: day.dataset.date!, offset: day.getBoundingClientRect().top - top } : undefined;
		};
		const observer = new ResizeObserver(() => {
			if (!wrap.clientWidth || (width === wrap.clientWidth && compact === this.useTouchActions)) return;
			width = wrap.clientWidth;
			compact = this.useTouchActions;
			const day = anchor && list.querySelector<HTMLElement>(`[data-date="${CSS.escape(anchor.date)}"]`);
			if (day && anchor) {
				const box = day.getBoundingClientRect();
				wrap.scrollTop += box.top - wrap.getBoundingClientRect().top - Math.max(1 - box.height, anchor.offset);
			}
			remember();
		});
		wrap.addEventListener('scroll', remember, { passive: true });
		observer.observe(wrap);
		observer.observe(list);
		return () => {
			observer.disconnect();
			wrap.removeEventListener('scroll', remember);
		};
	}

	private refreshPanels(locate?: string) {
		const data = this.data;
		const root = this.containerEl.children[1] as HTMLElement;
		if (!data || !this.updateTimeline || this.externalConflict) return;
		const restore = this.rememberReading(root);
		const layoutOnly = root.hasClass('is-compact') !== this.compactLayout;
		root.toggleClass('is-compact', this.compactLayout);
		this.updateTimeline?.(locate);
		this.stopResize?.();
		const sidebar = root.querySelector<HTMLElement>('.fr-sidebar');
		if (!layoutOnly) {
			this.clearStats();
			sidebar?.remove();
		}
		this.renderHeatmap(root, data, layoutOnly ? sidebar : null);
		restore?.(locate);
	}

	private recordTarget(parent: HTMLElement, id: string) {
		const source = `[data-source="${CSS.escape(id)}"]`;
		return parent.querySelector<HTMLElement>(`.fr-record-item${source} .fr-record-content`)
			?? parent.querySelector<HTMLElement>(`${source} [data-focus]`);
	}

	// 同文件重载会重建日志，面板重绘则可能只替换部分日期。两者按相同的记录和偏移恢复。
	private rememberReading(root: HTMLElement) {
		const wrap = root.querySelector<HTMLElement>('.fr-timeline-wrap');
		if (!wrap) return;
		const restoreFocus = this.rememberFocus(root);
		const top = wrap.getBoundingClientRect().top;
		const scroll = wrap.scrollTop;
		const sidebar = root.querySelector<HTMLElement>('.fr-sidebar-body');
		if (sidebar?.getClientRects().length) this.statsScrollTop = sidebar.scrollTop;
		const anchors: { key: string; offset: number; id?: string }[] = [];
		for (const el of Array.from(wrap.querySelectorAll<HTMLElement>('[data-source] [data-focus]'))) {
			const box = el.getBoundingClientRect();
			if (box.bottom <= top) continue;
			anchors.push({ key: el.dataset.focus!, offset: box.top - top, id: el.closest<HTMLElement>('[data-source]')?.dataset.source });
			if (anchors.length === 4) break;
		}
		return (locate?: string) => {
			const timeline = root.querySelector<HTMLElement>('.fr-timeline-wrap');
			if (!timeline) return;
			const added = locate && this.recordTarget(timeline, locate);
			if (added) {
				added.scrollIntoView({ block: 'nearest' });
				this.returnFocus = added.dataset.focus;
				// 否则原生弹窗会在 onClose 之后再次聚焦打开它的按钮。
				if (this.editor && this.returnFocus) this.editor.shouldRestoreSelection = false;
			} else {
				// 新插入的记录可能将原来的锚点推到下一页。
				const first = anchors[0];
				if (timeline !== wrap && first?.id && !this.findFocus(first.key)) this.updateTimeline?.(first.id);
				timeline.scrollTop = scroll;
				for (const anchor of anchors) {
					const el = this.findFocus(anchor.key);
					if (!el) continue;
					timeline.scrollTop += el.getBoundingClientRect().top - timeline.getBoundingClientRect().top - anchor.offset;
					break;
				}
			}
			const stats = root.querySelector('.fr-sidebar-body');
			if (stats?.getClientRects().length) stats.scrollTop = this.statsScrollTop;
			restoreFocus?.();
			const active = root.ownerDocument.activeElement;
			if (stats && active && stats.contains(active)) {
				const panel = stats.getBoundingClientRect();
				const box = active.getBoundingClientRect();
				if (box.top < panel.top || box.bottom > panel.bottom) active.scrollIntoView({ block: 'nearest' });
			}
		};
	}

	private rememberFocus(root: HTMLElement) {
		const doc = root.ownerDocument;
		const focused = doc.activeElement as HTMLElement | SVGElement | null;
		if (!focused || !root.contains(focused)) return;
		const key = focused.dataset.focus;
		const inStats = !!focused.closest('.fr-sidebar');
		const field = focused.matches('input') ? focused as HTMLInputElement : null;
		const selection = field && {
			start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection,
			query: key === 'stats-muscle' && field.getAttribute('aria-expanded') === 'true' ? field.value : undefined,
		};
		return () => {
			// 等待文件读取期间用户可能已切换到别处。
			if (focused.isConnected && focused.getClientRects().length) return;
			if (doc.activeElement && doc.activeElement !== doc.body && doc.activeElement !== focused) return;
			let target = key ? this.findFocus(key) : null;
			if (!target?.getClientRects().length) {
				target = inStats
					? root.querySelector<HTMLElement>('.fr-stats-toggle, .fr-collapsed .fr-sidebar-slim-indicator, .fr-sidebar:not(.fr-collapsed) .fr-sidebar-header select')
					: this.findFocus('search');
			}
			target?.focus({ preventScroll: true });
			if (target?.matches('input') && selection) {
				const input = target as HTMLInputElement;
				// 通过搜索控件的输入事件恢复候选，不改变已选肌群。
				if (selection.query !== undefined && selection.query !== input.value) {
					input.value = selection.query;
					input.dispatchEvent(new Event('input', { bubbles: true }));
				}
				input.setSelectionRange(selection.start, selection.end, selection.direction ?? undefined);
			}
		};
	}

	private findFocus(key: string) {
		return this.containerEl.querySelector<HTMLElement>(`[data-focus="${CSS.escape(key)}"]`);
	}

	private renderDay(parent: HTMLElement, group: DayGroup) {
		const header = parent.createDiv({ cls: 'fr-day-header' });
		const title = header.createDiv({ cls: 'fr-day-title' });
		title.createSpan({ cls: 'fr-day-main', text: formatDateLabel(group.date) });
		title.createSpan({ cls: 'fr-day-week', text: formatWeekday(group.date) });
		const { weatherEntries, readings, ratings, notes, rows } = splitDayRecords(group.records);
		// 整日汇总包含后续页，可编辑读数及其来源只取已加载的记录。
		const weight = getHeaderWeight(group.records, group.records);
		const sleep = getHeaderSleepHours(group.records, group.records);
		const latest = [...group.records].reverse();
		const weightSource = weight === null ? undefined : latest.find(r => r.cells.weight === weight);
		const sleepSource = sleep === null ? undefined : latest.find(r => r.cells.sleepHours === sleep);
		// 多笔时先按记录顺序分组，再填入各字段，避免有天气的记录排到其他记录前面。
		// 只有训练项目时仍共享同日网格，不为每条记录另起一行。
		const sections = new Map<FitnessRecord, HTMLElement>();
		if (group.all.length > 1 && (weatherEntries.length || readings.length || ratings.length || notes.length || weightSource || sleepSource)) {
			for (const record of group.records) {
				sections.set(record, parent.createDiv({ cls: 'fr-day-record' }));
			}
		}
		const bySource = new Map<FitnessRecord, HTMLElement>();
		const source = (record: FitnessRecord) => {
			let el = bySource.get(record);
			if (!el) {
				el = (sections.get(record) ?? title).createSpan({ cls: 'fr-day-source' });
				el.dataset.source = record.id;
				bySource.set(record, el);
			}
			return el;
		};
		for (const { record, weather, standalone } of weatherEntries) {
			const button = this.createDayButton(source(record), record, 'weather', '天气 ' + weather, standalone);
			const icon = button.createSpan({ cls: 'fr-day-icon fr-day-weather', attr: { 'aria-hidden': 'true' } });
			setIcon(icon, WEATHER_ICONS[weather]);
			if (!icon.childElementCount) icon.setText(weather);
		}
		for (const { record, text } of readings) {
			const button = this.createDayButton(source(record), record, 'reading', text, true);
			this.renderDayMetrics(button, record.cells.weight, record.cells.sleepHours);
		}
		for (const record of new Set([weightSource, sleepSource])) {
			if (!record) continue;
			const kg = record === weightSource ? weight : null;
			const hours = record === sleepSource ? sleep : null;
			const button = this.createDayButton(source(record), record, 'reading', dailyReading(kg, hours)!.text, false);
			this.renderDayMetrics(button, kg, hours);
		}
		for (const { record, rating, standalone } of ratings) {
			const button = this.createDayButton(source(record), record, 'rating', '评分 ' + rating + ' 星', standalone);
			button.createSpan({ cls: 'fr-record-rating', text: '★'.repeat(rating) });
		}
		const entries = group.all.flatMap(getRecordEntries);
		const count = entries.reduce((total, entry) => total + recordedSets(entry), 0);
		const summary = [
			entries.length ? `${entries.length} 项运动` : '',
			count ? `${count} 组` : '',
			group.records.length < group.all.length ? `当前显示 ${group.records.length} 条` : '',
		].filter(Boolean).join(' · ');
		if (summary) header.createDiv({ cls: 'fr-day-total', text: summary });
		for (const { record, text, standalone } of notes) this.renderNote(sections.get(record) ?? parent, record, text, standalone);
		const shared = rows.length && !sections.size ? parent.createDiv({ cls: 'fr-record-card' }) : null;
		for (const record of rows) {
			const card = shared ?? sections.get(record)!.createDiv({ cls: 'fr-record-card' });
			this.renderRecordItem(card, this.data!, record, this.actionIndex);
		}
		if (group.all.length < 2) return;
		const highlight = (target: EventTarget | null) => {
			const related = (target as Element | null)?.closest?.<HTMLElement>('[data-source]');
			const id = related && parent.contains(related) ? related.dataset.source : undefined;
			parent.querySelectorAll<HTMLElement>('[data-source]').forEach(el => el.toggleClass('is-source', !!id && el.dataset.source === id));
		};
		parent.onpointerover = event => { if (event.pointerType === 'mouse') highlight(event.target); };
		parent.onpointerleave = () => highlight(parent.ownerDocument.activeElement);
		parent.addEventListener('focusin', event => highlight(event.target));
		parent.addEventListener('focusout', event => highlight(event.relatedTarget));
	}

	private renderNote(parent: HTMLElement, record: FitnessRecord, text: string, standalone: boolean) {
		const item = parent.createDiv({ cls: 'fr-record-notes fr-note-entry' });
		item.dataset.source = record.id;
		const button = createButton(item, { text, variant: 'ghost', cls: 'fr-note-content' });
		button.setAttribute('aria-label', '编辑备注');
		button.setAttribute('aria-description', text);
		button.dataset.focus = 'note:' + record.id;
		const edit = () => this.openWorkoutModal(record);
		if (standalone) {
			this.setupRecordGestures(button, record, null, edit);
			this.setupRecordMenu(item, button, record, null);
		} else button.onclick = edit;
	}

	private createDayButton(parent: HTMLElement, record: FitnessRecord, type: string, label: string, standalone: boolean) {
		// 读数和星级可以在组内换行，菜单始终占用组末的独立位置。
		const item = parent.querySelector<HTMLElement>('.fr-daily-entry') ?? parent.createSpan({ cls: 'fr-daily-entry' });
		const button = createButton(item, { text: '', variant: 'ghost', cls: 'fr-daily-value' });
		button.dataset.focus = type + ':' + record.id;
		button.setAttribute('aria-label', `编辑${getRecordName(record)}，${label}`);
		const edit = () => this.openWorkoutModal(record);
		if (standalone) {
			this.setupRecordGestures(button, record, null, edit);
			this.setupRecordMenu(parent, button, record, null);
		} else button.onclick = edit;
		return button;
	}

	private renderDayMetrics(parent: HTMLElement, weight: unknown, sleepHours: unknown): void {
		const add = (cls: string, icon: string, text: string, label: string) => {
			const metric = parent.createSpan({
				cls: `fr-day-metric ${cls}`,
				attr: { role: 'img', 'aria-label': label },
			});
			setIcon(metric.createSpan({ cls: 'fr-day-icon', attr: { 'aria-hidden': 'true' } }), icon);
			metric.createSpan({ text });
		};
		if (isBodyWeight(weight)) add('fr-day-weight', 'scale', `${weight} kg`, `体重 ${weight} 千克`);
		if (isSleepHours(sleepHours)) add('fr-day-sleep', 'moon', `${sleepHours} h`, `睡眠时长 ${sleepHours} 小时`);
	}

	private renderRecordItem(parent: HTMLElement, data: FitnessData, record: FitnessRecord, actionIndex: ActionIndex): void {
		const actions = getRecordEntries(record);
		if (!actions.length) this.renderActionRecordItem(parent, data, record, null, actionIndex);
		actions.forEach((entry, index) => this.renderActionRecordItem(parent, data, record, { ...entry, index }, actionIndex));
		const notes = String(record.cells.notes ?? '').trim();
		if (notes) this.renderNote(parent, record, notes, false);
	}

	private get useTouchActions(): boolean {
		return this.compactLayout || Platform.isMobile;
	}

	private renderActionRecordItem(parent: HTMLElement, data: FitnessData, record: FitnessRecord, entry: TimelineEntry | null, actionIndex: ActionIndex): void {
		const item = parent.createDiv({ cls: 'fr-record-item' });
		const action = entry?.actionId ? actionIndex.get(entry.actionId) : undefined;
		const name = entry ? getIndexedActionName(actionIndex, entry) : '未填写运动项目';
		item.dataset.actionId = action?.id ?? '';
		item.dataset.date = String(record.cells.date ?? '');
		item.dataset.source = record.id;
		const content = createButton(item, { text: '', variant: 'ghost', cls: 'fr-record-content' });
		const index = entry?.index ?? 0;
		content.dataset.focus = 'action:' + index + ':' + record.id;
		item.dataset.entryIndex = String(index);
		const icon = content.createSpan({ cls: 'fr-record-icon' });
		renderActionIcon(this.app, icon, this.actionIconFolder, entry ? getActionIcon(actionIndex, entry) : DEFAULT_ACTION_ICON);
		const title = content.createSpan({ cls: 'fr-record-title-line' });
		title.createSpan({ cls: 'fr-record-section', text: name });
		title.createSpan({ cls: 'fr-record-count', text: entry ? getEntrySection(data.sections, entry, cleanSectionName(record.cells.section)) : cleanSectionName(record.cells.section) });
		const meta = content.createSpan({ cls: 'fr-record-meta' });
		if (entry) {
			const values = workoutMetrics(entry);
			if (!values.length) {
				meta.addClass('is-empty');
				meta.setText('未填写训练量');
			}
			for (const [field, text] of values) meta.createSpan({ cls: 'fr-amount-' + field, text });
		}
		const selectable = !this.useTouchActions && action && action.muscles.some(id => id !== 'cardio');
		content.title = selectable ? '查看关联肌群' : '编辑记录';
		this.setupRecordGestures(content, record, entry, () => {
			if (!selectable) return this.openWorkoutModal(record);
			this.selectedRow = !data.ui.rightCollapsed && this.selectedRow?.recordId === record.id && this.selectedRow.index === index
				? undefined : { recordId: record.id, index, actionId: action.id,
					occurrences: getRecordEntries(record).filter(item => item.actionId === action.id).length };
			this.selectedMuscle = '';
			const sidebar = this.containerEl.querySelector<HTMLElement>('.fr-sidebar');
			if (sidebar && this.data?.ui.rightCollapsed) {
				this.data.ui.rightCollapsed = false;
				this.applyHeatmapSidebarState(sidebar);
				void this.persist();
			}
			this.updateSelection();
			const body = sidebar?.querySelector<HTMLElement>('.fr-sidebar-body');
			if (body) body.scrollTop = 0;
		});
		this.setupRecordMenu(item, content, record, entry);
	}

	private setupRecordMenu(item: HTMLElement, content: HTMLElement, record: FitnessRecord, entry: TimelineEntry | null): void {
		const actions = (): MenuGroups => {
			const name = getRecordName(record);
			const primary: MenuAction[] = [{ label: `编辑${name}`, icon: 'pencil', run: () => this.openWorkoutModal(record) }];
			const entries = getRecordEntries(record);
			if (entries.length || isNoteOnly(record) || isBodyWeight(record.cells.weight)) {
				primary.push({ label: '复制到今天', icon: 'copy', run: () => this.openWorkoutModal(undefined, record) });
			}
			return [primary, [{
				label: getRecordDeletion(record, entry?.index, this.data?.sections).title, icon: 'trash-2', danger: true,
				run: () => this.confirmDeleteRecord(record, entry),
			}]];
		};
		content.setAttribute('aria-keyshortcuts', 'Shift+F10');
		content.addEventListener('contextmenu', event => {
			event.preventDefault();
			event.stopPropagation();
			if (Platform.isMobile || (this.compactLayout && (event as PointerEvent).pointerType === 'touch')) return;
			showActionMenu(content, actions());
		});
		content.addEventListener('keydown', event => {
			if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
			event.preventDefault();
			event.stopPropagation();
			showActionMenu(content, actions());
		});
		const more = createIconButton(item, 'ellipsis', `${entry?.action ?? getRecordName(record)}操作`, 'fr-record-more');
		more.dataset.focus = 'more:' + content.dataset.focus;
		this.recordMenuDisposers.set(more, bindActionMenu(more, actions));
	}

	private clearPress(): void {
		if (this.pressTimer !== null) window.clearTimeout(this.pressTimer);
		this.pressTimer = null;
	}

	private setupRecordGestures(item: HTMLElement, record: FitnessRecord, entry: TimelineEntry | null, activate: () => void): void {
		let longPressTriggered = false;
		let startX = 0;
		let startY = 0;
		const clearLongPress = () => this.clearPress();
		item.addEventListener('pointerdown', (event) => {
			if (!this.useTouchActions || event.button !== 0) return;
			longPressTriggered = false;
			startX = event.clientX;
			startY = event.clientY;
			clearLongPress();
			this.pressTimer = window.setTimeout(() => {
				this.pressTimer = null;
				longPressTriggered = true;
				this.confirmDeleteRecord(record, entry);
			}, 560);
		});
		item.addEventListener('pointermove', (event) => {
			if (Math.abs(event.clientX - startX) > 10 || Math.abs(event.clientY - startY) > 10) clearLongPress();
		});
		// 长按松手时，浏览器可能把合成的点击派发给刚出现的遮罩或确认按钮。
		item.addEventListener('touchend', event => {
			if (longPressTriggered && event.cancelable) event.preventDefault();
		}, { passive: false });
		item.addEventListener('pointerup', clearLongPress);
		item.addEventListener('pointercancel', clearLongPress);
		item.addEventListener('pointerleave', clearLongPress);
		item.addEventListener('click', (event) => {
			if (longPressTriggered && event.detail !== 0) {
				longPressTriggered = false;
				return;
			}
			activate();
		});
	}

	private visibleRecordIds(): string[] {
		const sources = this.containerEl.querySelectorAll<HTMLElement>('.fr-timeline-wrap [data-source]');
		return Array.from(new Set(Array.from(sources, el => el.dataset.source!)));
	}

	private confirmDeleteRecord(record: FitnessRecord, entry: TimelineEntry | null): void {
		const data = this.data;
		if (!data || !data.records.includes(record) || this.editor || this.committing || this.switchingFile || this.closed || this.externalConflict) return;
		this.returnFocus = (this.containerEl.ownerDocument.activeElement as HTMLElement | null)?.dataset.focus;
		const { index, ...prompt } = getRecordDeletion(record, entry?.index, data.sections);
		let modal: Modal;
		void confirmDelete(
			this.app, prompt,
			async () => {
				if (this.data !== data) throw new Error('记录已更新，请重新选择。');
				const position = this.visibleRecordIds().indexOf(record.id);
				const records = index !== null
					? data.records.map(item => item === record ? withoutEntry(item, index, data.sections) : item)
					: data.records.filter(item => item !== record);
				await this.commit({ ...data, records });
				if (this.closed || this.editor !== modal || position < 0) return;
				// 同笔优先选补位的项目或上一项。整笔消失（含筛选失配）则取邻近记录。
				const row = index !== null && (this.findFocus('action:' + index + ':' + record.id)
					?? this.findFocus('action:' + (index - 1) + ':' + record.id));
				const ids = this.visibleRecordIds();
				const neighbor = ids[Math.min(position, ids.length - 1)];
				const target = row || (neighbor && this.recordTarget(this.containerEl, neighbor));
				this.returnFocus = target ? target.dataset.focus : 'add';
				modal.shouldRestoreSelection = false;
				if (target) target.scrollIntoView({ block: 'nearest' });
			},
			opened => { this.editor = modal = opened; },
		).finally(() => this.editorClosed(modal));
	}

	private updateMobileHeight(root: HTMLElement): void {
		if (!this.compactLayout) return;
		const win = root.ownerDocument.defaultView;
		if (!win) return;
		const viewport = win.visualViewport;
		const bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? win.innerHeight);
		root.style.setProperty('--fr-available-height', `${Math.max(0, bottom - root.getBoundingClientRect().top)}px`);
	}

	private renderHeatmap(root: HTMLElement, data: FitnessData, existing?: HTMLElement | null): void {
		const sidebar = existing ?? root.createDiv({ cls: 'fr-sidebar fr-right' });
		// 宽窄切换只替换工具栏。保留正文节点，避免打断输入法或重置尚未确认的候选。
		const retained = existing?.querySelector<HTMLElement>('.fr-sidebar-body');
		if (retained) {
			for (const child of Array.from(sidebar.children)) if (child !== retained) child.remove();
			sidebar.onkeydown = null;
			sidebar.removeClass('fr-collapsed', 'fr-expanded', 'fr-pinned');
		}
		if (this.compactLayout) {
			this.updateMobileHeight(root);
			const tools = sidebar.createDiv({ cls: 'fr-mobile-stats-tools' });
			if (retained) sidebar.prepend(tools);
			const toggle = createButton(tools, { text: '', variant: 'ghost', cls: 'fr-stats-toggle' });
			const clear = createButton(tools, { text: '清除关联', variant: 'ghost', cls: 'fr-clear-link' });
			toggle.dataset.focus = 'stats-toggle';
			const update = () => {
				root.toggleClass('is-reviewing', this.mobileHeatmapOpen);
				toggle.setAttribute('aria-expanded', String(this.mobileHeatmapOpen));
				toggle.empty();
				setIcon(toggle.createSpan(), this.mobileHeatmapOpen ? 'chevron-down' : 'chart-no-axes-column');
				const linked = this.actionIndex.get(this.selectedAction)?.name
					?? (this.muscleLinkCleared ? '' : REGIONS.find(m => m.id === this.selectedMuscle)?.name);
				clear.hidden = this.mobileHeatmapOpen || !linked;
				toggle.createSpan({ text: this.mobileHeatmapOpen ? '返回训练日志' : linked ? `训练统计 · ${linked}关联` : '训练统计' });
				this.updateSaveFeedback();
			};
			clear.onclick = () => {
				if (this.selectedRow) {
					this.selectedRow = undefined;
					this.updateSelection();
				} else {
					// 清除日志高亮时保留已展开的肌群详情与滚动位置。
					this.muscleLinkCleared = true;
					this.highlightRecords();
				}
				update();
				toggle.focus({ preventScroll: true });
			};
			toggle.addEventListener('click', () => {
				if (this.mobileHeatmapOpen) this.statsScrollTop = body.scrollTop;
				this.mobileHeatmapOpen = !this.mobileHeatmapOpen;
				update();
				if (this.mobileHeatmapOpen && !body.childElementCount) this.renderHeatmapBody(body, data);
				if (this.mobileHeatmapOpen) body.scrollTop = this.statsScrollTop;
			});
			sidebar.onkeydown = event => {
				if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || event.repeat || !this.mobileHeatmapOpen) return;
				event.preventDefault();
				event.stopPropagation();
				this.statsScrollTop = body.scrollTop;
				this.mobileHeatmapOpen = false;
				update();
				toggle.focus();
			};
			update();
		} else {
			root.removeClass('is-reviewing');
			this.setupHeatmapSidebarBehavior(sidebar);
			this.applyHeatmapSidebarState(sidebar);
			const expand = createIconButton(sidebar, 'chevron-left', '展开训练统计', 'fr-sidebar-slim-indicator');
			expand.dataset.focus = 'stats-expand';
			expand.addEventListener('click', () => {
				if (!data.ui.rightCollapsed) return;
				data.ui.rightCollapsed = false;
				this.applyHeatmapSidebarState(sidebar);
				sidebar.querySelector<HTMLElement>('.fr-sidebar-pin')?.focus();
				void this.persist();
			});
		}
		const header = sidebar.createDiv({ cls: 'fr-sidebar-header' });
		if (retained) sidebar.insertBefore(header, retained);
		header.createDiv({ cls: 'fr-sidebar-title', text: '训练统计' });
		header.createDiv({ cls: 'fr-save-status', attr: { 'aria-live': 'polite' } });
		const range = header.createEl('select', { cls: 'dropdown', attr: { 'aria-label': '统计时间范围' } });
		range.dataset.focus = 'stats-range';
		for (const days of HEATMAP_DAY_OPTIONS) {
			range.createEl('option', { value: String(days), text: rangeLabel(days) });
		}
		range.value = String(data.ui.heatmapDays);
		if (!this.compactLayout) this.renderPinButton(header);
		const body = retained ?? sidebar.createDiv({ cls: 'fr-sidebar-body' });
		range.addEventListener('change', () => {
			data.ui.heatmapDays = parseHeatmapDays(range.value);
			this.detailLimit = DETAIL_PAGE_SIZE;
			this.statsScrollTop = 0;
			this.renderHeatmapBody(body, data);
			void this.persist();
		});
		if (!body.childElementCount) this.renderHeatmapBody(body, data);
		this.updateSaveFeedback();
	}

	private renderHeatmapBody(body: HTMLElement, data: FitnessData): void {
		this.clearStats();
		body.empty();
		const stats = computeMuscleStats(data.records, this.actionIndex, data.ui.heatmapDays);
		body.scrollTop = 0;
		const trainingDays = `训练 ${stats.days} 天`;
		this.containerEl.querySelector<HTMLElement>('.fr-main-subtitle')?.setText(rangeLabel(data.ui.heatmapDays) + ' · ' + trainingDays);
		// 先显示日志摘要，首次展开统计时再创建人体图和趋势图。
		if (this.compactLayout && !this.mobileHeatmapOpen) return;
		body.createDiv({ cls: 'fr-stats-summary', text: `${rangeLabel(data.ui.heatmapDays)} · ${trainingDays} · ${stats.sets} 组` });
		this.renderMuscleTabs(body, stats.muscles);
		this.updateSelection();
		this.renderTrendTabs(body, data);
		const cardio = body.createDiv({ cls: 'fr-cardio-summary' });
		cardio.createSpan({ text: '有氧训练' });
		cardio.createSpan({ text: `${stats.cardio} 次` + (stats.minutes ? ` · ${stats.minutes} min` : '') });
	}

	private createStatsTabs(
		body: HTMLElement, label: string, first: [string, string], second: [string, string],
		onChange: (showSecond: boolean) => void,
	) {
		const tabs = createTabs(body, {
			prefix: this.tabPrefix, label, listClass: 'fr-stats-tabs', buttonClass: 'fr-stats-tab',
			items: [first, second].map(([id, text]) => ({ id, label: text })),
			onChange: id => onChange(id === second[0]),
		});
		for (const tab of tabs.tabs) tab.button.dataset.focus = 'stats-tab:' + tab.id;
		this.disposeStats.push(tabs.destroy);
		return {
			left: tabs.tabs[0], right: tabs.tabs[1],
			select: (showSecond: boolean) => tabs.select(showSecond ? second[0] : first[0]),
		};
	}

	private renderMuscleTabs(body: HTMLElement, muscles: Map<string, MuscleStat>): void {
		const { left: map, right: detail, select } = this.createStatsTabs(
			body, '肌群分布', ['map', '肌肉热力图'], ['detail', '肌群详情'], showDetail => {
				if (showDetail !== Boolean(this.selectedMuscle)) this.chooseMuscle(showDetail ? this.lastDetailMuscle : '');
			},
		);
		const controls = map.panel.createDiv({ cls: 'fr-muscle-picker' });
		let regions: SearchItem[] = [];
		const muscle = createSearchSelect(controls, {
			prefix: this.tabPrefix, label: '查看肌群详情', items: regions, emptyText: '没有匹配的肌群',
			onChange: item => this.chooseMuscle(item.value),
		});
		muscle.input.dataset.focus = 'stats-muscle';
		this.disposeStats.push(muscle.destroy, fitPopover(muscle.input, muscle.list));
		// 输入法首尾事件可能缺少 isComposing。在候选浮层的捕获监听之前将 Esc 留给输入法。
		let composing = false;
		const start = () => { composing = true; };
		const end = () => { composing = false; };
		const guardEscape = (event: KeyboardEvent) => {
			if (event.target === muscle.input && event.key === 'Escape' && (composing || event.keyCode === 229)) {
				event.stopImmediatePropagation();
			}
		};
		const doc = muscle.input.ownerDocument;
		muscle.input.addEventListener('compositionstart', start);
		muscle.input.addEventListener('compositionend', end);
		muscle.input.addEventListener('blur', end);
		doc.addEventListener('keydown', guardEscape, true);
		this.disposeStats.push(() => {
			muscle.input.removeEventListener('compositionstart', start);
			muscle.input.removeEventListener('compositionend', end);
			muscle.input.removeEventListener('blur', end);
			doc.removeEventListener('keydown', guardEscape, true);
		});
		// 公共控件只在值变化时触发 onChange。同值确认后只恢复关联，保留详情和滚动位置。
		const relink = () => {
			if (!this.muscleLinkCleared || !this.selectedMuscle || muscle.value !== this.selectedMuscle
				|| muscle.input.getAttribute('aria-expanded') !== 'false') return;
			this.muscleLinkCleared = false;
			this.highlightRecords();
		};
		const confirm = (event: KeyboardEvent) => {
			if (event.key === 'Enter' && event.defaultPrevented && !event.repeat && !event.isComposing) relink();
		};
		muscle.list.addEventListener('click', relink);
		muscle.input.addEventListener('keydown', confirm);
		this.disposeStats.push(() => {
			muscle.list.removeEventListener('click', relink);
			muscle.input.removeEventListener('keydown', confirm);
		});
		const metric = controls.createEl('select', { cls: 'dropdown fr-muscle-metric', attr: { 'aria-label': '肌群统计方式' } });
		metric.dataset.focus = 'stats-metric';
		for (const [value, text] of Object.entries(METRICS)) metric.createEl('option', { value, text });
		metric.value = this.metric;

		const maps = map.panel.createDiv();
		const links = map.panel.createDiv({ cls: 'fr-action-muscles' });
		const renderDetail = this.renderMuscleDetail(detail.panel, muscles);
		const openDetail = (id: string) => {
			this.chooseMuscle(id);
			detail.button.focus({ preventScroll: true });
		};
		this.disposeStats.push(bindMuscleMapInput(maps, openDetail));
		const updateMetric = () => {
			const scale = heatScale(this.metric, muscles);
			maps.empty();
			this.renderBodyMaps(maps, muscles, scale, openDetail);
			const ranked = [...REGIONS].sort((a, b) => scale.compare(muscles.get(a.id), muscles.get(b.id)));
			regions = ranked.map(region => ({
				value: region.id, label: region.name, keywords: scale.label(muscles.get(region.id)),
			}));
		};
		updateMetric();
		metric.addEventListener('change', () => {
			this.metric = metric.value as Metric;
			updateMetric();
			this.updateSelection();
		});
		this.renderSelection = () => {
			const panel = select(Boolean(this.selectedMuscle));
			if (controls.parentElement !== panel) panel.prepend(controls);
			muscle.root.hidden = !this.selectedMuscle;
			muscle.setItems(regions, this.selectedMuscle);
			links.empty();
			if (this.selectedMuscle) {
				renderDetail();
				return;
			}
			const action = this.actionIndex.get(this.selectedAction);
			if (!action) {
				links.createSpan({ text: '选择肌群查看详情', cls: 'fr-map-hint' });
				return;
			}
			links.createSpan({ text: action.name, cls: 'fr-link-name' });
			for (const m of REGIONS.filter(region => action.muscles.some(id => regionKey(id) === region.id))) {
				const chip = createButton(links, { text: m.name, variant: 'ghost', cls: 'fr-muscle-link' });
				chip.dataset.focus = 'stats-link:' + m.id;
				chip.addEventListener('click', () => {
					this.chooseMuscle(m.id);
					detail.button.focus();
				});
			}
		};
	}

	private renderBodyMaps(body: HTMLElement, muscles: Map<string, MuscleStat>, scale: ReturnType<typeof heatScale>, openDetail: (id: string) => void): void {
		const maps = body.createDiv({ cls: 'fr-heatmap-maps' });
		const buttons = new Map<string, SVGElement>();
		const doc = body.ownerDocument;
		for (const group of ['front', 'back'] as const) {
			const title = group === 'front' ? '正面' : '背面';
			const figure = maps.createDiv({ cls: 'fr-body-figure' });
			figure.innerHTML = group === 'front' ? bodyFrontSvg : bodyBackSvg;
			const svg = figure.querySelector('svg');
			if (!svg) continue;
			svg.classList.add('fr-body-svg');
			labelChart(figure, svg, this.tabPrefix + '-' + group, title + '肌群分布');
			svg.setAttribute('role', 'group');
			resetSvgMuscleRegions(svg);
			for (const muscle of REGIONS) {
				const stat = muscles.get(muscle.id);
				const label = muscle.name + ' · ' + scale.label(stat);
				for (const id of muscle.svgRegionIds[group] ?? []) {
					const item = findSvgMuscleRegion(figure, id);
					if (!item) continue;
					item.dataset.muscleId = muscle.id;
					item.classList.add('fr-muscle-region');
					item.dataset.level = String(scale.level(stat));
					const tip = doc.createElementNS('http://www.w3.org/2000/svg', 'title');
					tip.textContent = label;
					item.prepend(tip);
					// 左右对称、前后共用的肌群只提供一个键盘入口。
					if (buttons.has(muscle.id)) {
						item.setAttribute('aria-hidden', 'true');
						continue;
					}
					item.setAttribute('role', 'button');
					item.dataset.focus = 'stats-region:' + muscle.id;
					tip.id = this.tabPrefix + '-region-' + muscle.id;
					item.setAttribute('aria-labelledby', tip.id);
					item.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight ArrowUp ArrowDown Home End Enter Space');
					buttons.set(muscle.id, item);
				}
			}
		}
		const choices = [...buttons.values()];
		let current = buttons.get(this.lastDetailMuscle) ?? choices[0];
		choices.forEach((item, index) => {
			item.tabIndex = item === current ? 0 : -1;
			item.onfocus = () => {
				if (item === current) return;
				current.tabIndex = -1;
				item.tabIndex = 0;
				current = item;
			};
			item.onkeydown = event => {
				if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
				const step = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0;
				const next = event.key === 'Home' ? choices[0] : event.key === 'End' ? choices[choices.length - 1]
					: step ? choices[(index + step + choices.length) % choices.length] : undefined;
				if (next) {
					next.focus();
				} else if (event.key === 'Enter' || event.key === ' ') openDetail(item.dataset.muscleId!);
				else return;
				event.preventDefault();
				event.stopPropagation();
			};
		});
		const compact = scale.labels.some(label => label.length >= 9);
		const legend = body.createDiv({ cls: 'fr-scale', attr: { role: 'group', 'aria-label': METRICS[this.metric] + '图例' } });
		scale.labels.forEach((text, i) => {
			let label = text;
			if (this.metric === 'recent') label = ['无记录', '≥7天前', '3–6天前', '1–2天前', '今天'][i];
			else if (i > 0) {
				const range = text.slice(0, -1);
				label = compact ? '≥' + range.split(/[–+]/)[0] : range;
			}
			const key = legend.createSpan({ text: label, attr: { role: 'img', 'aria-label': text } });
			key.dataset.level = String(i);
		});
	}

	private renderMuscleDetail(body: HTMLElement, muscles: Map<string, MuscleStat>): () => void {
		const detail = body.createDiv({ cls: 'fr-muscle-detail' });
		let last: string | undefined;
		let destroyList: (() => void) | undefined;
		this.disposeStats.push(() => destroyList?.());
		return () => {
			const stat = muscles.get(this.selectedMuscle);
			if (last !== this.selectedMuscle) {
				destroyList?.();
				destroyList = undefined;
				detail.empty();
			}
			// 切换统计方式只更新摘要，保留已展开的明细节点。
			if (stat) {
				const summary = detail.querySelector<HTMLElement>('.fr-detail-name') ??
					detail.createDiv({ cls: 'fr-detail-name', attr: { 'aria-live': 'polite' } });
				const counts = { days: stat.dates.size + ' 天', sets: stat.sets + ' 组', entries: stat.entries.length + ' 次' };
				const recent = '最近训练 · ' + formatDateLabel(stat.latest);
				const values = Object.entries(counts).filter(([key]) => key !== this.metric).map(([, value]) => value);
				if (this.metric !== 'recent') values.unshift(counts[this.metric]);
				summary.setText(this.metric === 'recent' ? recent : values.join(' · '));
				summary.createDiv({ cls: 'rm-description', text: this.metric === 'recent' ? values.join(' · ') : recent });
			}
			if (last === this.selectedMuscle) return;
			last = this.selectedMuscle;
			if (!stat) {
				createEmptyState(detail, { title: '所选时段内没有关联的运动项目' });
				return;
			}
			const sorted = [...stat.entries].sort((a, b) => b.date.localeCompare(a.date));
			const list = createList(detail, {
				items: sorted.map((record, index) => ({ ...record, first: record.date !== sorted[index - 1]?.date })),
				key: item => item.key, label: '运动项目', emptyText: '暂无运动项目',
				cls: 'fr-detail-list', rowClass: 'fr-detail-row', moreClass: 'fr-detail-more rm-ghost',
				pageSize: DETAIL_PAGE_SIZE, moreText: '显示更多运动项目',
				render: (row, { date, action, entry, first }) => {
					if (first) row.createDiv({ cls: 'fr-detail-date', text: formatDateLabel(date) });
					const label = row.createDiv({ text: action.name });
					if (this.selectedMuscle === 'middle-deltoid') {
						const names = MUSCLES.filter(m => regionKey(m.id) === this.selectedMuscle && action.muscles.includes(m.id));
						label.createDiv({ cls: 'fr-detail-part', text: names.map(m => m.name).join('、') });
					}
					row.createSpan({ cls: 'fr-detail-volume', text: formatWorkoutEntry(entry) });
				},
			});
			while (list.visibleCount < Math.min(this.detailLimit, sorted.length)) list.showMore();
			if (list.more) {
				list.more.dataset.focus = 'stats-more';
				list.more.onclick = () => { this.detailLimit = list.visibleCount; };
			}
			destroyList = list.destroy;
		};
	}

	private chooseMuscle(id: string): void {
		this.selectedRow = undefined;
		this.muscleLinkCleared = false;
		if (id && id !== this.lastDetailMuscle) this.detailLimit = DETAIL_PAGE_SIZE;
		this.selectedMuscle = id;
		if (id) this.lastDetailMuscle = id;
		this.updateSelection();
		const body = this.containerEl.querySelector<HTMLElement>('.fr-sidebar-body');
		if (body) body.scrollTop = 0;
	}

	private get selectedAction(): string {
		return this.selectedRow?.actionId ?? '';
	}

	// 按完整数据核对，搜索或翻页隐藏条目时保留选择。同名重复项减少时不能把选择转给下一项。
	private checkSelectedRow(data: FitnessData): void {
		const row = this.selectedRow;
		if (!row) return;
		const record = data.records.find(item => item.id === row.recordId);
		const entries = record ? getRecordEntries(record) : [];
		if (!this.actionIndex.get(row.actionId)?.muscles.some(id => id !== 'cardio')
			|| entries[row.index]?.actionId !== row.actionId
			|| entries.filter(entry => entry.actionId === row.actionId).length !== row.occurrences) {
			this.selectedRow = undefined;
		}
	}

	private updateSelection(): void {
		const action = this.actionIndex.get(this.selectedAction);
		const ids = action ? action.muscles.map(regionKey) : [this.selectedMuscle];
		this.containerEl.querySelectorAll<SVGElement>('.fr-muscle-region').forEach(item => {
			item.classList.toggle('is-selected', ids.includes(item.dataset.muscleId ?? ''));
		});
		this.renderSelection?.();
		this.highlightRecords();
	}

	private highlightRecords(): void {
		if (!this.data) return;
		const days = this.data.ui.heatmapDays;
		this.containerEl.querySelectorAll<HTMLElement>('.fr-record-item').forEach(item => {
			const id = item.dataset.actionId ?? '';
			const action = this.actionIndex.get(id);
			const linked = !this.muscleLinkCleared && this.selectedMuscle && action?.muscles.some(m => regionKey(m) === this.selectedMuscle);
			const row = this.selectedRow;
			const active = !!row && id === row.actionId && item.dataset.source === row.recordId && Number(item.dataset.entryIndex) === row.index;
			const related = this.selectedAction ? id === this.selectedAction : Boolean(linked && inHeatmapRange(item.dataset.date, days));
			item.toggleClass('is-selected', active);
			item.toggleClass('is-related', !active && related);
			if (!this.useTouchActions && action?.muscles.some(m => m !== 'cardio')) {
				item.querySelector('button')?.setAttribute('aria-pressed', String(active));
			}
		});
	}

	private renderTrendTabs(body: HTMLElement, data: FitnessData): void {
		const group = body.createDiv({ cls: 'fr-trends' });
		const show = (sleep: boolean) => {
			this.trendMetric = sleep ? 'sleepHours' : 'weight';
			const panel = select(sleep);
			if (!panel.hasChildNodes()) this.renderTrendChart(panel, data, this.trendMetric);
		};
		const { select } = this.createStatsTabs(group, '体重与睡眠', ['weight', '体重变化'], ['sleep', '睡眠时长'], show);
		show(this.trendMetric === 'sleepHours');
	}

	private renderTrendChart(parent: HTMLElement, data: FitnessData, metric: TrendMetric): void {
		const series = computeDailySeries(data.records, metric, data.ui.heatmapDays);
		const sleep = metric === 'sleepHours';
		const unit = sleep ? 'h' : 'kg';
		const card = parent.createDiv({ cls: 'fr-trend-chart' });
		if (!series.length) {
			createEmptyState(card, { cls: 'fr-trend-chart-empty', title: `当前时间范围内没有${sleep ? '睡眠' : '体重'}记录` });
			return;
		}

		const width = 320;
		const height = 150;
		const pad = { top: 18, right: 8, bottom: 28, left: 8 };
		const plotWidth = width - pad.left - pad.right;
		const plotHeight = height - pad.top - pad.bottom;
		const values = series.map((item) => item.value);
		const rawMin = Math.min(...values);
		const rawMax = Math.max(...values);
		const span = rawMax - rawMin || 1;
		const min = rawMin - span * 0.12;
		const max = rawMax + span * 0.12;
		const dateRatios = computeDateRatios(series.map((item) => item.date));
		const xFor = (index: number) => pad.left + dateRatios[index] * plotWidth;
		const yFor = (value: number) => pad.top + ((max - value) / (max - min)) * plotHeight;
		const doc = card.ownerDocument;
		const toolbar = createToolbar(card, '趋势读数', 'fr-point-controls');
		const back = createIconButton(toolbar, 'chevron-left', '上一条读数', 'fr-point-step');
		const detail = toolbar.createDiv({ cls: 'fr-trend-chart-detail' });
		const forward = createIconButton(toolbar, 'chevron-right', '下一条读数', 'fr-point-step');
		back.tabIndex = forward.tabIndex = -1;
		parent.removeAttribute('tabindex');
		const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('class', 'fr-trend-chart-svg');
		svg.dataset.focus = 'stats-chart:' + metric;
		svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
		svg.setAttribute('role', 'slider');
		svg.setAttribute('tabindex', '0');
		svg.setAttribute('aria-valuemin', '1');
		svg.setAttribute('aria-valuemax', String(series.length));
		svg.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight Home End');
		labelChart(card, svg, this.tabPrefix + '-trend-' + metric, sleep ? '睡眠时长折线图' : '体重变化折线图');

		const axis = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
		axis.setAttribute('class', 'fr-trend-chart-axis');
		axis.setAttribute('d', `M${pad.left} ${pad.top}V${height - pad.bottom}H${width - pad.right}`);
		svg.appendChild(axis);

		for (const ratio of [0, 0.5, 1]) {
			const y = pad.top + ratio * plotHeight;
			const grid = doc.createElementNS('http://www.w3.org/2000/svg', 'line');
			grid.setAttribute('class', 'fr-trend-chart-grid');
			grid.setAttribute('x1', String(pad.left));
			grid.setAttribute('x2', String(width - pad.right));
			grid.setAttribute('y1', String(y));
			grid.setAttribute('y2', String(y));
			svg.appendChild(grid);
		}

		if (series.length > 1) {
			const polyline = doc.createElementNS('http://www.w3.org/2000/svg', 'polyline');
			polyline.setAttribute('class', 'fr-trend-chart-line');
			polyline.setAttribute('points', series.map((item, index) => `${xFor(index)},${yFor(item.value)}`).join(' '));
			svg.appendChild(polyline);
		}

		const markers = doc.createElementNS('http://www.w3.org/2000/svg', 'g');
		svg.append(markers);
		let index = trendReadingIndex(series, this.trendDates[metric]);
		let dots: SVGCircleElement[] = [];
		let factor = 1;
		const display = (next: number, remember = true) => {
			const previous = dots[index];
			if (previous) {
				previous.classList.remove('is-active');
				previous.setAttribute('r', String((svg.dataset.density === 'medium' ? 1.6 : 3) / factor));
			}
			index = Math.max(0, Math.min(series.length - 1, next));
			const point = series[index];
			// 未主动选择过读数时，新增数据仍默认显示最新一天。
			if (remember || this.trendDates[metric]) this.trendDates[metric] = point.date;
			const dot = dots[index] ?? dots[0];
			dot.classList.add('is-active');
			dot.setAttribute('cx', String(xFor(index)));
			dot.setAttribute('cy', String(yFor(point.value)));
			dot.setAttribute('r', String(4 / factor));
			const text = `${point.date} · ${point.value} ${unit}`;
			detail.setText(text);
			svg.setAttribute('aria-valuenow', String(index + 1));
			svg.setAttribute('aria-valuetext', text);
			back.disabled = !index;
			forward.disabled = index === series.length - 1;
		};
		const mark = () => {
			const pixels = svg.getBoundingClientRect().width;
			if (!pixels) return;
			factor = pixels / width;
			const density = pointDensity(dateRatios, plotWidth * factor);
			svg.dataset.density = density;
			markers.replaceChildren();
			dots = (density === 'dense' ? [series[index]] : series).map((point, i) => {
				const dot = doc.createElementNS('http://www.w3.org/2000/svg', 'circle');
				dot.setAttribute('class', 'fr-trend-chart-dot');
				dot.setAttribute('cx', String(xFor(i)));
				dot.setAttribute('cy', String(yFor(point.value)));
				dot.setAttribute('r', String((density === 'medium' ? 1.6 : 3) / factor));
				markers.append(dot);
				return dot;
			});
			display(index, false);
		};
		const fromPointer = (event: PointerEvent) => {
			const matrix = svg.getScreenCTM();
			if (!matrix || !matrix.a || !dots.length) return;
			const point = svg.createSVGPoint();
			point.x = event.clientX;
			point.y = event.clientY;
			const x = point.matrixTransform(matrix.inverse()).x;
			const nearest = closestDateIndex(dateRatios, (x - pad.left) / plotWidth);
			if (nearest !== index) display(nearest);
		};
		svg.onpointerdown = event => {
			if (!event.isPrimary || event.button !== 0) return;
			svg.setPointerCapture(event.pointerId);
			fromPointer(event);
		};
		svg.onpointermove = event => {
			if (event.isPrimary && (event.pointerType === 'mouse' || svg.hasPointerCapture(event.pointerId))) fromPointer(event);
		};
		svg.onkeydown = event => {
			if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
			const delta = ['ArrowRight', 'ArrowUp'].includes(event.key) ? 1 : ['ArrowLeft', 'ArrowDown'].includes(event.key) ? -1 : 0;
			const next = event.key === 'Home' ? 0 : event.key === 'End' ? series.length - 1 : delta ? index + delta : undefined;
			if (next === undefined) return;
			event.preventDefault();
			event.stopPropagation();
			display(next);
		};
		back.onclick = () => display(index - 1);
		forward.onclick = () => display(index + 1);
		const plot = card.createDiv({ cls: 'fr-trend-chart-plot' });
		plot.appendChild(svg);
		const resize = new ResizeObserver(mark);
		resize.observe(svg);
		mark();
		this.disposeStats.push(() => resize.disconnect());
		if (rawMax === rawMin) {
			plot.createSpan({ cls: 'fr-trend-chart-label fr-trend-chart-label-mid', text: `${rawMax} ${unit}` });
		} else {
			plot.createSpan({ cls: 'fr-trend-chart-label fr-trend-chart-label-max', text: `${rawMax} ${unit}` });
			plot.createSpan({ cls: 'fr-trend-chart-label fr-trend-chart-label-min', text: `${rawMin} ${unit}` });
		}
		if (series.length > 1) {
			const first = series[0].date, last = series[series.length - 1].date;
			const showYear = first.slice(0, 4) !== last.slice(0, 4);
			const dates = plot.createDiv({ cls: 'fr-trend-chart-dates' });
			dates.createSpan({ cls: 'fr-trend-chart-date-label fr-trend-chart-date-label-start', text: formatShortDate(first, showYear) });
			dates.createSpan({ cls: 'fr-trend-chart-date-label fr-trend-chart-date-label-end', text: formatShortDate(last, showYear) });
		}
	}

	private renderPinButton(header: HTMLElement): void {
		const button = createIconButton(header, 'pin', '固定侧边栏', 'fr-sidebar-pin');
		button.dataset.focus = 'stats-pin';
		this.updatePinButton(button);
		button.onclick = () => {
			const sidebar = button.closest<HTMLElement>('.fr-sidebar');
			if (!sidebar) return;
			this.rightPinned = !this.rightPinned;
			localStorage.setItem('fitness-record-heatmap-pinned', String(this.rightPinned));
			this.applyHeatmapSidebarState(sidebar);
			this.updatePinButton(button);
		};
		const collapse = createIconButton(header, 'chevron-right', '收起训练统计', 'fr-sidebar-collapse');
		collapse.dataset.focus = 'stats-collapse';
		collapse.onclick = () => {
			const sidebar = header.closest<HTMLElement>('.fr-sidebar');
			if (!this.data || !sidebar) return;
			this.data.ui.rightCollapsed = true;
			this.applyHeatmapSidebarState(sidebar);
			sidebar.querySelector<HTMLElement>('.fr-sidebar-slim-indicator')?.focus();
			this.persist();
		};
	}

	private collapseUnpinnedSidebars(): void {
		if (!this.data || this.compactLayout || this.rightPinned || this.data.ui.rightCollapsed) return;
		this.data.ui.rightCollapsed = true;
		const sidebar = this.containerEl.querySelector<HTMLElement>('.fr-sidebar');
		if (sidebar) this.applyHeatmapSidebarState(sidebar);
		this.persist();
	}

	private setupHeatmapSidebarBehavior(sidebar: HTMLElement): void {
		const root = this.containerEl.children[1] as HTMLElement;
		const doc = sidebar.ownerDocument;
		const handle = sidebar.createDiv({
			cls: 'fr-sidebar-resize-handle',
			attr: { role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': '调整训练统计宽度',
				'aria-keyshortcuts': 'ArrowLeft ArrowRight Home End Enter', 'aria-description': '左右键调宽，双击或回车复原' },
		});
		handle.dataset.focus = 'stats-resize';
		// 保留统计正文时也让调宽手柄排在侧栏的第一个键盘位置。
		sidebar.prepend(handle);
		const saveWidth = () => localStorage.setItem('fitness-record-heatmap-width', String(this.rightSidebarWidth));
		const change = (width?: number) => {
			// 复原保存默认宽度，当前面板放不下时仅限制显示值。
			this.rightSidebarWidth = width === undefined ? DEFAULT_SIDEBAR_WIDTH : clampSidebarWidth(width, root.clientWidth, this.layoutFontSize);
			this.applyHeatmapSidebarWidth(sidebar);
		};
		handle.ondblclick = () => { change(); saveWidth(); };
		handle.onkeydown = event => {
			if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
			const current = clampSidebarWidth(this.rightSidebarWidth, root.clientWidth, this.layoutFontSize);
			const step = event.shiftKey ? 48 : 16;
			const keys: Record<string, number | undefined> = { ArrowLeft: current + step, ArrowRight: current - step,
				Home: 0, End: root.clientWidth, Enter: undefined };
			if (!Object.prototype.hasOwnProperty.call(keys, event.key)) return;
			event.preventDefault();
			event.stopPropagation();
			change(keys[event.key]);
			saveWidth();
		};
		handle.onpointerdown = event => {
			if (!this.data || event.button !== 0 || sidebar.hasClass('fr-collapsed')) return;
			event.preventDefault();
			event.stopPropagation();
			const pointerId = event.pointerId;
			const move = (ev: PointerEvent) => {
				if (ev.pointerId === pointerId) change(root.getBoundingClientRect().right - ev.clientX);
			};
			const end = (ev: PointerEvent) => {
				if (ev.pointerId !== pointerId) return;
				this.stopResize?.();
				saveWidth();
			};
			this.stopResize?.();
			this.stopResize = () => {
				this.stopResize = undefined;
				doc.removeEventListener('pointermove', move);
				doc.removeEventListener('pointerup', end);
				doc.removeEventListener('pointercancel', end);
				handle.removeEventListener('lostpointercapture', end);
				if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
			};
			handle.setPointerCapture(pointerId);
			handle.addEventListener('lostpointercapture', end);
			doc.addEventListener('pointermove', move);
			doc.addEventListener('pointerup', end);
			doc.addEventListener('pointercancel', end);
		};
	}

	private applyHeatmapSidebarState(sidebar: HTMLElement): void {
		if (!this.data) return;
		sidebar.toggleClass('fr-pinned', this.rightPinned);
		sidebar.toggleClass('fr-expanded', !this.data.ui.rightCollapsed);
		sidebar.toggleClass('fr-collapsed', this.data.ui.rightCollapsed);
		this.applyHeatmapSidebarWidth(sidebar);
	}

	private applyHeatmapSidebarWidth(sidebar: HTMLElement): void {
		const root = this.containerEl.children[1] as HTMLElement;
		const clamp = (value: number) => clampSidebarWidth(value, root.clientWidth, this.layoutFontSize);
		const width = clamp(this.rightSidebarWidth);
		const handle = sidebar.querySelector<HTMLElement>('.fr-sidebar-resize-handle');
		handle?.setAttribute('aria-valuemin', String(clamp(0)));
		handle?.setAttribute('aria-valuemax', String(clamp(root.clientWidth)));
		handle?.setAttribute('aria-valuenow', String(width));
		handle?.setAttribute('aria-valuetext', width + ' 像素');
		sidebar.style.setProperty('--fr-right-sidebar-width', sidebar.hasClass('fr-collapsed') ? '2em' : width + 'px');
	}

	private updatePinButton(button: HTMLElement): void {
		button.toggleClass('is-pinned', this.rightPinned);
		button.setAttribute('aria-label', this.rightPinned ? '取消固定侧边栏' : '固定侧边栏');
		button.setAttribute('aria-pressed', String(this.rightPinned));
		button.empty();
		setIcon(button, this.rightPinned ? 'pin' : 'pin-off');
	}

	private openActionLibrary(): void {
		if (!this.data) return;
		const target = this.target;
		this.openEditor(new ActionLibraryModal(this.app, this.data.sections, this.actionIconFolder, async sections => {
			if (!this.data || this.target !== target) throw new Error('数据文件已切换，请重新打开运动库。');
			const data = this.data;
			const records = data.records.map(record => ({
				...record, cells: { ...record.cells, actions: getRecordEntries(record) },
			}));
			syncWorkoutEntrySnapshots(records, sections);
			await this.commit({ ...data, sections, records });
		}));
	}

	private openWorkoutModal(record?: FitnessRecord, duplicateFrom?: FitnessRecord): void {
		if (!this.data) return;
		const initial = record ? {
			date: String(record.cells.date ?? ''),
			section: String(record.cells.section ?? ''),
			actions: getRecordEntries(record),
			weight: typeof record.cells.weight === 'number' ? record.cells.weight : null,
			sleepHours: isSleepHours(record.cells.sleepHours) ? record.cells.sleepHours : null,
			weather: isWeather(record.cells.weather) ? record.cells.weather : null,
			rating: isRating(record.cells.rating) ? record.cells.rating : null,
			notes: String(record.cells.notes ?? ''),
		} : duplicateFrom ? {
			date: formatLocalDate(new Date()),
			copyFromDate: String(duplicateFrom.cells.date ?? ''),
			section: String(duplicateFrom.cells.section ?? ''),
			actions: getRecordEntries(duplicateFrom).map(cloneWorkoutEntry),
			weight: getRecordEntries(duplicateFrom).length ? null
				: typeof duplicateFrom.cells.weight === 'number' ? duplicateFrom.cells.weight : null,
			notes: isNoteOnly(duplicateFrom) ? String(duplicateFrom.cells.notes) : '',
		} : {
			previousWeight: getLatestWeight(this.data.records),
		};
		const history = buildWorkoutHistory(this.data.records);
		const data = this.data;
		this.openEditor(new WorkoutRecordModal(this.app, data.sections, this.actionIconFolder, async (payload) => {
			if (this.data !== data) throw new Error('记录已更新，请重新选择。');
			const next = record ? { ...record, cells: { ...record.cells } } : createRecord(data.columns);
			applyWorkoutPayload(next, payload, !!record);
			const records = record ? data.records.map(item => item === record ? next : item) : [...data.records, next];
			const keepPosition = record && next.cells.date === record.cells.date && this.matchesFilter(next, data);
			await this.commit({ ...data, records }, keepPosition ? undefined : next.id);
		}, initial, record ? 'edit' : duplicateFrom ? 'copy' : 'create', history));
	}

	private clearSaveEscape() {
		this.releaseSaveEscape?.();
		this.releaseSaveEscape = undefined;
	}

	// 记录和运动库使用独立草稿，写入完成后才替换视图中的对象。
	private async commit(next: FitnessData, locate?: string): Promise<void> {
		const previous = this.data;
		if (!previous || this.closed) throw new Error('当前视图已关闭。');
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = null;
		this.committing = true;
		try {
			if (this.editor) this.releaseSaveEscape = captureModalEscape(this.editor);
			await this.queueSave(next);
		} finally {
			this.clearSaveEscape();
			this.committing = false;
		}
		if (this.data !== next || this.closed) return;
		if (previous.sections !== next.sections) this.invalidateTimelineCache();
		this.checkSelectedRow(next);
		// 从单列统计页执行新增命令，成功后才回到日志并定位新记录或查看入口。
		if (locate) this.mobileHeatmapOpen = false;
		this.refreshPanels(locate);
	}

	// 仅合并侧栏与统计设置。表单提交始终独立等待自己的写入结果。
	private persist(): void {
		if (!this.target || !this.data || this.switchingFile || this.externalConflict || this.closed) return;
		this.uiDirty = true;
		// 等待明确提交的草稿时，统计偏好只合入该草稿，不能单独覆盖外部数据。
		if (this.overwrite && !this.committing) return;
		this.savingStats = true;
		this.setSaveState('saving');
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => void this.flushPendingSave(), 120);
	}

	private async flushPendingSave(): Promise<void> {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
			if (this.data && !this.externalConflict) await this.queueSave().catch(() => undefined);
		}
		await this.saveChain;
	}

	private queueSave(draft?: FitnessData, confirmedSource?: string): Promise<void> {
		const target = this.target;
		const previous = this.data;
		const overwrite = draft && this.overwrite?.editor === this.editor ? this.overwrite : undefined;
		// 覆盖写入完成前始终保留冲突提示，阻止其他保存和编辑。
		const current = () => !!target && this.target === target && !this.switchingFile && this.externalConflict === (confirmedSource !== undefined)
			&& target.path === dataFilePath(this.plugin.settings.dataFile);
		if (!target || !previous || !current()) return Promise.reject(new ExternalChangeError());
		this.queuedSaveCount++;
		const save = async () => {
			try {
				if (!current() || (draft && this.data !== previous)) throw new ExternalChangeError();
				if (!draft && this.overwrite) return;
				this.savingStats = !draft;
				this.setSaveState('saving');
				const source = confirmedSource ?? overwrite?.source;
				const base = source === undefined ? target : { ...target, source };
				target.source = await saveFitnessData(this.app.vault, base, draft ?? this.data!, current);
				if (this.overwrite === overwrite) this.overwrite = undefined;
				// 即使宿主已关闭视图，后续排队的设置保存也必须包含刚成功写入的记录。
				if (draft && this.target === target && this.data === previous) this.data = draft;
				if (!current() || this.closed) return;
				if (this.saveTimer === null && this.queuedSaveCount === 1) this.uiDirty = false;
				this.setSaveState(this.saveTimer !== null || this.queuedSaveCount > 1 ? 'saving' : 'saved');
				this.scheduleSaveStatusReset();
			} catch (error) {
				const dismissed = draft && !this.editor?.contentEl.isConnected;
				if (this.target === target && !this.closed) {
					if (error instanceof ExternalChangeError || (overwrite && dismissed)) this.showConflict();
					else {
						this.savingStats = this.uiDirty;
						this.setSaveState(draft && !this.uiDirty ? 'idle' : 'error');
					}
				}
				if (this.closed || (dismissed && (overwrite || !this.externalConflict))) {
					new Notice('健身记录未能保存，请检查数据文件。');
				}
				throw error instanceof ExternalChangeError ? error : new Error('保存失败，请检查文件后重试。' + (error instanceof Error ? error.message : ''));
			} finally {
				this.queuedSaveCount--;
			}
		};
		const result = this.saveChain.then(save);
		this.saveChain = result.catch(() => undefined);
		return result;
	}

	private setSaveState(state: typeof this.saveState): void {
		this.saveState = state;
		this.updateSaveFeedback();
	}

	private updateSaveFeedback(): void {
		this.containerEl.querySelectorAll<HTMLElement>('.fr-save-status').forEach(status => this.renderSaveStatus(status));
	}

	private renderSaveStatus(status: HTMLElement): void {
		status.empty();
		status.removeClass('is-saving', 'is-saved', 'is-error');
		const sidebar = this.compactLayout ? this.mobileHeatmapOpen : this.savingStats && !this.data?.ui.rightCollapsed;
		if (this.saveState === 'idle' || sidebar !== !!status.closest('.fr-sidebar')) return;
		if (this.saveState === 'saved' && status.closest('.fr-main')?.querySelector('.fr-filter-feedback:not([hidden])')) return;
		status.addClass(`is-${this.saveState}`);
		status.createSpan({ text: this.saveState === 'saving' ? '保存中…' : this.saveState === 'saved' ? '已保存' : '保存失败' });
		if (this.saveState === 'error') {
			const retry = createButton(status, { text: '重试', variant: 'ghost' });
			retry.addEventListener('click', () => {
				// 重试会立即替换状态节点，提前将焦点交给仍可见的控件。
				const key = sidebar ? 'stats-range' : this.compactLayout ? 'stats-toggle' : 'stats-expand';
				this.findFocus(key)?.focus({ preventScroll: true });
				this.persist();
			});
		}
	}

	private scheduleSaveStatusReset(): void {
		if (this.saveStatusTimer !== null) window.clearTimeout(this.saveStatusTimer);
		this.saveStatusTimer = window.setTimeout(() => {
			this.saveStatusTimer = null;
			if (this.saveState === 'saved') this.setSaveState('idle');
		}, 1800);
	}

	private invalidateTimelineCache(): void {
		this.recordSearchTextCache = new WeakMap<FitnessRecord, string>();
		this.actionIndex = this.data ? buildActionIndex(this.data.sections) : new Map();
	}
}

function createRecord(columns: FitnessColumn[]): FitnessRecord {
	const cells: Record<string, CellValue> = {};
	for (const column of columns) cells[column.id] = defaultValueForColumn(column.type, column.id);
	return {
		id: createId('record'),
		cells,
	};
}

function defaultValueForColumn(type: FitnessColumn['type'], id = ''): CellValue {
	if (id === 'date' || type === 'date') return formatLocalDate(new Date());
	if (type === 'checkbox') return false;
	if (type === 'number') return null;
	if (type === 'multi-tag') return [];
	return '';
}

function createId(seed: string): string {
	const base = seed.trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-|-$/g, '') || 'item';
	return `${base}-${Date.now().toString(36)}`;
}

type ActionIndex = Map<string, FitnessAction>;

function buildActionIndex(sections: FitnessSection[]): ActionIndex {
	const index: ActionIndex = new Map();
	for (const section of sections) {
		for (const action of section.actions) index.set(action.id, action);
	}
	return index;
}

function getIndexedActionName(actionIndex: ActionIndex, entry: WorkoutEntry): string {
	return (entry.actionId ? actionIndex.get(entry.actionId)?.name : undefined) ?? entry.action;
}

function getActionIcon(actionIndex: ActionIndex, entry: WorkoutEntry): string {
	const action = entry.actionId ? actionIndex.get(entry.actionId) : undefined;
	return action?.icon?.trim() || DEFAULT_ACTION_ICON;
}

function rangeLabel(days: HeatmapDays): string {
	return days === 'all' ? '全部' : `近 ${days} 天`;
}

function parseHeatmapDays(value: string): HeatmapDays {
	if (value === 'all') return 'all';
	const numeric = Number(value);
	return HEATMAP_DAY_OPTIONS.includes(numeric as HeatmapDays) ? numeric as HeatmapDays : DEFAULT_HEATMAP_DAYS;
}

// 宿主悬停提示会对带 aria-label 的元素调用 HTMLElement.isShown，SVG 没有这个方法。
function labelChart(parent: HTMLElement, svg: SVGSVGElement, id: string, text: string): void {
	parent.createSpan({ text, attr: { id } }).hidden = true;
	svg.setAttribute('aria-labelledby', id);
}

function resetSvgMuscleRegions(svg: SVGSVGElement): void {
	for (const item of Array.from(svg.querySelectorAll<SVGElement>('#fitness-heatmap-regions-front > *, #fitness-heatmap-regions-back > *'))) {
		item.classList.add('fr-svg-muscle-source');
		item.style.removeProperty('fill');
		item.style.removeProperty('stroke');
		item.style.setProperty('opacity', '1');
		Array.from(item.querySelectorAll('title')).forEach((title) => title.remove());
	}
}

function findSvgMuscleRegion(parent: HTMLElement, regionId: string): SVGElement | null {
	return parent.querySelector<SVGElement>(`#${CSS.escape(regionId)}`)
		?? parent.querySelector<SVGElement>(`[inkscape\\:label="${cssAttrEscape(regionId)}"]`);
}

function muscleAtPoint(maps: HTMLElement, x: number, y: number): SVGPathElement | undefined {
	const point = new DOMPoint(x, y);
	for (const path of Array.from(maps.querySelectorAll<SVGPathElement>('path.fr-muscle-region'))) {
		const matrix = path.getScreenCTM();
		if (matrix && path.isPointInFill(point.matrixTransform(matrix.inverse()))) return path;
	}
	return undefined;
}

function bindMuscleMapInput(maps: HTMLElement, openDetail: (id: string) => void): () => void {
	const doc = maps.ownerDocument;
	const controller = new AbortController();
	const { signal } = controller;
	let lastPointerWasTouch = false;
	let tap: { pointerId: number; x: number; y: number; region?: SVGPathElement; released: boolean } | undefined;
	const cancel = () => { tap = undefined; };

	// 浏览器可能在按下时就把目标吸附到相邻路径，只有原始坐标能区分密集的肌群。
	doc.addEventListener('pointerdown', event => {
		// 第二根手指也可能落在图外。
		cancel();
		lastPointerWasTouch = event.pointerType === 'touch';
		if (!lastPointerWasTouch || !event.isPrimary || !maps.contains(event.target as Node)) return;
		const { pointerId, clientX: x, clientY: y } = event;
		tap = { pointerId, x, y, region: muscleAtPoint(maps, x, y), released: false };
	}, { capture: true, signal });
	const track = (event: PointerEvent) => {
		if (!tap || event.pointerId !== tap.pointerId) return;
		if (Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 10) cancel();
		else if (event.type === 'pointerup') tap.released = true;
	};
	maps.addEventListener('pointermove', track, { signal });
	maps.addEventListener('pointerup', track, { signal });
	maps.addEventListener('pointercancel', cancel, { signal });
	maps.addEventListener('contextmenu', cancel, { signal });
	doc.addEventListener('scroll', event => {
		if (tap && (event.target as Node).contains(maps)) cancel();
	}, { capture: true, signal });

	// 只由 click 打开一次详情。部分 WebView 的合成点击不带 pointerType。
	maps.addEventListener('click', event => {
		const touch = tap;
		cancel();
		let region: SVGElement | null | undefined;
		if (event.pointerType === 'touch' || (!event.pointerType && event.detail > 0 && lastPointerWasTouch)) {
			if (!touch?.released || (event.pointerType && touch.pointerId !== event.pointerId)) return;
			region = touch.region;
		} else {
			region = (event.target as Element).closest<SVGElement>('.fr-muscle-region');
		}
		if (region?.dataset.muscleId && maps.contains(region)) openDetail(region.dataset.muscleId);
	}, { signal });
	return () => controller.abort();
}

function cssAttrEscape(value: string): string {
	return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function getSortedRecords(data: FitnessData): FitnessRecord[] {
	const sortedColumn = data.columns.find((column) => column.sort !== 'none' && (column.type === 'date' || column.type === 'number'));
	if (!sortedColumn) {
		return [...data.records].sort((a, b) => String(b.cells.date ?? '').localeCompare(String(a.cells.date ?? '')));
	}
	return [...data.records].sort((a, b) => {
		const av = a.cells[sortedColumn.id];
		const bv = b.cells[sortedColumn.id];
		const left = typeof av === 'number' ? av : String(av ?? '');
		const right = typeof bv === 'number' ? bv : String(bv ?? '');
		if (left === right) return 0;
		const result = left > right ? 1 : -1;
		return sortedColumn.sort === 'asc' ? result : -result;
	});
}

function applyWorkoutPayload(record: FitnessRecord, payload: SaveWorkoutPayload, editing: boolean): void {
	const { cells } = record;
	const first = getRecordEntries(record)[0];
	const next = payload.actions[0];
	// 旧记录可能没有日期或沿用过去的分类名。只有调整首项才需要重算分类。
	if (payload.date) cells.date = payload.date;
	if (!editing || (first && getWorkoutEntryKey(first)) !== (next && getWorkoutEntryKey(next))) cells.section = payload.section;
	if (!editing || first || next) cells.actions = payload.actions.map((entry) => ({ ...entry }));
	if (!editing || cells.weight != null || payload.weight !== null) cells.weight = payload.weight;
	for (const key of ['sleepHours', 'weather', 'rating'] as const) {
		const value = payload[key];
		if (value !== null) cells[key] = value;
		else if (!editing || cells[key] != null) delete cells[key];
	}
	if (!editing || cells.notes != null || payload.notes) cells.notes = payload.notes;
}

function groupRecordsByDate(records: FitnessRecord[]): { date: string; records: FitnessRecord[] }[] {
	const groups = new Map<string, FitnessRecord[]>();
	for (const record of records) {
		const date = String(record.cells.date ?? '未填写日期');
		const group = groups.get(date);
		if (group) group.push(record);
		else groups.set(date, [record]);
	}
	return Array.from(groups, ([date, items]) => ({ date, records: items }));
}

function formatDateLabel(date: string): string {
	const now = new Date();
	const today = formatLocalDate(now);
	const previous = new Date(now);
	previous.setDate(now.getDate() - 1);
	const yesterday = formatLocalDate(previous);
	if (date === today) return '今天';
	if (date === yesterday) return '昨天';
	return date;
}

function formatWeekday(date: string): string {
	const value = new Date(`${date}T00:00:00`);
	if (Number.isNaN(value.getTime())) return '';
	return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][value.getDay()] ?? '';
}

function formatShortDate(date: string, showYear: boolean): string {
	const parts = date.split('-');
	if (parts.length !== 3) return date;
	return `${showYear ? parts[0] + '/' : ''}${Number(parts[1])}/${Number(parts[2])}`;
}

function cleanSectionName(value: CellValue): string {
	return String(value || '训练').replace(/[\s_-]+$/g, '');
}

// 日志的 25em 单行阈值外预留内边距和滚动条。两栏合计至少 50em。
const LOG_MIN_EM = 28;
const SIDEBAR_MIN_EM = 22;

function isCompactWidth(width: number, fontSize: number): boolean {
	return width <= Math.max(800, (LOG_MIN_EM + SIDEBAR_MIN_EM) * fontSize);
}

function readStoredSidebarWidth(): number {
	const saved = Number(localStorage.getItem('fitness-record-heatmap-width'));
	return Number.isFinite(saved) && saved > 0 ? saved : DEFAULT_SIDEBAR_WIDTH;
}

function clampSidebarWidth(width: number, availableWidth: number, fontSize: number): number {
	const min = Math.min(380, Math.round(SIDEBAR_MIN_EM * Math.max(16, fontSize)));
	const max = Math.max(min, Math.min(820, availableWidth - Math.ceil(LOG_MIN_EM * fontSize)));
	return Math.min(max, Math.max(min, Math.round(width)));
}
