import {
	bindActionMenu, bindEnterSubmit, clearFieldError, closeMenusIn, closePopoversIn, createButton, createFields, createEmptyState,
	createForm, createFormSection, createIconButton, createList, createModalActions, createPopover,
	createSearchInput, createTabs, createToolbar, releaseSubmission, showFieldError,
} from '@reman/obsidian-ui';
import { captureModalEscape, fitPopover, initializeFitnessModal, renderModalActions, setConflictPending, showSubmitError } from './ui';
import { App, Modal, Notice, setIcon, Setting } from 'obsidian';
import { ACTION_ICON_SUBFOLDER, LUCIDE_ACTION_ICON_OPTIONS, loadLocalActionIcons, normalizeActionIcon, renderActionIcon } from './icons';
import { dailyReading, isBodyWeight, isRating, isSleepHours, isWeather, WEATHER_ICONS, type Weather } from './daily-record';
import { formatLocalDate, parseLocalDate, validateTrainingValue } from './input-utils';
import { MUSCLES, type ColumnType, type FitnessAction, type FitnessColumn, type FitnessSection, type WorkoutEntry } from './types';
import type { WorkoutHistory } from './workout-history';
import { buildActionContexts, getEntrySection, workoutDrafts, findActionById, getWorkoutEntryKey, getWorkoutEntryName } from './workout-entry';

const { createInput, createTextarea, createField, createSelect } = createFields('fitness-record');
let tabsSequence = 0;

export type SaveWorkoutPayload = {
	date: string;
	section: string;
	actions: WorkoutEntry[];
	weight: number | null;
	sleepHours: number | null;
	weather: Weather | null;
	rating: number | null;
	notes: string;
};

export class TextPromptModal extends Modal {
	private value = '';
	private destroyForm?: () => void;

	constructor(
		app: ConstructorParameters<typeof Modal>[0],
		private title: string,
		private placeholder: string,
		private onSubmit: (value: string) => void,
		initialValue = '',
	) {
		super(app);
		this.value = initialValue;
	}

	onOpen(): void {
		initializeFitnessModal(this, this.title);
		const { contentEl } = this;
		contentEl.empty();

		const input = createInput(contentEl, { label: this.placeholder, value: this.value });
		this.destroyForm = createForm(contentEl, {
			fields: { value: input }, enter: input,
			actionsClass: 'fr-modal-actions', cancelText: '取消', confirmText: '保存',
			validate: { value: v => v.trim() ? undefined : '请输入内容' },
			onCancel: () => this.close(),
			onSubmit: ({ value }) => {
				this.onSubmit(value.trim());
				this.close();
			},
		}).destroy;
		queueMicrotask(() => { if (input.isConnected) input.focus(); });
	}

	onClose(): void {
		this.destroyForm?.();
		this.destroyForm = undefined;
		this.contentEl.empty();
	}
}

abstract class FitnessEditor extends Modal {
	onDismiss?: () => void;
	protected cleanup: Array<() => void> = [];

	protected clearPage() {
		closeMenusIn(this.contentEl);
		closePopoversIn(this.contentEl);
		for (const dispose of this.cleanup.splice(0).reverse()) dispose();
	}

	onClose(): void {
		this.clearPage();
		releaseSubmission(this.contentEl);
		this.contentEl.empty();
		this.onDismiss?.();
	}
}

// 标签切换只替换对应面板的内容，保留按钮的焦点和横向滚动位置。
function sectionTabs(parent: HTMLElement, sections: FitnessSection[], active: string, onChange: (section: FitnessSection) => void) {
	const tabs = createTabs(parent, {
		prefix: 'fr-section-' + ++tabsSequence,
		label: '运动分类', listClass: 'fr-workout-tabs', buttonClass: 'fr-library-tab-button',
		items: sections.map((section, i) => ({ id: String(i), label: section.name })),
		value: String(Math.max(0, sections.findIndex(section => section.id === active))),
		onChange: id => {
			captionSize.disconnect();
			caption.hidden = true;
			tabs.tabs[Number(id)].button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
			onChange(sections[Number(id)]);
		},
	});
	// 触摸没有悬停提示。仅在点选的标签被截断时，将全名放到标签栏下方。
	const caption = parent.createDiv({ cls: 'fr-section-caption rm-description', attr: { 'aria-hidden': 'true' } });
	tabs.list.after(caption);
	caption.hidden = true;
	const updateCaption = () => {
		const { button } = tabs.tabs[Number(tabs.value)];
		caption.hidden = button.scrollWidth <= button.clientWidth;
	};
	const captionSize = new ResizeObserver(updateCaption);
	let touch = false;
	tabs.list.onpointerdown = event => { touch = event.pointerType === 'touch'; };
	const showTouchCaption = (event: MouseEvent) => {
		if (!touch || !event.detail) return;
		const { button } = tabs.tabs[Number(tabs.value)];
		button.removeAttribute('title');
		caption.setText(button.textContent ?? '');
		captionSize.observe(button);
		updateCaption();
	};
	tabs.list.addEventListener('click', showTouchCaption);
	for (const { button } of tabs.tabs) {
		const showFullName = () => {
			const shown = !caption.hidden && button.getAttribute('aria-selected') === 'true';
			if (!shown && button.scrollWidth > button.clientWidth) button.title = button.textContent ?? '';
			else button.removeAttribute('title');
		};
		button.onmouseenter = button.onfocus = showFullName;
	}
	const selected = tabs.tabs[Number(tabs.value)].button;
	queueMicrotask(() => {
		if (selected.isConnected) tabs.list.scrollLeft = Math.max(0, selected.getBoundingClientRect().left - tabs.list.getBoundingClientRect().left + tabs.list.scrollLeft - (tabs.list.clientWidth - selected.offsetWidth) / 2);
	});
	return {
		tabs: tabs.tabs,
		get value() { return tabs.value; },
		destroy() {
			tabs.list.onpointerdown = null;
			tabs.list.removeEventListener('click', showTouchCaption);
			captionSize.disconnect();
			tabs.destroy();
		},
	};
}

const muscleGroups: [string, string[]][] = [
	['胸肩', ['pectoralis-major', 'anterior-deltoid', 'middle-deltoid', 'posterior-deltoid']],
	['手臂', ['biceps-brachii', 'triceps-brachii', 'forearm-flexors']],
	['背部', ['latissimus-dorsi', 'trapezius', 'erector-spinae']],
	['核心', ['serratus-anterior', 'rectus-abdominis', 'obliques']],
	['下肢', ['quadriceps', 'hamstrings', 'gluteus', 'calves']],
	['有氧', ['cardio']],
];

export class ActionLibraryModal extends FitnessEditor {
	private activeSectionId: string;
	private query = '';
	private scroll = 0;
	private origin = '';

	constructor(app: App, private sections: FitnessSection[], private actionIconFolder: string,
		private onChange: (sections: FitnessSection[]) => Promise<void>) {
		super(app);
		this.activeSectionId = sections[0]?.id ?? '';
	}

	onOpen(): void {
		initializeFitnessModal(this, '运动库', 'fr-action-library-modal');
		this.library();
	}

	private page(title: string, cls: string) {
		this.clearPage();
		const { contentEl } = this;
		this.titleEl.setText(title);
		contentEl.querySelector('.fr-library-page')?.remove();
		contentEl.querySelector('.fr-submit-error')?.remove();
		contentEl.scrollTop = 0;
		const page = contentEl.createDiv({ cls: 'fr-library-page ' + cls });
		if (cls !== 'fr-library-home') {
			const back = createButton(page, { text: '返回运动库', icon: 'chevron-left', variant: 'ghost', cls: 'fr-back' });
			back.onclick = () => this.library();
			// 冲突提示跨页面保留，等本次同步渲染创建新的操作栏后再禁用提交。
			if (contentEl.querySelector('.fr-state-banner')) queueMicrotask(() => setConflictPending(page, true));
		}
		return page;
	}

	private async commit(sections: FitnessSection[]) {
		await this.onChange(sections);
		if (!this.contentEl.isConnected) return;
		this.sections = sections;
		if (!sections.some(s => s.id === this.activeSectionId)) this.activeSectionId = sections[0]?.id ?? '';
		this.library();
	}

	private changeActions(section: FitnessSection, actions: FitnessAction[]) {
		return this.commit(this.sections.map(s => s === section ? { ...s, actions } : s));
	}

	private library(): void {
		const page = this.page('运动库', 'fr-library-home');
		const tools = createToolbar(page, '运动库操作', 'fr-library-tools');
		const search = createSearchInput(tools, {
			label: '搜索运动项目', placeholder: '搜索名称、说明或肌群', value: this.query, delay: 120,
			onInput: value => { this.query = value; },
			onSearch: () => update(),
		});
		this.cleanup.push(search.destroy);
		// 公共搜索框已消费清空查询的 Esc。空查询仍需允许宿主弹窗退出。
		search.input.addEventListener('keydown', event => {
			if (event.key !== 'Escape' || event.isComposing || event.repeat || event.defaultPrevented
				|| event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || search.input.value) return;
			event.preventDefault();
			event.stopPropagation();
			this.close();
		});
		const manage = createIconButton(tools, 'tags', '管理标签', 'fr-library-tab-add');
		manage.onclick = () => {
			this.origin = 'manage';
			this.scroll = this.contentEl.scrollTop;
			this.manageSections();
		};
		const groups = page.createDiv();
		const tabs = this.sections.length ? sectionTabs(groups, this.sections, this.activeSectionId, section => {
			this.activeSectionId = section.id;
			update();
		}) : undefined;
		if (tabs) this.cleanup.push(tabs.destroy);
		const results = page.createDiv();
		const entries = this.sections.flatMap(section => section.actions.map(action => ({ section, action })));
		const contexts = buildActionContexts(this.sections);
		const list = createList(results, {
			label: '运动项目', cls: 'fr-library-grid', rowClass: 'fr-library-action',
			items: entries.filter(item => item.section.id === this.activeSectionId), key: item => item.action.id, emptyText: '没有匹配的运动项目',
			render: (row, { section, action }) => {
				row.dataset.actionId = action.id;
				const edit = createButton(row, { text: '', variant: 'ghost', cls: 'fr-library-edit' });
				const title = edit.createSpan({ cls: 'fr-library-title' });
				renderActionIcon(this.app, title.createSpan({ cls: 'fr-action-icon' }), this.actionIconFolder, action.icon);
				const context = contexts.get('id:' + action.id);
				const label = context ? action.name + ' · ' + context : action.name;
				const caption = title.createSpan({ cls: 'fr-library-caption' });
				caption.createSpan({ cls: 'fr-library-name', text: action.name });
				caption.createSpan({ cls: context && context !== section.name ? 'fr-entry-category' : 'fr-search-category', text: context ?? section.name });
				if (action.description) {
					const desc = edit.createSpan({ cls: 'fr-library-desc', text: action.description });
					desc.onmouseenter = () => { desc.title = desc.scrollHeight > desc.clientHeight ? action.description : ''; };
				}
				const remember = () => {
					this.scroll = this.contentEl.scrollTop;
					this.origin = action.id;
				};
				edit.onclick = () => { remember(); this.editAction(section, action, context); };
				const more = createIconButton(row, 'ellipsis', label + '操作', 'fr-library-more');
				return bindActionMenu(more, () => [[{
					label: '删除运动项目', icon: 'trash-2', danger: true,
					run: () => { remember(); this.removeAction(section, action, label); },
				}]]);
			},
		});
		this.cleanup.push(list.destroy);
		const add = createButton(results, { text: '新增运动项目', icon: 'plus', variant: 'ghost', cls: 'fr-library-add' });
		add.onclick = () => {
			const section = this.sections.find(s => s.id === this.activeSectionId);
			if (!section) return;
			this.scroll = this.contentEl.scrollTop;
			this.origin = 'add';
			this.editAction(section);
		};
		const update = () => {
			const query = this.query.trim().toLowerCase();
			const section = this.sections.find(s => s.id === this.activeSectionId);
			groups.hidden = !!query;
			page.toggleClass('is-searching', !!query);
			add.hidden = !!query || !section;
			const matches = entries.filter(({ action, section }) => {
				if (!query) return section.id === this.activeSectionId;
				const muscles = MUSCLES.filter(m => action.muscles.includes(m.id)).map(m => m.name);
				return [section.name, action.name, action.description, ...muscles].join(' ').toLowerCase().includes(query);
			});
			list.setItems(matches);
			const empty = results.querySelector<HTMLElement>('.rm-collection-empty');
			if (empty) empty.setText(query ? '没有匹配的运动项目' : section ? '当前标签下暂无运动项目' : '请先在「管理标签」中新增标签');
			const panel = tabs?.tabs[Number(tabs.value)].panel;
			if (panel && !query) panel.append(results);
			else page.append(results);
		};
		update();
		this.contentEl.scrollTop = this.scroll;
		const target = Array.from(page.querySelectorAll<HTMLElement>('.fr-library-action'))
			.find(el => el.dataset.actionId === this.origin)?.querySelector<HTMLElement>('.fr-library-edit');
		if (this.origin) (target ?? (this.origin === 'manage' ? manage : add.hidden ? search.input : add)).focus({ preventScroll: true });
	}

	private removeAction(section: FitnessSection, action: FitnessAction, label: string): void {
		const page = this.page('删除运动项目', 'fr-library-confirm');
		page.createDiv({ cls: 'fr-confirm-delete-message', text: `确定从运动库删除「${label}」吗？历史训练记录仍会保留。` });
		const actions = createModalActions(page, {
			cls: 'fr-modal-actions', cancelText: '取消', confirmText: '删除', danger: true,
			onCancel: () => this.library(),
			onConfirm: () => this.changeActions(section, section.actions.filter(item => item !== action)),
			onError: error => showSubmitError(page, error),
		});
		actions.confirm.setAttribute('aria-label', '删除' + label);
		actions.cancel.focus();
	}

	private editAction(section: FitnessSection, action?: FitnessAction, context?: string) {
		// 标题栏不参与正文滚动。超长分类只在标题中预览，完整名称放在可滚动的表单内。
		const title = action ? '编辑运动项目' : '新增运动项目';
		const category = context ?? section.name;
		const chars = Array.from(category);
		const long = chars.length > 16;
		const suffix = action && !context ? '' : ' · ' + (long ? chars.slice(0, 6).join('') + '…' : category);
		const page = this.page(title + suffix, 'fr-action-editor');
		const top = page.createDiv({ cls: 'fr-action-top' });
		if (long) page.createDiv({ cls: 'rm-description', text: '所属分类 · ' + category });
		const name = createInput(top, { fieldClass: 'fr-form-row', label: '名称', value: action?.name, placeholder: '例如卧推' });
		let icon = normalizeActionIcon(action?.icon);
		const iconField = createField(top, '图标');
		const trigger = createIconButton(iconField.field, 'image', '更换图标', 'fr-change-icon');
		trigger.id = iconField.controlId;
		const preview = () => renderActionIcon(this.app, trigger, this.actionIconFolder, icon);
		preview();
		const picker = createPopover(trigger, '选择图标');
		this.cleanup.push(picker.destroy, fitPopover(trigger, picker.panel));
		iconField.field.addEventListener('focusout', event => {
			if (event.relatedTarget && !iconField.field.contains(event.relatedTarget as Node)) picker.close();
		});
		picker.panel.addClass('fr-icon-popover');
		const grid = picker.panel.createDiv({ cls: 'fr-icon-picker' });
		const options = new Map<string, HTMLButtonElement>();
		const addOption = (key: string, label: string) => {
			const button = createButton(grid, { text: '', variant: 'ghost', cls: 'fr-icon-option' });
			button.setAttribute('aria-label', label);
			button.setAttribute('aria-pressed', String(key === icon));
			renderActionIcon(this.app, button, this.actionIconFolder, key);
			options.set(key, button);
			button.onclick = () => {
				options.get(icon)?.setAttribute('aria-pressed', 'false');
				icon = key;
				button.setAttribute('aria-pressed', 'true');
				preview();
				picker.close();
				trigger.focus({ preventScroll: true });
			};
		};
		for (const [key, label] of Object.entries(LUCIDE_ACTION_ICON_OPTIONS)) addOption(key, label);
		const hint = picker.panel.createEl('details', { cls: 'fr-icon-picker-hint' });
		hint.createEl('summary', { text: '如何添加本地图标' });
		hint.createDiv({ text: `将 SVG、PNG、WebP 或 JPEG 放入插件目录下的 ${ACTION_ICON_SUBFOLDER}/，再重新打开项目编辑页。` });
		const loading = picker.panel.createDiv({ cls: 'fr-icon-picker-hint', attr: { role: 'status' } });
		const status = loading.createSpan();
		const retry = createButton(loading, { text: '重试', variant: 'ghost', size: 'sm' });
		retry.hidden = true;
		const loadIcons = async () => {
			if (retry.disabled || !page.isConnected) return;
			retry.disabled = true;
			status.setText('正在读取本地图标…');
			try {
				const local = await loadLocalActionIcons(this.app, this.actionIconFolder);
				if (!page.isConnected) return;
				for (const item of local) addOption(item.id, item.name);
				loading.remove();
			} catch {
				if (!page.isConnected) return;
				status.setText('本地图标读取失败，请检查目录后重试。');
				retry.hidden = retry.disabled = false;
			}
		};
		retry.onclick = loadIcons;
		void loadIcons();
		const muscles = new Set(action?.muscles);
		const muscleSection = createFormSection(page, { title: '目标肌群', cls: 'fr-target-muscles' });
		for (const [label, ids] of muscleGroups) {
			const row = muscleSection.body.createDiv({ cls: 'fr-muscle-group', attr: { role: 'group', 'aria-label': label } });
			row.createSpan({ text: label, cls: 'fr-group-name' });
			const chips = row.createDiv({ cls: 'fr-pill-list' });
			for (const m of MUSCLES.filter(m => ids.includes(m.id))) {
				const chip = createButton(chips, { text: m.name, variant: 'ghost', cls: 'fr-tag' });
				chip.setAttribute('aria-pressed', String(muscles.has(m.id)));
				chip.onclick = () => {
					if (muscles.has(m.id)) muscles.delete(m.id);
					else muscles.add(m.id);
					chip.setAttribute('aria-pressed', String(muscles.has(m.id)));
				};
			}
		}
		const description = createTextarea(page, {
			fieldClass: 'fr-form-row', label: '说明', value: action?.description, rows: 2, placeholder: '器械、姿势要点或备注',
		});
		const form = createForm(page, {
			fields: { name, description }, enter: name, validate: { name: v => v.trim() ? undefined : '请输入运动项目名称' },
			actionsClass: 'fr-modal-actions', cancelText: '取消', confirmText: '保存',
			onCancel: () => this.library(), onError: error => showSubmitError(page, error),
			onSubmit: values => {
				const next = { ...action, id: action?.id ?? createId(values.name), name: values.name.trim(),
					description: values.description.trim(), icon, muscles: [...muscles] };
				this.origin = next.id;
				return this.changeActions(section, action ? section.actions.map(a => a === action ? next : a) : [...section.actions, next]);
			},
		});
		this.cleanup.push(form.destroy);
		name.focus();
	}


	private manageSections() {
		const page = this.page('管理标签', 'fr-section-manager');
		let drafts = this.sections.slice();
		const inputs = new Map<string, HTMLInputElement>();
		const issue = (value: string, except?: string) => !value ? '请输入标签名称'
			: drafts.some(s => s.id !== except && inputs.get(s.id)?.value.trim() === value) ? '标签名称重复' : '';
		const list = createList(page, {
			items: drafts, key: section => section.id, label: '标签名称', rowClass: 'fr-section-manager-row',
			emptyText: '请添加一个标签',
			render: (row, section) => {
				const rename = createButton(row, { text: section.name, variant: 'ghost', cls: 'fr-section-name' });
				const input = createInput(row, { label: '标签名称 · ' + section.name, value: section.name, fieldClass: 'fr-section-input' });
				inputs.set(section.id, input);
				const more = section.actions.length ? null : createIconButton(row, 'ellipsis', section.name + '标签操作');
				const field = input.parentElement!;
				field.hidden = true;
				const displayName = (name: string) => {
					input.value = name;
					rename.setText(name);
					input.labels?.[0]?.setText('标签名称 · ' + name);
					more?.setAttribute('aria-label', name + '标签操作');
				};
				let release: (() => void) | undefined;
				const releaseEscape = () => { release?.(); release = undefined; };
				const cancel = () => {
					displayName(rename.textContent ?? section.name);
					clearFieldError(input);
					rename.hidden = false;
					rename.focus();
					field.hidden = true;
				};
				input.onfocus = () => { release ??= captureModalEscape(this, cancel); };
				rename.onclick = () => {
					rename.hidden = true;
					field.hidden = false;
					input.focus();
					input.select();
				};
				const finish = () => {
					if (issue(input.value.trim(), section.id)) return;
					displayName(input.value.trim());
					field.hidden = true;
					rename.hidden = false;
				};
				input.onblur = () => { releaseEscape(); finish(); };
				input.onkeydown = event => {
					if (event.isComposing || !['Enter', 'Escape'].includes(event.key)) return;
					event.stopPropagation();
					event.preventDefault();
					if (event.key === 'Escape') return cancel();
					const message = issue(input.value.trim(), section.id);
					if (message) return void showFieldError(input, message);
					finish();
					rename.focus();
				};
				if (!more) {
					row.createSpan({ text: section.actions.length + ' 项', cls: 'fr-section-count' });
					return releaseEscape;
				}
				const unbind = bindActionMenu(more, () => [[{
					label: '删除空标签', icon: 'trash-2', danger: true,
					run: () => {
						drafts = drafts.filter(s => s !== section);
						inputs.delete(section.id);
						list.setItems(drafts);
						pending.focus();
					},
				}]]);
				return () => { releaseEscape(); unbind(); };
			},
		});
		this.cleanup.push(list.destroy);
		const bottom = page.createDiv({ cls: 'fr-section-manager-add' });
		const pending = createInput(bottom, { label: '新增标签', placeholder: '新增标签', fieldClass: 'fr-section-input' });
		const add = createButton(bottom, { text: '新增', variant: 'ghost', icon: 'plus' });
		const addPending = () => {
			const name = pending.value.trim();
			const error = issue(name);
			if (error) {
				showFieldError(pending, error);
				return false;
			}
			drafts = [...drafts, { id: createId(name), name, collapsed: false, actions: [] }];
			list.setItems(drafts);
			pending.value = '';
			pending.focus();
			return true;
		};
		add.onclick = () => { addPending(); };
		this.cleanup.push(bindEnterSubmit(pending, add));
		renderModalActions(page, () => this.library(), () => {
			for (const draft of drafts) {
				const input = inputs.get(draft.id)!;
				const error = issue(input.value.trim(), draft.id);
				if (!error) continue;
				// 有冲突时定位到正在编辑的行，避免选中另一个同名的只读标签。
				if (input.parentElement!.hidden) continue;
				return void showFieldError(input, error);
			}
			if ((pending.value.trim() || !drafts.length) && !addPending()) return;
			return this.commit(drafts.map(s => ({ ...s, name: inputs.get(s.id)!.value.trim() })));
		});
		(page.querySelector<HTMLElement>('.fr-section-name') ?? pending).focus();
	}
}

const metrics = [
	['sets', '组数'], ['reps', '每组次数'], ['weight', '重量 (kg)'], ['duration', '时长 (min)'],
] as const;
type Metric = typeof metrics[number][0];
type WorkoutRow = { row: HTMLElement; inputs: Map<Metric, HTMLInputElement> };

function firstVisibleMetric(row?: Element | null) {
	return row && Array.from(row.querySelectorAll('input')).find(input => input.getClientRects().length);
}

export class WorkoutRecordModal extends FitnessEditor {
	private drafts: Map<string, WorkoutEntry>;
	private contexts: Map<string, string>;
	private repeated = new Map<string, string[]>();
	private removed = new Map<string, HTMLButtonElement | null>();
	private rows = new Map<string, WorkoutRow>();
	private picker = new Map<string, HTMLButtonElement>();
	private weather: Weather | null;
	private updateTraining!: () => void;

	constructor(
		app: App,
		private sections: FitnessSection[],
		private actionIconFolder: string,
		private onSubmit: (payload: SaveWorkoutPayload) => Promise<void>,
		private initial: Partial<SaveWorkoutPayload> & { previousWeight?: number | null; copyFromDate?: string } = {},
		private mode: 'create' | 'copy' | 'edit' = 'create',
		private history: WorkoutHistory = { byActionKey: new Map(), recentActionKeys: [] },
	) {
		super(app);
		this.drafts = workoutDrafts(initial.actions ?? []);
		this.contexts = buildActionContexts(sections, initial.actions);
		// 首行以动作标识为键，后续同动作的行有各自的草稿键。
		for (const [key, entry] of this.drafts) {
			const actionKey = getWorkoutEntryKey(entry);
			if (key === actionKey) continue;
			const group = this.repeated.get(actionKey) ?? [actionKey];
			group.push(key);
			this.repeated.set(actionKey, group);
		}
		this.weather = isWeather(initial.weather) ? initial.weather : null;
	}

	private get hasTraining() {
		return this.drafts.size > this.removed.size;
	}

	private clearEmptyError() {
		this.contentEl.querySelector('.fr-empty-error')?.remove();
	}

	onOpen(): void {
		const { initial, contentEl } = this;
		const reading = dailyReading(initial.weight, initial.sleepHours);
		const title = this.mode === 'create' ? '添加新记录' : this.mode === 'copy' ? '复制到今天' : this.hasTraining ? '编辑训练记录'
			: reading ? '编辑' + reading.name + '记录' : initial.notes?.trim() ? '编辑备注'
				: this.weather ? '编辑天气记录' : isRating(initial.rating) ? '编辑评分' : '编辑记录';
		initializeFitnessModal(this, title, 'fr-workout-modal');
		if (this.mode === 'copy' && initial.copyFromDate) {
			contentEl.createDiv({ cls: 'rm-description', text: '复制自 ' + initial.copyFromDate });
		}
		const meta = contentEl.createDiv({ cls: 'fr-workout-meta', attr: { role: 'group', 'aria-label': '当日信息' } });
		const date = createInput(meta, {
			label: '日期', type: 'date', value: initial.date ?? formatLocalDate(new Date()), inputClass: 'fr-date-picker',
		});
		date.onclick = () => {
			try { date.showPicker?.(); } catch { /* 部分宿主只支持点击日期控件自带的日历图标。 */ }
		};
		this.renderWeather(meta);
		const weight = createInput(meta, {
			label: '体重 (kg)', type: 'number', min: 0, step: 'any', value: String(initial.weight ?? ''),
			placeholder: isBodyWeight(initial.previousWeight) ? '上次 ' + initial.previousWeight : '可选',
		});
		const sleep = createInput(meta, {
			label: '睡眠 (h)', type: 'number', min: 0, max: 24, step: 'any', value: String(initial.sleepHours ?? ''), placeholder: '如 7.5',
		});
		sleep.inputMode = weight.inputMode = 'decimal';
		const rating = createSelect(meta, {
			label: '评分', value: isRating(initial.rating) ? String(initial.rating) : '',
			choices: { 1: '★', 2: '★★', 3: '★★★', 4: '★★★★', 5: '★★★★★', '': '—' },
		});
		for (const option of Array.from(rating.options)) option.setAttribute('aria-label', option.value ? option.value + ' 星' : '未评分');
		rating.prepend(rating.options[rating.options.length - 1]);
		rating.value = String(initial.rating ?? '');
		const updateRating = () => rating.toggleClass('is-empty', !rating.value);
		rating.onchange = updateRating;
		updateRating();

		const training = this.renderTraining();
		const notes = createTextarea(contentEl, {
			fieldClass: 'fr-workout-notes', label: '备注', value: initial.notes, rows: 2, placeholder: '训练感受、状态或特殊说明',
		});
		// 日期本身不算记录内容。数值格式仍交给对应字段校验。
		const hasContent = () => Boolean(this.hasTraining || this.weather || weight.value || sleep.value || rating.value || notes.value.trim());
		const changed = () => {
			if (hasContent() || weight.validity.badInput || sleep.validity.badInput) this.clearEmptyError();
		};
		for (const field of [weight, sleep, rating, notes]) {
			field.addEventListener('input', changed);
			this.cleanup.push(() => field.removeEventListener('input', changed));
		}
		const form = createForm(contentEl, {
			fields: { date, weight, sleep, rating, notes },
			validate: {
				date: v => date.validity.valid && (v ? parseLocalDate(v) : this.mode === 'edit' && !initial.date)
					? undefined : '请选择日期',
				weight: v => weight.validity.badInput || (v && !isBodyWeight(Number(v))) ? '体重应大于 0' : undefined,
				sleep: v => sleep.validity.badInput || (v && !isSleepHours(Number(v))) ? '请填 0 到 24 小时' : undefined,
			},
			actionsClass: 'fr-modal-actions', cancelText: '取消', confirmText: '保存',
			onCancel: () => this.close(), onError: error => showSubmitError(contentEl, error),
			onSubmit: values => {
				if (!hasContent()) {
					this.clearEmptyError();
					const error = contentEl.createDiv({
						cls: 'fr-empty-error', attr: { role: 'alert' }, text: '请填写当日信息、备注或选择运动项目',
					});
					form.actions.before(error);
					error.scrollIntoView({ block: 'nearest' });
					return;
				}
				const actions = this.readTraining();
				if (!actions) return;
				return this.onSubmit({
					date: values.date, section: actions.length ? getEntrySection(this.sections, actions[0], this.mode === 'copy' ? initial.section : '') : '',
					actions, weight: values.weight ? Number(values.weight) : null, sleepHours: values.sleep ? Number(values.sleep) : null,
					rating: values.rating ? Number(values.rating) : null, weather: this.weather,
					notes: values.notes === initial.notes ? initial.notes : values.notes.trim(),
				}).then(() => this.close());
			},
		});
		this.cleanup.push(form.destroy);
		this.installTrainingJump(training, form.confirm);
	}

	// 选择多项时不打断操作，仅在训练量滚出正文可见区时提供入口。
	private installTrainingJump(list: HTMLElement, confirm: HTMLButtonElement) {
		const actions = confirm.parentElement!;
		const jump = createButton(actions, { text: '', variant: 'ghost', size: 'sm', cls: 'fr-training-jump' });
		confirm.before(jump);
		const count = jump.createSpan({ cls: 'fr-training-count' });
		jump.createSpan({ cls: 'fr-training-separator', text: ' · ' });
		jump.createSpan({ text: '填写训练量' });
		jump.hidden = true;
		const firstInput = () => firstVisibleMetric(list.querySelector('.fr-workout-entry'));
		jump.onclick = () => {
			const input = firstInput();
			input?.focus({ preventScroll: true });
			input?.scrollIntoView({ block: 'center' });
		};
		const update = () => {
			const input = firstInput();
			const hidden = !input || (input.getBoundingClientRect().top < actions.getBoundingClientRect().top
				&& list.getBoundingClientRect().bottom > this.contentEl.getBoundingClientRect().top);
			jump.hidden = hidden;
			if (!hidden) {
				const text = '已选 ' + (this.drafts.size - this.removed.size) + ' 项';
				if (count.textContent !== text) {
					count.setText(text);
					jump.setAttribute('aria-label', text + ' · 填写训练量');
				}
			}
		};
		const observer = new ResizeObserver(update);
		observer.observe(this.contentEl);
		observer.observe(list);
		observer.observe(this.contentEl.querySelector('.fr-workout-block')!);
		this.contentEl.addEventListener('scroll', update);
		this.cleanup.push(() => {
			observer.disconnect();
			this.contentEl.removeEventListener('scroll', update);
		});
	}

	private renderWeather(meta: HTMLElement) {
		const { field, controlId } = createField(meta, '天气', 'fr-weather-field');
		const trigger = createButton(field, { text: '', variant: 'ghost', cls: 'fr-weather-trigger' });
		trigger.id = controlId;
		const valueIcon = trigger.createSpan({ attr: { 'aria-hidden': 'true' } });
		setIcon(trigger.createSpan({ attr: { 'aria-hidden': 'true' } }), 'chevron-down');
		const popup = createPopover(trigger, '选择天气');
		this.cleanup.push(popup.destroy, fitPopover(trigger, popup.panel));
		const menu = popup.panel;
		menu.addClass('fr-weather-menu');
		const caption = menu.createDiv({ cls: 'fr-weather-caption rm-description', attr: { 'aria-hidden': 'true' } });
		const choices: (Weather | null)[] = [...Object.keys(WEATHER_ICONS).filter(isWeather), null];
		const options = choices.map(value => {
			const option = value ? createIconButton(menu, WEATHER_ICONS[value], value)
				: createButton(menu, { text: '清除天气', variant: 'ghost', cls: 'fr-weather-clear' });
			option.onclick = () => {
				this.weather = value;
				if (value) this.clearEmptyError();
				update();
				popup.close();
				trigger.focus({ preventScroll: true });
			};
			return option;
		});
		const update = () => {
			trigger.setAttribute('aria-label', '天气，' + (this.weather ?? '未记录'));
			trigger.toggleClass('is-empty', !this.weather);
			if (this.weather) setIcon(valueIcon, WEATHER_ICONS[this.weather]);
			else valueIcon.setText('—');
			caption.setText(this.weather ? '已选 · ' + this.weather : '未记录');
			options.forEach((item, i) => item.setAttribute('aria-pressed', String(choices[i] === this.weather)));
		};
		update();
		const focusChoice = () => {
			if (!menu.hidden) options[this.weather ? choices.indexOf(this.weather) : 0].focus({ preventScroll: true });
		};
		trigger.addEventListener('click', focusChoice);
		field.addEventListener('focusout', event => {
			if (event.relatedTarget && !field.contains(event.relatedTarget as Node)) popup.close();
		});
		const clearIndex = options.length - 1;
		let returnIndex = clearIndex - 3;
		field.onkeydown = event => {
			if (menu.hidden) {
				if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
				popup.open();
				focusChoice();
			} else {
				const index = options.indexOf(event.target as HTMLButtonElement);
				if (index < 0) return;
				// 九宫格按实际行列移动。清除按钮独占一行，向上返回先前所在列。
				let next = index;
				switch (event.key) {
					case 'Home': next = 0; break;
					case 'End': next = clearIndex; break;
					case 'ArrowLeft': if (index % 3) next--; break;
					case 'ArrowRight': if (index < clearIndex && index % 3 < 2) next++; break;
					case 'ArrowUp': if (index >= 3) next = index === clearIndex ? returnIndex : index - 3; break;
					case 'ArrowDown': next = Math.min(clearIndex, index + 3); break;
					default: return;
				}
				if (next === clearIndex && index !== clearIndex) returnIndex = clearIndex - 3 + index % 3;
				options[next].focus();
			}
			event.preventDefault();
			event.stopPropagation();
		};
	}

	private renderTraining() {
		const { body } = createFormSection(this.contentEl, { title: '运动项目', cls: 'fr-workout-block' });
		const hint = body.createDiv({ cls: 'fr-workout-hint', text: '只记当日信息或备注时，可跳过运动项目' });
		const training = createFormSection(this.contentEl, { title: '训练量', cls: 'fr-workout-block' });
		const more = createButton(training.actions, { text: '全部指标', variant: 'ghost', size: 'sm' });
		const source = training.body.createDiv({ cls: 'fr-training-source' });
		source.createSpan({ cls: 'rm-description', text: '已带入上次训练量' });
		const clear = createButton(source, { text: '清空带入值', variant: 'ghost', size: 'sm' });
		const list = training.body.createDiv({ cls: 'fr-workout-selected' });
		const releaseHistory = (input: HTMLInputElement) => {
			input.removeClass('fr-history-value');
			input.removeAttribute('aria-description');
		};
		// 容器查询先于 ResizeObserver 生效，先保护仍在编辑的字段，避免缩窄时失焦。
		const keepFocused = (event: FocusEvent) => {
			const input = event.target as HTMLInputElement;
			if (input.tagName !== 'INPUT') return;
			const row = input.closest<HTMLElement>('.fr-workout-entry');
			row?.removeClass(input.closest('.fr-metric-duration') ? 'fr-strength-row' : 'fr-time-row');
		};
		list.addEventListener('focusin', keepFocused);
		this.cleanup.push(() => list.removeEventListener('focusin', keepFocused));
		list.oninput = event => {
			const input = event.target as HTMLInputElement;
			if (!input.hasClass('fr-history-value')) return;
			releaseHistory(input);
			source.hidden = !list.querySelector('.fr-history-value');
		};
		clear.onclick = () => {
			const fields = list.querySelectorAll<HTMLInputElement>('.fr-history-value');
			fields.forEach(input => {
				input.value = '';
				clearFieldError(input);
				releaseHistory(input);
			});
			this.updateTraining();
			const first = fields[0];
			const target = first?.getClientRects().length ? first : firstVisibleMetric(first?.closest('.fr-workout-entry'));
			target?.focus();
		};
		const header = list.createDiv({ cls: 'fr-workout-columns', attr: { 'aria-hidden': 'true' } });
		header.createSpan({ text: '运动项目' });
		for (const [key, label] of metrics) header.createSpan({ text: label, cls: 'fr-metric-' + key });
		let expanded = false;
		more.onclick = () => {
			expanded = !expanded;
			this.updateTraining();
		};
		this.updateTraining = () => {
			hint.hidden = this.hasTraining;
			const counts = new Map<string, number>();
			const focused = list.ownerDocument.activeElement;
			let strength = false, timed = false, hasOptional = false;
			for (const [key, entry] of this.drafts) {
				if (this.removed.has(key)) continue;
				const actionKey = getWorkoutEntryKey(entry);
				counts.set(actionKey, (counts.get(actionKey) ?? 0) + 1);
				if (!this.rows.has(key)) this.rows.set(key, this.createRow(list, key, entry));
				const { row, inputs } = this.rows.get(key)!;
				if (!row.parentElement) list.append(row);
				const filled = (metric: Metric) => {
					const input = inputs.get(metric)!;
					return !!input.value || input.validity.badInput || input.getAttribute('aria-invalid') === 'true';
				};
				const hasStrength = filled('sets') || filled('reps') || filled('weight');
				const timedDefault = entry.actionId === 'plank' || entry.actionId === 'running'
					|| findActionById(this.sections, entry.actionId)?.muscles.includes('cardio');
				const hasTime = filled('duration') || (!hasStrength && !!timedDefault);
				// 额外保留仍有焦点的空字段，不用它替代该动作的常用指标。
				const showTime = hasTime || focused === inputs.get('duration');
				const showStrength = hasStrength || !hasTime || (focused?.tagName === 'INPUT' && row.contains(focused) && focused !== inputs.get('duration'));
				strength ||= showStrength;
				timed ||= showTime;
				hasOptional ||= !showStrength || !showTime;
				row.toggleClass('fr-time-row', !expanded && !showStrength);
				row.toggleClass('fr-strength-row', !expanded && !showTime);
			}
			for (const [key, button] of this.picker) {
				const count = counts.get(key) ?? 0;
				button.setAttribute('aria-pressed', String(count > 0));
				if (this.repeated.has(key)) {
					button.querySelector<HTMLElement>('.fr-pick-count')!.setText(count ? ' ×' + count : '');
					button.setAttribute('aria-description', count ? '定位到训练量，按行移除' : '恢复该动作的全部训练量');
				}
			}
			// 全部移除后仍可在原位置逐行恢复。
			training.root.hidden = !this.hasTraining && !Array.from(this.removed.values()).some(Boolean);
			header.hidden = !this.hasTraining;
			source.hidden = !list.querySelector('.fr-history-value');
			// 宽屏混合训练共用四列，窄屏按行展示常用指标。有输入或错误的列始终保留。
			more.hidden = !this.hasTraining || (!expanded && !hasOptional);
			more.toggleClass('fr-mixed-metrics', !expanded && strength && timed);
			more.setAttribute('aria-pressed', String(expanded));
			more.setText(expanded ? '常用指标' : '全部指标');
			list.toggleClass('is-time-only', !expanded && !strength);
			list.toggleClass('is-strength-only', !expanded && !timed);
		};
		// 表头随容器切到窄布局时隐藏。此时按现值重算每行常用指标，宽屏录入时保持列宽不变。
		const columns = new ResizeObserver(() => {
			if (!header.hidden && !header.getClientRects().length && !expanded) this.updateTraining();
		});
		columns.observe(header);
		this.cleanup.push(() => columns.disconnect());
		if (this.sections.length) {
			const first = this.initial.actions?.[0];
			const category = first ? getEntrySection(this.sections, first, this.initial.section) : this.initial.section;
			const active = this.sections.find(s => s.name === category) ?? this.sections[0];
			const tabs = sectionTabs(body, this.sections, active.id, section => populate(section));
			const recent = new Map(this.history.recentActionKeys.map((key, index) => [key, index]));
			const rank = (a: FitnessAction) => recent.get('id:' + a.id) ?? Infinity;
			const populate = (section: FitnessSection) => {
				const panel = tabs.tabs[Number(tabs.value)].panel;
				if (panel.childElementCount) return;
				const picker = panel.createDiv({ cls: 'fr-workout-picker' });
				if (!section.actions.length) createEmptyState(picker, { title: '当前标签下暂无运动项目' });
				for (const action of [...section.actions].sort((a, b) => rank(a) - rank(b))) {
					const key = 'id:' + action.id;
					const button = createButton(picker, { text: '', variant: 'ghost', cls: 'fr-pick-action' });
					this.picker.set(key, button);
					renderActionIcon(this.app, button.createSpan({ cls: 'fr-action-icon' }), this.actionIconFolder, action.icon);
					const label = button.createSpan({ cls: 'fr-workout-picker-name', text: action.name });
					const context = this.contexts.get(key);
					if (context) label.createSpan({ cls: 'fr-entry-category', text: context });
					if (this.repeated.has(key)) label.createSpan({ cls: 'fr-pick-count' });
					setIcon(button.createSpan({ cls: 'fr-check', attr: { 'aria-hidden': 'true' } }), 'check');
					button.onclick = () => this.toggleAction(action, key);
				}
				this.updateTraining();
			};
			this.cleanup.push(tabs.destroy);
			populate(active);
		} else {
			createEmptyState(body, { title: '请在运动库中添加运动项目' });
			this.updateTraining();
		}
		body.append(hint);
		return list;
	}

	private toggleAction(action: FitnessAction, key: string) {
		const group = this.repeated.get(key);
		if (group) {
			const first = group.find(k => !this.removed.has(k));
			if (first) return this.focusEntry(first);
			this.restoreEntries(group);
			return;
		}
		const cached = this.drafts.get(key);
		if (cached && !this.removed.has(key)) return this.removeEntry(key);
		const previous = this.history.byActionKey.get(key);
		// 单行动作重新选中时仍追加到末尾，与列表显示顺序一致。
		this.drafts.delete(key);
		this.drafts.set(key, cached ?? {
			actionId: action.id, action: action.name, sets: previous?.sets ?? null, reps: previous?.reps ?? null,
			weight: previous?.weight ?? null, duration: previous?.duration ?? null,
		});
		this.restoreEntries([key]);
	}

	private restoreEntries(keys: string[]) {
		for (const key of keys) {
			this.removed.get(key)?.replaceWith(this.rows.get(key)!.row);
			this.removed.delete(key);
		}
		this.clearEmptyError();
		this.updateTraining();
	}

	private focusEntry(key: string) {
		const { inputs } = this.rows.get(key)!;
		for (const input of inputs.values()) {
			if (input.getClientRects().length) return input.focus();
		}
	}

	private removeEntry(key: string, undo?: HTMLButtonElement) {
		const { row } = this.rows.get(key)!;
		this.removed.set(key, undo ?? null);
		if (undo) row.replaceWith(undo);
		else row.remove();
		this.updateTraining();
	}

	private createRow(parent: HTMLElement, key: string, entry: WorkoutEntry): WorkoutRow {
		const row = parent.createDiv({ cls: 'fr-workout-entry' });
		const group = this.repeated.get(getWorkoutEntryKey(entry));
		const title = getWorkoutEntryName(this.sections, entry) + (group ? '（' + (group.indexOf(key) + 1) + '）' : '');
		const context = this.contexts.get(getWorkoutEntryKey(entry));
		const name = context ? title + ' · ' + context : title;
		const label = row.createDiv({ cls: 'fr-workout-entry-name' });
		const action = findActionById(this.sections, entry.actionId);
		renderActionIcon(this.app, label.createSpan({ cls: 'fr-action-icon' }), this.actionIconFolder, action?.icon);
		const caption = label.createSpan({ text: title });
		if (context) caption.createSpan({ cls: 'fr-entry-category', text: context });
		const inputs = new Map<Metric, HTMLInputElement>();
		const fromHistory = this.history.byActionKey.has(key) && !this.initial.actions?.some(item => getWorkoutEntryKey(item) === key);
		for (const [metric, text] of metrics) {
			const integer = metric === 'sets' || metric === 'reps';
			const input = createInput(row, {
				fieldClass: 'fr-workout-number fr-metric-' + metric, label: text, type: 'number',
				min: 0, step: integer ? 1 : 'any', value: String(entry[metric] ?? ''),
			});
			input.inputMode = integer ? 'numeric' : 'decimal';
			input.setAttribute('aria-label', name + ' · ' + text);
			if (fromHistory && input.value) {
				input.addClass('fr-history-value');
				input.setAttribute('aria-description', '上次训练量');
			}
			inputs.set(metric, input);
		}
		const remove = createIconButton(row, 'x', '移除' + name, 'fr-workout-remove');
		remove.onclick = () => {
			// 没有在库条目的同名历史动作，无法通过选择器重新选回。
			if (group || (!action && context)) {
				const undo = createButton(parent, { text: '恢复' + name, variant: 'ghost', icon: 'undo-2', size: 'md' });
				undo.onclick = () => {
					this.restoreEntries([key]);
					this.focusEntry(key);
				};
				this.removeEntry(key, undo);
				undo.focus();
				return;
			}
			const next = row.nextElementSibling ?? row.previousElementSibling;
			this.removeEntry(key);
			const pick = this.picker.get(getWorkoutEntryKey(entry));
			const target = next?.querySelector<HTMLElement>('.fr-workout-remove')
				?? (pick?.closest('[hidden]') ? null : pick)
				?? this.contentEl.querySelector<HTMLElement>('[role="tab"][aria-selected="true"], textarea');
			target?.focus();
		};
		return { row, inputs };
	}

	private readTraining(): WorkoutEntry[] | undefined {
		const result: WorkoutEntry[] = [];
		for (const [key, entry] of this.drafts) {
			if (this.removed.has(key)) continue;
			const draft = { ...entry };
			for (const [metric, input] of this.rows.get(key)!.inputs) {
				const issue = input.validity.badInput ? '请输入数字'
					: validateTrainingValue(input.value, metric === 'sets' || metric === 'reps');
				if (issue) {
					showFieldError(input, issue);
					return;
				}
				draft[metric] = input.value ? input.valueAsNumber : null;
			}
			result.push(draft);
		}
		return result;
	}
}

export class ColumnModal extends Modal {
	private title: string;
	private type: ColumnType;
	private wrap: boolean;
	private sort: FitnessColumn['sort'];
	private suffix: string;

	constructor(
		app: ConstructorParameters<typeof Modal>[0],
		private onSubmit: (payload: Omit<FitnessColumn, 'id'>) => void,
		private onDelete?: () => void,
		private column?: FitnessColumn,
	) {
		super(app);
		this.title = column?.title ?? '新列';
		this.type = column?.type ?? 'text';
		this.wrap = column?.wrap ?? false;
		this.sort = column?.sort ?? 'none';
		this.suffix = column?.suffix ?? '';
	}

	onOpen(): void {
		initializeFitnessModal(this, this.column ? '列设置' : '新增列');
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl)
			.setName('标题')
			.addText((text) => text.setValue(this.title).onChange((value) => {
				this.title = value;
			}));

		new Setting(contentEl)
			.setName('类型')
			.addDropdown((dropdown) => {
				const options: Record<ColumnType, string> = {
					date: '日期',
					tag: '标签',
					'multi-tag': '多标签',
					text: '文本',
					number: '数字',
					link: '链接',
					checkbox: '复选框',
				};
				for (const [value, label] of Object.entries(options)) dropdown.addOption(value, label);
				dropdown.setValue(this.type).onChange((value) => {
					this.type = value as ColumnType;
					if (this.type !== 'date' && this.type !== 'number') this.sort = 'none';
				});
			});

		new Setting(contentEl)
			.setName('自动换行')
			.addToggle((toggle) => toggle.setValue(this.wrap).onChange((value) => {
				this.wrap = value;
			}));

		new Setting(contentEl)
			.setName('排序')
			.setDesc('仅日期和数字类型生效')
			.addDropdown((dropdown) => {
				dropdown.addOption('none', '不排序');
				dropdown.addOption('asc', '升序');
				dropdown.addOption('desc', '降序');
				dropdown.setValue(this.sort).onChange((value) => {
					this.sort = value as FitnessColumn['sort'];
				});
			});

		new Setting(contentEl)
			.setName('数字后缀')
			.addText((text) => text.setValue(this.suffix).onChange((value) => {
				this.suffix = value;
			}));

		const { actions } = renderModalActions(contentEl, () => this.close(), () => this.submit());
		if (this.column && !this.column.locked && this.onDelete) {
			const deleteButton = actions.createEl('button', { cls: 'fr-modal-danger', text: '删除列' });
			actions.prepend(deleteButton);
			deleteButton.addEventListener('click', () => {
				this.onDelete?.();
				this.close();
			});
		}
	}

	private submit(): void {
		const title = this.title.trim();
		if (!title) {
			new Notice('列标题不能为空');
			return;
		}
		this.onSubmit({
			title,
			type: this.type,
			wrap: this.wrap,
			sort: this.type === 'date' || this.type === 'number' ? this.sort : 'none',
			suffix: this.type === 'number' ? this.suffix.trim() : '',
			locked: this.column?.locked,
		});
		this.close();
	}
}

function createId(seed: string): string {
	const base = seed.trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-|-$/g, '') || 'item';
	return `${base}-${Date.now().toString(36)}`;
}
