import { Scope, type App, type Modal } from 'obsidian';
import { confirmDialog, createModalActions, initializeModal } from '@reman/obsidian-ui';

export function initializeFitnessModal(modal: Modal, title: string, ...classes: string[]) {
	initializeModal(modal, title, 'fr-modal-body', 'fr-modal', ...classes);
}

// Obsidian 的弹窗快捷键先于 DOM 捕获执行。只在行内改名或实际写入期间接管 Esc。
export function captureModalEscape(modal: Modal, cancel?: () => void) {
	const { keymap } = modal.app;
	const scope = new Scope(modal.scope);
	scope.register([], 'Escape', event => {
		if (!event.isComposing && !event.repeat) cancel?.();
		return false;
	});
	keymap.pushScope(scope);
	return () => keymap.popScope(scope);
}

export function setConflictPending(content: HTMLElement, pending: boolean) {
	const submit = content.querySelector<HTMLButtonElement>('.fr-modal-actions :is(.mod-cta, .mod-warning)');
	if (submit) submit.disabled = pending;
}

export function showSubmitError(content: HTMLElement, error: unknown) {
	if (!content.isConnected) return;
	if (content.closest('.fr-modal-body')?.querySelector('.fr-state-banner')) {
		// 提交期间发现冲突时，公共表单会先解除写入锁，再调用错误处理。
		setConflictPending(content, true);
		return;
	}
	const message = content.querySelector<HTMLElement>('.fr-submit-error') ??
		content.createDiv({ cls: 'fr-submit-error', attr: { role: 'alert' } });
	message.setText(error instanceof Error ? error.message : '未能保存，请重试。');
	content.querySelector('.fr-modal-actions')?.before(message);
	message.scrollIntoView({ block: 'nearest' });
}

export function renderModalActions(content: HTMLElement, onCancel: () => void, onConfirm: () => void | Promise<void>) {
	return createModalActions(content, {
		cls: 'fr-modal-actions', cancelText: '取消', confirmText: '保存', onCancel, onConfirm, onError: error => showSubmitError(content, error),
	});
}

let deleteMessageId = 0;

export function confirmDelete(
	app: App, prompt: { title: string; message: string; confirmLabel?: string },
	onConfirm: () => Promise<void>, onOpen?: (modal: Modal) => void,
) {
	let content: HTMLElement;
	return confirmDialog(app, {
		title: prompt.title, message: prompt.message, onConfirm, cancelText: '取消', confirmText: '删除', danger: true,
		initialize: (modal, text) => {
			initializeFitnessModal(modal, text, 'fr-confirm-delete-modal');
			content = modal.contentEl;
			onOpen?.(modal);
			// 公共确认框在 initialize 返回后创建正文和按钮。
			queueMicrotask(() => {
				const description = content.querySelector<HTMLElement>('.fr-confirm-delete-message');
				const confirm = content.querySelector<HTMLButtonElement>('.fr-confirm-delete-actions .mod-warning');
				if (!description || !confirm) return;
				description.id = 'fr-delete-message-' + ++deleteMessageId;
				confirm.setAttribute('aria-describedby', description.id);
				if (prompt.confirmLabel) confirm.setAttribute('aria-label', prompt.confirmLabel);
			});
		},
		onError: error => showSubmitError(content, error),
		messageClass: 'fr-confirm-delete-message',
		actionsClass: 'fr-modal-actions fr-confirm-delete-actions',
	});
}

// 公共组件负责定位与关闭。短横屏时把高度限制在触发器两侧较大的空白区域内。
export function fitPopover(anchor: HTMLElement, panel: HTMLElement) {
	const win = anchor.ownerDocument.defaultView ?? window;
	const viewport = win.visualViewport;
	const measure = () => {
		const { top, bottom } = anchor.getBoundingClientRect();
		const edge = viewport?.offsetTop ?? 0;
		const height = viewport?.height ?? win.innerHeight;
		// 与公共浮层的视口内缩 8px 和锚点间隙 4px 一致。
		const space = Math.max(top - edge, edge + height - bottom) - 12;
		panel.style.setProperty('--fr-popup-space', Math.max(1, Math.floor(space)) + 'px');
	};
	const resize = new win.ResizeObserver(measure);
	const stop = () => {
		resize.disconnect();
		anchor.ownerDocument.removeEventListener('scroll', measure, true);
		win.removeEventListener('resize', measure);
		viewport?.removeEventListener('resize', measure);
		viewport?.removeEventListener('scroll', measure);
	};
	const observe = new win.MutationObserver(() => {
		stop();
		if (panel.hidden) return;
		measure();
		resize.observe(anchor);
		anchor.ownerDocument.addEventListener('scroll', measure, true);
		win.addEventListener('resize', measure);
		viewport?.addEventListener('resize', measure);
		viewport?.addEventListener('scroll', measure);
	});
	observe.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
	return () => { observe.disconnect(); stop(); };
}
