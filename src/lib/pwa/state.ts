import { sanitizePwaToken } from './environment.ts';

export type PwaStatus = 'disabled' | 'unsupported' | 'idle' | 'registering' | 'ready' | 'error';

export interface PwaState {
	enabled: boolean;
	status: PwaStatus;
	updateAvailable: boolean;
	updateDismissed: boolean;
	activating: boolean;
	updateActivated: boolean;
	activatedVersion: string | null;
	needsReload: boolean;
	reloading: boolean;
	dirty: boolean;
	busy: boolean;
	unsavedBlocked: boolean;
	online: boolean;
	reconnected: boolean;
	standalone: boolean;
	iosDevice: boolean;
	installPromptAvailable: boolean;
	installDismissed: boolean;
	installed: boolean;
	peerUpdateAvailable: boolean;
	error: string | null;
}

export interface PwaStateInit {
	enabled: boolean;
	browser?: boolean;
	supported?: boolean;
	online?: boolean;
	standalone?: boolean;
	iosDevice?: boolean;
}

export function createInitialPwaState(init: PwaStateInit): PwaState {
	const enabled = init.enabled === true;
	const browser = init.browser !== false;
	const supported = init.supported !== false;
	const status: PwaStatus = !enabled || !browser ? 'disabled' : supported ? 'idle' : 'unsupported';
	return {
		enabled,
		status,
		updateAvailable: false,
		updateDismissed: false,
		activating: false,
		updateActivated: false,
		activatedVersion: null,
		needsReload: false,
		reloading: false,
		dirty: false,
		busy: false,
		unsavedBlocked: false,
		online: init.online !== false,
		reconnected: false,
		standalone: init.standalone === true,
		iosDevice: init.iosDevice === true,
		installPromptAvailable: false,
		installDismissed: false,
		installed: false,
		peerUpdateAvailable: false,
		error: null
	};
}

export type PwaEvent =
	| { type: 'REGISTER_START' }
	| { type: 'REGISTER_READY' }
	| { type: 'REGISTER_FAILED'; message: string }
	| { type: 'UPDATE_WAITING' }
	| { type: 'UPDATE_DISMISSED' }
	| { type: 'ACTIVATE_REQUESTED' }
	| { type: 'ACTIVATE_BLOCKED_UNSAVED'; preserveDismissal?: boolean }
	| { type: 'ACTIVATE_SENT' }
	| { type: 'ACTIVATE_FAILED' }
	| { type: 'UPDATE_ACTIVATED'; version?: string | null }
	| { type: 'RELOAD_REQUESTED' }
	| { type: 'RELOAD_BLOCKED_UNSAVED' }
	| { type: 'DIRTY_CHANGED'; dirty: boolean }
	| { type: 'BUSY_CHANGED'; busy: boolean }
	| { type: 'ONLINE_CHANGED'; online: boolean }
	| { type: 'CONNECTIVITY_NOTICE_DISMISSED' }
	| { type: 'STANDALONE_CHANGED'; standalone: boolean }
	| { type: 'INSTALL_PROMPT_AVAILABLE' }
	| { type: 'INSTALL_PROMPT_CLEARED' }
	| { type: 'INSTALL_DISMISSED' }
	| { type: 'APP_INSTALLED' }
	| { type: 'PEER_UPDATE_AVAILABLE' }
	| { type: 'PEER_UPDATE_ACTIVATING' }
	| { type: 'PEER_UPDATE_ACTIVATED'; version?: string | null }
	| { type: 'PEER_ACTIVATION_BLOCKED' }
	| { type: 'PEER_UPDATE_DISMISSED' };

function normalizeActivatedVersion(value: unknown): string | null {
	if (typeof value !== 'string' || value.trim() === '') return null;
	return sanitizePwaToken(value, 'unknown');
}

function sanitizeError(message: string): string {
	return sanitizePwaToken(message, 'registration-failed', 160);
}

export function reducePwaState(state: PwaState, event: PwaEvent): PwaState {
	if (!state.enabled) return state;
	switch (event.type) {
		case 'REGISTER_START':
			return state.status === 'registering'
				? state
				: { ...state, status: 'registering', error: null };
		case 'REGISTER_READY':
			return state.status === 'ready' && state.error === null
				? state
				: { ...state, status: 'ready', error: null };
		case 'REGISTER_FAILED':
			return { ...state, status: 'error', error: sanitizeError(event.message) };
		case 'UPDATE_WAITING':
			if (state.needsReload || state.reloading) return state;
			return {
				...state,
				status: 'ready',
				updateAvailable: true,
				updateDismissed: false,
				unsavedBlocked: false
			};
		case 'UPDATE_DISMISSED':
			if (state.activating || state.reloading) return state;
			if (!state.updateAvailable && !state.needsReload && !state.unsavedBlocked) return state;
			return { ...state, updateDismissed: true, unsavedBlocked: false };
		case 'ACTIVATE_REQUESTED':
			if (!state.updateAvailable || state.activating || state.needsReload || state.reloading) {
				return state;
			}
			if (state.dirty || state.busy) {
				return { ...state, activating: false, unsavedBlocked: true, updateDismissed: false };
			}
			return { ...state, activating: true, unsavedBlocked: false, updateDismissed: false };
		case 'ACTIVATE_BLOCKED_UNSAVED':
			return {
				...state,
				activating: false,
				unsavedBlocked: true,
				updateDismissed: event.preserveDismissal ? state.updateDismissed : false
			};
		case 'ACTIVATE_SENT':
			if (state.activating && !state.unsavedBlocked && !state.updateDismissed) return state;
			return { ...state, activating: true, unsavedBlocked: false, updateDismissed: false };
		case 'ACTIVATE_FAILED':
			return {
				...state,
				activating: false,
				unsavedBlocked: false,
				error: 'update-activation-failed'
			};
		case 'UPDATE_ACTIVATED': {
			const version = normalizeActivatedVersion(event.version);
			if (state.needsReload && (version === null || state.activatedVersion === version)) {
				return state;
			}
			return {
				...state,
				status: 'ready',
				updateAvailable: false,
				updateDismissed: false,
				activating: false,
				updateActivated: true,
				activatedVersion: version ?? state.activatedVersion,
				needsReload: true,
				unsavedBlocked: state.dirty || state.busy,
				reloading: false
			};
		}
		case 'RELOAD_REQUESTED':
			if (state.dirty || state.busy) return { ...state, unsavedBlocked: true, activating: false };
			if (!state.needsReload || state.reloading) return state;
			return { ...state, reloading: true };
		case 'RELOAD_BLOCKED_UNSAVED':
			return { ...state, unsavedBlocked: true };
		case 'DIRTY_CHANGED':
			if (state.dirty === event.dirty) {
				if (!event.dirty && !state.busy && state.unsavedBlocked && !state.activating) {
					return { ...state, unsavedBlocked: false };
				}
				return state;
			}
			return {
				...state,
				dirty: event.dirty,
				unsavedBlocked:
					event.dirty || state.busy ? state.unsavedBlocked || state.needsReload : false
			};
		case 'BUSY_CHANGED':
			if (state.busy === event.busy) return state;
			if (event.busy) {
				return {
					...state,
					busy: true,
					unsavedBlocked: state.unsavedBlocked || state.needsReload
				};
			}
			return {
				...state,
				busy: false,
				unsavedBlocked: state.dirty || state.activating ? state.unsavedBlocked : false
			};
		case 'ONLINE_CHANGED':
			if (state.online === event.online) return state;
			return { ...state, online: event.online, reconnected: event.online };
		case 'CONNECTIVITY_NOTICE_DISMISSED':
			return state.reconnected ? { ...state, reconnected: false } : state;
		case 'STANDALONE_CHANGED':
			if (state.standalone === event.standalone) return state;
			return {
				...state,
				standalone: event.standalone,
				installPromptAvailable: event.standalone ? false : state.installPromptAvailable
			};
		case 'INSTALL_PROMPT_AVAILABLE':
			if (state.installed || state.standalone) return state;
			return { ...state, installPromptAvailable: true, installDismissed: false };
		case 'INSTALL_PROMPT_CLEARED':
			return state.installPromptAvailable ? { ...state, installPromptAvailable: false } : state;
		case 'INSTALL_DISMISSED':
			return {
				...state,
				installPromptAvailable: false,
				installDismissed: true
			};
		case 'APP_INSTALLED':
			return {
				...state,
				installed: true,
				installPromptAvailable: false,
				installDismissed: true
			};
		case 'PEER_UPDATE_AVAILABLE':
			if (state.needsReload || state.reloading) return state;
			return { ...state, updateAvailable: true, peerUpdateAvailable: true };
		case 'PEER_UPDATE_ACTIVATING':
			if (state.needsReload || state.reloading) return state;
			return {
				...state,
				updateAvailable: true,
				activating: true,
				unsavedBlocked: false,
				updateDismissed: false
			};
		case 'PEER_UPDATE_ACTIVATED':
			return reducePwaState(state, {
				type: 'UPDATE_ACTIVATED',
				version: event.version
			});
		case 'PEER_ACTIVATION_BLOCKED':
			return {
				...state,
				activating: false,
				unsavedBlocked:
					state.updateAvailable || state.peerUpdateAvailable || state.needsReload
						? true
						: state.unsavedBlocked,
				updateDismissed: false
			};
		case 'PEER_UPDATE_DISMISSED':
			if (!state.updateAvailable && !state.needsReload) return state;
			if (state.dirty || state.unsavedBlocked || state.activating || state.needsReload)
				return state;
			return { ...state, updateDismissed: true };
	}
}

export const PWA_COPY = {
	updateAvailable: 'A new version is available. Reload to use it.',
	updateActivating: 'Updating the app...',
	updateUnsaved: 'You have unsaved changes. Save or discard them before reloading.',
	updateBusy: 'An operation is still running. Wait for it to finish before reloading.',
	updateReloadReady: 'Update ready. Reload to finish.',
	reloadLabel: 'Reload',
	laterLabel: 'Later',
	offline:
		'You are offline. Cached views may still be available; network requests resume when you reconnect.',
	online: 'You are back online.',
	installTitle: 'Install app',
	installMessage: 'Install this app for quick access from your home screen.',
	installLabel: 'Install',
	installDismissLabel: 'Not now',
	iosInstallTitle: 'Install on iPhone or iPad',
	iosInstallMessage: 'In Safari, tap Share, then choose Add to Home Screen.',
	iosDismissLabel: 'Dismiss'
} as const;

export type UpdateToastKind = 'available' | 'activating' | 'unsaved' | 'busy' | 'reload-ready';

export interface UpdateToast {
	kind: UpdateToastKind;
	message: string;
	version: string | null;
	canReload: boolean;
	canDismiss: boolean;
	reloadLabel: string;
	laterLabel: string;
}

export function selectUpdateToast(state: PwaState): UpdateToast | null {
	if (!state.enabled || state.status === 'disabled') return null;
	const hasUpdate = state.updateAvailable || state.needsReload || state.activating;
	if (!hasUpdate) return null;

	if (state.unsavedBlocked) {
		if (state.updateDismissed) return null;
		const busyOnly = state.busy && !state.dirty;
		return {
			kind: busyOnly ? 'busy' : 'unsaved',
			message: busyOnly ? PWA_COPY.updateBusy : PWA_COPY.updateUnsaved,
			version: state.activatedVersion,
			canReload: false,
			canDismiss: !state.activating && !state.reloading,
			reloadLabel: PWA_COPY.reloadLabel,
			laterLabel: PWA_COPY.laterLabel
		};
	}
	if (state.needsReload) {
		if (state.updateDismissed) return null;
		return {
			kind: 'reload-ready',
			message: PWA_COPY.updateReloadReady,
			version: state.activatedVersion,
			canReload: !state.reloading,
			canDismiss: !state.reloading,
			reloadLabel: PWA_COPY.reloadLabel,
			laterLabel: PWA_COPY.laterLabel
		};
	}
	if (state.updateDismissed) return null;
	if (state.activating) {
		return {
			kind: 'activating',
			message: PWA_COPY.updateActivating,
			version: null,
			canReload: false,
			canDismiss: false,
			reloadLabel: PWA_COPY.reloadLabel,
			laterLabel: PWA_COPY.laterLabel
		};
	}
	return {
		kind: 'available',
		message: PWA_COPY.updateAvailable,
		version: null,
		canReload: true,
		canDismiss: true,
		reloadLabel: PWA_COPY.reloadLabel,
		laterLabel: PWA_COPY.laterLabel
	};
}

export type InstallCta =
	| {
			kind: 'prompt';
			title: string;
			message: string;
			installLabel: string;
			dismissLabel: string;
	  }
	| {
			kind: 'ios';
			title: string;
			message: string;
			dismissLabel: string;
	  };

export function selectInstallCta(state: PwaState): InstallCta | null {
	if (
		!state.enabled ||
		state.status === 'disabled' ||
		state.installed ||
		state.standalone ||
		state.installDismissed
	) {
		return null;
	}
	if (state.installPromptAvailable) {
		return {
			kind: 'prompt',
			title: PWA_COPY.installTitle,
			message: PWA_COPY.installMessage,
			installLabel: PWA_COPY.installLabel,
			dismissLabel: PWA_COPY.installDismissLabel
		};
	}
	if (state.iosDevice) {
		return {
			kind: 'ios',
			title: PWA_COPY.iosInstallTitle,
			message: PWA_COPY.iosInstallMessage,
			dismissLabel: PWA_COPY.iosDismissLabel
		};
	}
	return null;
}

export interface ConnectivityNotice {
	kind: 'offline' | 'online';
	message: string;
}

export function selectConnectivityNotice(state: PwaState): ConnectivityNotice | null {
	if (!state.enabled || state.status === 'disabled') return null;
	if (!state.online) return { kind: 'offline', message: PWA_COPY.offline };
	if (state.reconnected) return { kind: 'online', message: PWA_COPY.online };
	return null;
}
