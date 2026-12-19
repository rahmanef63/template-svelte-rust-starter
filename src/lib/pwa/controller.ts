import {
	PWA_CHANNEL_NAME,
	PWA_FLAG_STORAGE_KEY,
	PWA_SERVICE_WORKER_SCRIPT_PATH,
	PWA_SERVICE_WORKER_SCOPE_PATH,
	PWA_SERVICE_WORKER_URL,
	createActivateUpdateMessage,
	detectOnline,
	detectPwaCapabilities,
	detectStandalone,
	parsePwaChannelMessage,
	parseSafeFlag,
	parseUpdateActivatedMessage,
	resolveRegistrationPlan,
	sanitizePwaToken,
	selectOwnPwaRegistrations,
	writeSafeFlag,
	type ChannelLike,
	type MediaQueryLike,
	type PwaCapabilities,
	type PwaChannelDraft,
	type PwaChannelMessage,
	type RegistrationPlan,
	type ServiceWorkerLike,
	type ServiceWorkerRegistrationLike
} from './environment.ts';
import { createInitialPwaState, reducePwaState, type PwaEvent, type PwaState } from './state.ts';
import type { PwaListenerTarget, PwaRuntime } from './runtime.ts';
import type { PwaGuard } from './guard.ts';

const PEER_DIRTY_TTL_MS = 90_000;
const PEER_DIRTY_HEARTBEAT_MS = 10_000;

export interface InstallPromptEventLike {
	preventDefault?: () => void;
	prompt?: () => Promise<void>;
	userChoice?: Promise<{ outcome?: string }>;
}

export interface PwaControllerOptions {
	enabled: boolean;
	runtime: PwaRuntime;
	guard?: PwaGuard | null;
}

export type ActivateUpdateResult =
	'sent' | 'requested' | 'blocked-unsaved' | 'unavailable' | 'pending' | 'failed';

export type PromptInstallResult = 'accepted' | 'dismissed' | 'unavailable';

export interface UnregisterOwnOptions {
	confirm: boolean;
}

export interface UnregisterOwnResult {
	skipped: boolean;
	matched: number;
	unregistered: number;
}

export function isEditableFormTarget(target: unknown): boolean {
	if (!target || typeof target !== 'object') return false;
	const element = target as {
		tagName?: unknown;
		type?: unknown;
		disabled?: unknown;
		readOnly?: unknown;
		isContentEditable?: unknown;
	};
	if (typeof element.tagName !== 'string') return false;
	if (element.disabled === true || element.readOnly === true) return false;
	const tag = element.tagName.toUpperCase();
	if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
	if (tag === 'INPUT') {
		const inputType = typeof element.type === 'string' ? element.type.toLowerCase() : 'text';
		return !['button', 'submit', 'reset', 'image', 'hidden'].includes(inputType);
	}
	return element.isContentEditable === true;
}

function isManagedEditableTarget(target: unknown): boolean {
	if (!target || typeof target !== 'object') return false;
	const element = target as {
		closest?: (selector: string) => unknown;
		hasAttribute?: (name: string) => boolean;
	};
	try {
		if (typeof element.closest === 'function' && element.closest('[data-pwa-managed]')) return true;
		if (typeof element.hasAttribute === 'function' && element.hasAttribute('data-pwa-managed')) {
			return true;
		}
	} catch {
		// Detached or synthetic targets fall through to normal tracking.
	}
	return false;
}

interface RadioGroupKey {
	name: string;
	scope: unknown;
}

function radioGroupKey(target: unknown): RadioGroupKey | null {
	if (!target || typeof target !== 'object') return null;
	const element = target as {
		tagName?: unknown;
		type?: unknown;
		name?: unknown;
		form?: unknown;
		ownerDocument?: unknown;
	};
	if (typeof element.tagName !== 'string' || element.tagName.toUpperCase() !== 'INPUT') return null;
	if (typeof element.type !== 'string' || element.type.toLowerCase() !== 'radio') return null;
	if (typeof element.name !== 'string' || element.name.length === 0) return null;
	return { name: element.name, scope: element.form ?? element.ownerDocument ?? null };
}

interface EditableControlLike {
	tagName?: unknown;
	type?: unknown;
	value?: unknown;
	textContent?: unknown;
	innerText?: unknown;
	checked?: unknown;
	defaultChecked?: unknown;
	defaultValue?: unknown;
	selectedIndex?: unknown;
	multiple?: unknown;
	options?: unknown;
}

/**
 * Compares an editable control with its initial/default state so reverting a
 * checkbox, radio, select or input back to its default clears the dirty flag.
 */
export function isEditableChangeDirty(target: unknown): boolean {
	if (!isEditableFormTarget(target) || !target || typeof target !== 'object') return false;
	const element = target as EditableControlLike;
	const tag = (element.tagName as string).toUpperCase();
	if (tag === 'INPUT') {
		const inputType = typeof element.type === 'string' ? element.type.toLowerCase() : 'text';
		if (inputType === 'checkbox' || inputType === 'radio') {
			if (typeof element.checked === 'boolean') {
				const defaultChecked =
					typeof element.defaultChecked === 'boolean' ? element.defaultChecked : false;
				return element.checked !== defaultChecked;
			}
			if (typeof element.value === 'string') return element.value.length > 0;
			return true;
		}
		if (typeof element.value === 'string') {
			if (typeof element.defaultValue === 'string') {
				return element.value !== element.defaultValue;
			}
			return element.value.length > 0;
		}
		return true;
	}
	if (tag === 'TEXTAREA') {
		if (typeof element.value === 'string') {
			if (typeof element.defaultValue === 'string') {
				return element.value !== element.defaultValue;
			}
			return element.value.length > 0;
		}
		return true;
	}
	if (tag === 'SELECT') {
		const options = element.options;
		if (
			options &&
			typeof options === 'object' &&
			typeof (options as ArrayLike<unknown>).length === 'number' &&
			typeof element.selectedIndex === 'number'
		) {
			const list = Array.from(
				options as ArrayLike<{ defaultSelected?: unknown; selected?: unknown }>
			);
			if (element.multiple === true) {
				return list.some(
					(option) => Boolean(option?.selected) !== Boolean(option?.defaultSelected)
				);
			}
			let defaultIndex = list.findIndex((option) => option?.defaultSelected === true);
			if (defaultIndex === -1) defaultIndex = 0;
			return element.selectedIndex !== defaultIndex;
		}
		if (typeof element.value === 'string') return element.value.length > 0;
		return true;
	}
	if (typeof element.value === 'string') return element.value.length > 0;
	if (typeof element.textContent === 'string') return element.textContent.length > 0;
	if (typeof element.innerText === 'string') return element.innerText.length > 0;
	return true;
}

function isInstallPromptEvent(value: unknown): value is InstallPromptEventLike {
	if (!value || typeof value !== 'object') return false;
	return typeof (value as { prompt?: unknown }).prompt === 'function';
}

function errorMessage(error: unknown): string {
	if (error instanceof Error && error.message) return error.message;
	if (typeof error === 'string' && error) return error;
	return 'registration-failed';
}

function eventTarget(event: unknown): unknown {
	if (!event || typeof event !== 'object') return undefined;
	return (event as { target?: unknown }).target;
}

function eventData(event: unknown): unknown {
	if (!event || typeof event !== 'object') return event;
	if ('data' in event) return (event as { data?: unknown }).data;
	return event;
}

export class PwaController {
	readonly capabilities: PwaCapabilities;
	readonly registrationPlan: RegistrationPlan;

	private readonly runtime: PwaRuntime;
	private readonly tabId: string;
	private state: PwaState;
	private started = false;
	private registration: ServiceWorkerRegistrationLike | null = null;
	private installPromptEvent: InstallPromptEventLike | null = null;
	private channel: ChannelLike | null = null;
	private mediaQuery: MediaQueryLike | null = null;
	private announcedWaiting: ServiceWorkerLike | null = null;
	private watchedWorkers = new WeakSet<object>();
	private hasSeenController = false;
	private readonly guard: PwaGuard | null;
	private dirtyTargets = new Set<object>();
	private composingTargets = new Set<object>();
	private externalDirty = false;
	private peerDirtyTabs = new Map<string, number>();
	private dirtyHeartbeat: ReturnType<typeof setInterval> | null = null;
	private session = 0;
	private cleanupFns: Array<() => void> = [];
	private subscribers = new Set<(state: PwaState) => void>();

	constructor(options: PwaControllerOptions) {
		this.runtime = options.runtime;
		this.guard = options.guard ?? null;
		this.tabId = options.runtime.tabId || 'tab';
		this.capabilities = detectPwaCapabilities({
			enabled: options.enabled,
			browser: options.runtime.browser,
			prod: options.runtime.prod,
			secureContext: options.runtime.secureContext,
			origin: options.runtime.location?.origin,
			navigator: options.runtime.navigator,
			serviceWorker: options.runtime.serviceWorker,
			medias: options.runtime.media
		});
		this.registrationPlan = resolveRegistrationPlan({
			enabled: options.enabled,
			browser: options.runtime.browser,
			prod: options.runtime.prod,
			secureContext: options.runtime.secureContext,
			origin: options.runtime.location?.origin,
			navigator: options.runtime.navigator,
			serviceWorker: options.runtime.serviceWorker
		});
		this.state = createInitialPwaState({
			enabled: options.enabled,
			browser: options.runtime.browser,
			supported: this.capabilities.serviceWorkerSupported,
			online: this.capabilities.online,
			standalone: this.capabilities.standalone,
			iosDevice: this.capabilities.ios
		});
		this.hasSeenController = Boolean(options.runtime.serviceWorker?.controller);
	}

	getState(): PwaState {
		return this.state;
	}

	subscribe(listener: (state: PwaState) => void): () => void {
		this.subscribers.add(listener);
		return () => {
			this.subscribers.delete(listener);
		};
	}

	start(): void {
		if (this.started) return;
		this.started = true;
		const session = ++this.session;
		if (!this.state.enabled || !this.registrationPlan.shouldRegister) return;
		this.attachListeners();
		if (this.guard) {
			const unsubscribe = this.guard.subscribe(() => this.syncGuard());
			this.cleanupFns.push(unsubscribe);
			this.syncGuard();
		}
		this.updateDirtyHeartbeat();
		this.dispatch({ type: 'REGISTER_START' });
		const serviceWorker = this.runtime.serviceWorker;
		if (!serviceWorker) {
			this.dispatch({ type: 'REGISTER_FAILED', message: 'service-worker-unavailable' });
			return;
		}
		let registrationPromise: Promise<ServiceWorkerRegistrationLike>;
		try {
			registrationPromise = serviceWorker.register(
				this.registrationPlan.url,
				this.registrationPlan.options
			);
		} catch (error) {
			this.dispatch({ type: 'REGISTER_FAILED', message: errorMessage(error) });
			return;
		}
		registrationPromise
			.then((registration) => {
				if (!this.started || session !== this.session) return;
				this.onRegistered(registration);
			})
			.catch((error: unknown) => {
				if (!this.started || session !== this.session) return;
				this.dispatch({ type: 'REGISTER_FAILED', message: errorMessage(error) });
			});
	}

	stop(): void {
		if (!this.started) return;
		this.started = false;
		this.session += 1;
		this.stopDirtyHeartbeat();
		if (this.state.dirty) this.broadcast({ type: 'dirty-state', dirty: false });
		for (const cleanup of this.cleanupFns.splice(0)) {
			try {
				cleanup();
			} catch {
				// Listener cleanup is best effort during teardown.
			}
		}
		try {
			this.channel?.close?.();
		} catch {
			// Ignore channel close failures.
		}
		this.channel = null;
		this.mediaQuery = null;
		this.registration = null;
		this.announcedWaiting = null;
		this.watchedWorkers = new WeakSet<object>();
		this.dirtyTargets.clear();
		this.composingTargets.clear();
		this.externalDirty = false;
		this.peerDirtyTabs.clear();
		// Teardown never unregisters workers. Rollback is explicit via unregisterOwnRegistration().
	}

	private dispatch(event: PwaEvent): void {
		const next = reducePwaState(this.state, event);
		if (next === this.state) return;
		this.state = next;
		for (const subscriber of this.subscribers) subscriber(next);
	}

	private listen(
		target: PwaListenerTarget | null,
		type: string,
		handler: (event: unknown) => void,
		options?: unknown
	): void {
		if (!target || typeof target.addEventListener !== 'function') return;
		try {
			target.addEventListener(type, handler, options);
		} catch {
			return;
		}
		this.cleanupFns.push(() => {
			try {
				target.removeEventListener(type, handler, options);
			} catch {
				// Ignore listener removal failures.
			}
		});
	}

	private attachListeners(): void {
		const win = this.runtime.windowEvents;
		this.listen(win, 'online', () => this.handleOnlineChange(true));
		this.listen(win, 'offline', () => this.handleOnlineChange(false));
		this.listen(win, 'beforeinstallprompt', (event) => {
			this.handleBeforeInstallPrompt(event);
		});
		this.listen(win, 'appinstalled', () => this.handleAppInstalled());
		this.listen(win, 'storage', (event) => this.handleStorageEvent(event));
		this.listen(win, 'pagehide', (event) => this.handlePageHide(event));
		this.listen(win, 'pageshow', (event) => this.handlePageShow(event));

		const doc = this.runtime.documentEvents;
		this.listen(
			doc,
			'input',
			(event) => {
				this.handleFormInput(event);
			},
			true
		);
		this.listen(
			doc,
			'change',
			(event) => {
				this.handleFormInput(event);
			},
			true
		);
		this.listen(
			doc,
			'compositionstart',
			(event) => {
				this.handleCompositionStart(event);
			},
			true
		);
		this.listen(
			doc,
			'compositionend',
			(event) => {
				this.handleCompositionEnd(event);
			},
			true
		);
		this.listen(
			doc,
			'reset',
			() => {
				this.dirtyTargets.clear();
				this.composingTargets.clear();
				this.syncDirty();
			},
			true
		);
		this.listen(doc, 'visibilitychange', (event) => {
			this.handleVisibilityChange(event);
		});

		if (this.runtime.serviceWorker) {
			const serviceWorkerTarget = this.runtime.serviceWorker as unknown as PwaListenerTarget;
			this.listen(serviceWorkerTarget, 'controllerchange', () => {
				this.handleControllerChange();
			});
			this.listen(serviceWorkerTarget, 'message', (event) => {
				this.handleServiceWorkerMessage(event);
			});
		}

		const mediaQuery = this.runtime.media?.('(display-mode: standalone)') ?? null;
		if (mediaQuery) {
			this.mediaQuery = mediaQuery;
			if (typeof mediaQuery.addEventListener === 'function') {
				const onMediaChange = () => {
					this.handleStandaloneChange(detectStandalone(this.runtime.navigator, this.runtime.media));
				};
				try {
					mediaQuery.addEventListener('change', onMediaChange);
					this.cleanupFns.push(() => {
						try {
							mediaQuery.removeEventListener?.('change', onMediaChange);
						} catch {
							// Ignore media listener removal failures.
						}
					});
				} catch {
					// Ignore unsupported media listener registration.
				}
			}
		}

		if (this.runtime.createChannel) {
			let channel: ChannelLike | null = null;
			try {
				channel = this.runtime.createChannel(PWA_CHANNEL_NAME);
			} catch {
				channel = null;
			}
			if (channel) {
				this.channel = channel;
				const onMessage = (event: { data: unknown }) => {
					this.handleChannelMessage(event.data);
				};
				if (typeof channel.addEventListener === 'function') {
					try {
						channel.addEventListener('message', onMessage);
						this.cleanupFns.push(() => {
							try {
								channel?.removeEventListener?.('message', onMessage);
							} catch {
								// Ignore channel listener removal failures.
							}
						});
					} catch {
						// Ignore unsupported channel listeners.
					}
				} else {
					channel.onmessage = onMessage;
					this.cleanupFns.push(() => {
						if (channel) channel.onmessage = null;
					});
				}
				this.broadcast({ type: 'dirty-query' });
				if (this.state.dirty) this.broadcast({ type: 'dirty-state', dirty: true });
			}
		}
	}

	private onRegistered(registration: ServiceWorkerRegistrationLike): void {
		this.registration = registration;
		this.dispatch({ type: 'REGISTER_READY' });
		if (typeof registration.addEventListener === 'function') {
			const onUpdateFound = () => {
				this.watchInstalling(registration);
			};
			try {
				registration.addEventListener('updatefound', onUpdateFound);
				this.cleanupFns.push(() => {
					try {
						registration.removeEventListener?.('updatefound', onUpdateFound);
					} catch {
						// Ignore registration listener removal failures.
					}
				});
			} catch {
				// Ignore unsupported registration listeners.
			}
		}
		if (registration.waiting) {
			this.onWaitingDetected(registration.waiting);
		}
		this.watchInstalling(registration);
	}

	private watchInstalling(registration: ServiceWorkerRegistrationLike): void {
		const worker = registration.installing ?? registration.waiting ?? null;
		if (!worker || typeof worker !== 'object') return;
		if (this.watchedWorkers.has(worker)) return;
		this.watchedWorkers.add(worker);
		const onStateChange = () => {
			if (worker.state === 'installed' && registration.waiting === worker) {
				this.onWaitingDetected(worker);
			}
		};
		if (typeof worker.addEventListener === 'function') {
			try {
				worker.addEventListener('statechange', onStateChange);
				this.cleanupFns.push(() => {
					try {
						worker.removeEventListener?.('statechange', onStateChange);
					} catch {
						// Ignore worker listener removal failures.
					}
				});
			} catch {
				// Ignore unsupported worker listeners.
			}
		}
		if (worker.state === 'installed' && registration.waiting === worker) {
			this.onWaitingDetected(worker);
		}
	}

	private onWaitingDetected(worker: ServiceWorkerLike): void {
		if (this.state.needsReload || this.state.reloading) return;
		if (this.announcedWaiting === worker && this.state.updateAvailable) return;
		this.announcedWaiting = worker;
		this.dispatch({ type: 'UPDATE_WAITING' });
		if (!this.state.updateAvailable) return;
		this.broadcast({ type: 'update-available' });
		writeSafeFlag(this.runtime.storage, {
			status: 'update-available',
			at: this.runtime.now()
		});
	}

	private handleControllerChange(): void {
		const treatAsUpdate =
			this.state.updateAvailable ||
			this.state.activating ||
			this.state.updateActivated ||
			this.hasSeenController;
		this.hasSeenController = true;
		if (!treatAsUpdate) return;
		this.applyUpdateActivated(null, true);
	}

	private handleServiceWorkerMessage(event: unknown): void {
		const parsed = parseUpdateActivatedMessage(eventData(event));
		if (!parsed) return;
		this.applyUpdateActivated(parsed.version, true);
	}

	private applyUpdateActivated(version: string | null, propagate: boolean): void {
		if (!this.state.enabled) return;
		const wasNeedsReload = this.state.needsReload;
		this.dispatch({ type: 'UPDATE_ACTIVATED', version });
		if (!propagate || wasNeedsReload || !this.state.needsReload) return;
		this.broadcast({
			type: 'update-activated',
			version: this.state.activatedVersion ?? 'unknown'
		});
		writeSafeFlag(this.runtime.storage, {
			status: 'update-activated',
			at: this.runtime.now(),
			...(this.state.activatedVersion ? { version: this.state.activatedVersion } : {})
		});
	}

	private handleFormInput(event: unknown): void {
		const target = eventTarget(event);
		if (
			!isEditableFormTarget(target) ||
			!target ||
			typeof target !== 'object' ||
			isManagedEditableTarget(target)
		)
			return;
		this.applyEditableTarget(target);
	}

	private applyEditableTarget(target: object): void {
		const group = radioGroupKey(target);
		if (group) {
			// A browser dispatches change on the newly checked radio; drop stale
			// siblings in the same group before evaluating the new selection.
			for (const tracked of [...this.dirtyTargets]) {
				const trackedGroup = radioGroupKey(tracked);
				if (
					trackedGroup &&
					trackedGroup.name === group.name &&
					trackedGroup.scope === group.scope
				) {
					this.dirtyTargets.delete(tracked);
				}
			}
		}
		if (this.composingTargets.has(target) || isEditableChangeDirty(target)) {
			this.dirtyTargets.add(target);
		} else {
			this.dirtyTargets.delete(target);
		}
		this.syncDirty();
	}

	private handleCompositionStart(event: unknown): void {
		const target = eventTarget(event);
		if (
			!isEditableFormTarget(target) ||
			!target ||
			typeof target !== 'object' ||
			isManagedEditableTarget(target)
		)
			return;
		this.composingTargets.add(target);
		this.dirtyTargets.add(target);
		this.syncDirty();
	}

	private handleCompositionEnd(event: unknown): void {
		const target = eventTarget(event);
		if (!target || typeof target !== 'object') return;
		if (isManagedEditableTarget(target)) return;
		this.composingTargets.delete(target);
		if (!isEditableFormTarget(target)) {
			this.syncDirty();
			return;
		}
		this.applyEditableTarget(target);
	}

	private effectiveDirty(): boolean {
		return this.externalDirty || this.dirtyTargets.size > 0 || this.composingTargets.size > 0;
	}

	private syncDirty(): void {
		this.applyDirty(this.effectiveDirty());
	}

	private applyDirty(dirty: boolean): void {
		const wasDirty = this.state.dirty;
		this.dispatch({ type: 'DIRTY_CHANGED', dirty });
		if (this.state.dirty !== wasDirty) {
			this.broadcast({ type: 'dirty-state', dirty: this.state.dirty });
			this.updateDirtyHeartbeat();
		}
	}

	private updateDirtyHeartbeat(): void {
		if (this.state.dirty && this.started) this.startDirtyHeartbeat();
		else this.stopDirtyHeartbeat();
	}

	private startDirtyHeartbeat(): void {
		if (this.dirtyHeartbeat !== null || typeof setInterval !== 'function') return;
		const timer = setInterval(() => {
			if (!this.started || !this.state.dirty) {
				this.stopDirtyHeartbeat();
				return;
			}
			this.pruneDirtyTargets();
			if (!this.state.dirty) return;
			this.broadcast({ type: 'dirty-state', dirty: true });
		}, PEER_DIRTY_HEARTBEAT_MS);
		const handle = timer as unknown as { unref?: () => void };
		handle.unref?.();
		this.dirtyHeartbeat = timer;
	}

	private stopDirtyHeartbeat(): void {
		if (this.dirtyHeartbeat === null) return;
		clearInterval(this.dirtyHeartbeat);
		this.dirtyHeartbeat = null;
	}

	setDirty(dirty: boolean): void {
		if (!dirty) {
			this.dirtyTargets.clear();
			this.composingTargets.clear();
		}
		this.externalDirty = dirty === true;
		this.applyDirty(this.externalDirty);
	}

	setExternalDirty(dirty: boolean): void {
		this.externalDirty = dirty === true;
		this.syncDirty();
	}

	setBusy(busy: boolean): void {
		const next = busy === true;
		if (this.state.busy === next) return;
		this.dispatch({ type: 'BUSY_CHANGED', busy: next });
		if (
			!next &&
			this.peerDirtyTabs.size > 0 &&
			!this.state.unsavedBlocked &&
			!this.state.dirty &&
			!this.state.activating
		) {
			this.prunePeerDirtyTabs();
			if (this.peerDirtyTabs.size > 0) {
				this.dispatch({ type: 'ACTIVATE_BLOCKED_UNSAVED', preserveDismissal: true });
			}
		}
	}

	private syncGuard(): void {
		if (!this.guard) return;
		this.setExternalDirty(this.guard.isDirty());
		this.setBusy(this.guard.isBusy());
	}

	private pruneDirtyTargets(): void {
		if (this.dirtyTargets.size === 0 && this.composingTargets.size === 0) return;
		for (const target of [...this.dirtyTargets]) {
			if (this.composingTargets.has(target)) continue;
			const element = target as { isConnected?: unknown };
			if (element.isConnected === false) {
				this.dirtyTargets.delete(target);
				this.composingTargets.delete(target);
				continue;
			}
			if (!isEditableFormTarget(target) || !isEditableChangeDirty(target)) {
				this.dirtyTargets.delete(target);
			}
		}
		for (const target of [...this.composingTargets]) {
			const element = target as { isConnected?: unknown };
			if (element.isConnected === false) {
				this.composingTargets.delete(target);
				this.dirtyTargets.delete(target);
			}
		}
		this.syncDirty();
	}

	private prunePeerDirtyTabs(): void {
		if (this.peerDirtyTabs.size === 0) return;
		const now = this.runtime.now();
		let removed = false;
		for (const [tabId, seenAt] of [...this.peerDirtyTabs]) {
			if (now - seenAt > PEER_DIRTY_TTL_MS) {
				this.peerDirtyTabs.delete(tabId);
				removed = true;
			}
		}
		if (removed) this.clearPeerDirtyBlock();
	}

	private clearPeerDirtyBlock(): void {
		if (
			this.peerDirtyTabs.size === 0 &&
			!this.state.dirty &&
			!this.state.busy &&
			this.state.unsavedBlocked &&
			!this.state.activating
		) {
			this.dispatch({ type: 'DIRTY_CHANGED', dirty: false });
		}
	}

	private handlePageHide(event: unknown): void {
		const persisted = Boolean(
			event && typeof event === 'object' && (event as { persisted?: unknown }).persisted === true
		);
		if (!persisted) {
			if (this.state.dirty) this.broadcast({ type: 'dirty-state', dirty: false });
			this.stopDirtyHeartbeat();
		} else if (this.state.dirty) {
			this.updateDirtyHeartbeat();
		}
	}

	private handlePageShow(event: unknown): void {
		const persisted = Boolean(
			event && typeof event === 'object' && (event as { persisted?: unknown }).persisted === true
		);
		if (persisted && this.state.dirty) this.broadcast({ type: 'dirty-state', dirty: true });
		this.resyncAfterResume();
	}

	private handleVisibilityChange(event: unknown): void {
		const target = eventTarget(event) as { visibilityState?: unknown } | undefined;
		const visibility =
			typeof target?.visibilityState === 'string' ? target.visibilityState : 'visible';
		if (visibility !== 'visible') return;
		this.resyncAfterResume();
	}

	private resyncAfterResume(): void {
		if (!this.state.enabled) return;
		this.pruneDirtyTargets();
		this.prunePeerDirtyTabs();
		this.updateDirtyHeartbeat();
		this.handleOnlineChange(detectOnline(this.runtime.navigator));
		this.handleStandaloneChange(detectStandalone(this.runtime.navigator, this.runtime.media));
		const waiting = this.registration?.waiting ?? null;
		if (waiting) this.onWaitingDetected(waiting);
		this.broadcast({ type: 'dirty-query' });
		if (this.state.dirty) this.broadcast({ type: 'dirty-state', dirty: true });
	}

	handleOnlineChange(online: boolean): void {
		this.dispatch({ type: 'ONLINE_CHANGED', online });
	}

	handleStandaloneChange(standalone: boolean): void {
		this.dispatch({ type: 'STANDALONE_CHANGED', standalone });
	}

	dismissConnectivityNotice(): void {
		this.dispatch({ type: 'CONNECTIVITY_NOTICE_DISMISSED' });
	}

	dismissUpdate(): void {
		if (!this.state.enabled) return;
		this.dispatch({ type: 'UPDATE_DISMISSED' });
		if (!this.state.updateDismissed) return;
		this.broadcast({ type: 'update-dismissed' });
	}

	activateUpdate(): ActivateUpdateResult {
		if (!this.state.enabled || this.state.needsReload || !this.state.updateAvailable) {
			return 'unavailable';
		}
		this.pruneDirtyTargets();
		this.prunePeerDirtyTabs();
		if (this.state.activating) return 'pending';
		if (this.state.dirty || this.state.busy || this.peerDirtyTabs.size > 0) {
			this.dispatch({ type: 'ACTIVATE_BLOCKED_UNSAVED' });
			this.broadcast({ type: 'activation-blocked' });
			return 'blocked-unsaved';
		}
		this.dispatch({ type: 'ACTIVATE_REQUESTED' });
		if (!this.state.activating) {
			return this.state.unsavedBlocked ? 'blocked-unsaved' : 'unavailable';
		}
		const waiting = this.registration?.waiting ?? null;
		if (waiting && typeof waiting.postMessage === 'function') {
			try {
				waiting.postMessage(createActivateUpdateMessage());
			} catch {
				this.dispatch({ type: 'ACTIVATE_FAILED' });
				return 'failed';
			}
			this.dispatch({ type: 'ACTIVATE_SENT' });
			this.broadcast({ type: 'update-activating' });
			return 'sent';
		}
		this.broadcast({ type: 'activate-request' });
		return 'requested';
	}

	requestReload(): boolean {
		if (!this.state.enabled || !this.state.needsReload) return false;
		this.pruneDirtyTargets();
		if (this.state.reloading) return false;
		const reload = this.runtime.location?.reload;
		if (typeof reload !== 'function') return false;
		this.dispatch({ type: 'RELOAD_REQUESTED' });
		if (!this.state.reloading) return false;
		reload();
		return true;
	}

	handleBeforeInstallPrompt(event: unknown): void {
		if (!this.state.enabled || this.state.installed || this.state.standalone) return;
		if (!isInstallPromptEvent(event)) return;
		try {
			event.preventDefault?.();
		} catch {
			// Ignore non-cancelable synthetic events.
		}
		this.installPromptEvent = event;
		this.dispatch({ type: 'INSTALL_PROMPT_AVAILABLE' });
	}

	handleAppInstalled(): void {
		if (!this.state.enabled) return;
		this.installPromptEvent = null;
		this.dispatch({ type: 'APP_INSTALLED' });
	}

	dismissInstall(): void {
		if (!this.state.enabled) return;
		this.installPromptEvent = null;
		this.dispatch({ type: 'INSTALL_DISMISSED' });
	}

	async promptInstall(): Promise<PromptInstallResult> {
		if (!this.state.enabled || this.state.installed) return 'unavailable';
		const promptEvent = this.installPromptEvent;
		if (!promptEvent || !this.state.installPromptAvailable) return 'unavailable';
		this.installPromptEvent = null;
		this.dispatch({ type: 'INSTALL_PROMPT_CLEARED' });
		try {
			if (promptEvent.prompt) await promptEvent.prompt();
		} catch {
			this.dispatch({ type: 'INSTALL_DISMISSED' });
			return 'dismissed';
		}
		let outcome: 'accepted' | 'dismissed' | 'unknown' = 'unknown';
		if (promptEvent.userChoice) {
			try {
				const choice = await promptEvent.userChoice;
				outcome = choice?.outcome === 'accepted' ? 'accepted' : 'dismissed';
			} catch {
				outcome = 'dismissed';
			}
		}
		if (outcome === 'accepted') {
			this.dispatch({ type: 'APP_INSTALLED' });
			return 'accepted';
		}
		if (outcome === 'dismissed') {
			this.dispatch({ type: 'INSTALL_DISMISSED' });
			return 'dismissed';
		}
		return 'dismissed';
	}

	handleChannelMessage(raw: unknown): void {
		const message = parsePwaChannelMessage(raw);
		if (!message || message.tabId === this.tabId) return;
		this.receiveChannel(message);
	}

	private receiveChannel(message: PwaChannelMessage): void {
		switch (message.type) {
			case 'update-available':
				this.dispatch({ type: 'PEER_UPDATE_AVAILABLE' });
				return;
			case 'activate-request':
				this.respondToActivateRequest();
				return;
			case 'update-activating':
				this.dispatch({ type: 'PEER_UPDATE_ACTIVATING' });
				return;
			case 'update-activated':
				this.applyUpdateActivated(message.version, false);
				return;
			case 'activation-blocked':
				this.dispatch({ type: 'PEER_ACTIVATION_BLOCKED' });
				return;
			case 'update-dismissed':
				this.dispatch({ type: 'PEER_UPDATE_DISMISSED' });
				return;
			case 'dirty-state':
				if (message.dirty) {
					this.peerDirtyTabs.set(message.tabId, this.runtime.now());
				} else {
					this.peerDirtyTabs.delete(message.tabId);
					this.clearPeerDirtyBlock();
				}
				return;
			case 'dirty-query':
				this.pruneDirtyTargets();
				this.broadcast({ type: 'dirty-state', dirty: this.state.dirty });
				return;
		}
	}

	private respondToActivateRequest(): void {
		if (!this.state.enabled || this.state.needsReload) return;
		this.pruneDirtyTargets();
		this.prunePeerDirtyTabs();
		if (this.state.activating) return;
		if (this.state.dirty || this.state.busy || this.peerDirtyTabs.size > 0) {
			this.dispatch({ type: 'ACTIVATE_BLOCKED_UNSAVED' });
			this.broadcast({ type: 'activation-blocked' });
			return;
		}
		const waiting = this.registration?.waiting ?? null;
		if (!waiting || typeof waiting.postMessage !== 'function') return;
		try {
			waiting.postMessage(createActivateUpdateMessage());
		} catch {
			this.dispatch({ type: 'ACTIVATE_FAILED' });
			this.broadcast({ type: 'activation-blocked' });
			return;
		}
		this.dispatch({ type: 'ACTIVATE_SENT' });
		this.broadcast({ type: 'update-activating' });
	}

	handleStorageEvent(event: unknown): void {
		if (!event || typeof event !== 'object') return;
		const record = event as { key?: unknown; newValue?: unknown };
		if (record.key !== PWA_FLAG_STORAGE_KEY) return;
		const raw = typeof record.newValue === 'string' ? record.newValue : null;
		const flag = parseSafeFlag(raw);
		if (!flag) return;
		if (flag.status === 'update-available') {
			this.dispatch({ type: 'PEER_UPDATE_AVAILABLE' });
			return;
		}
		this.applyUpdateActivated(flag.version ?? null, false);
	}

	private broadcast(draft: PwaChannelDraft): void {
		if (!this.channel) return;
		const base = { tabId: this.tabId, at: this.runtime.now() };
		const message: PwaChannelMessage =
			draft.type === 'update-activated'
				? {
						type: 'update-activated',
						tabId: base.tabId,
						at: base.at,
						version: sanitizePwaToken(draft.version)
					}
				: draft.type === 'dirty-state'
					? { type: 'dirty-state', ...base, dirty: draft.dirty === true }
					: draft.type === 'update-available'
						? { type: 'update-available', ...base }
						: draft.type === 'activate-request'
							? { type: 'activate-request', ...base }
							: draft.type === 'update-activating'
								? { type: 'update-activating', ...base }
								: draft.type === 'activation-blocked'
									? { type: 'activation-blocked', ...base }
									: draft.type === 'dirty-query'
										? { type: 'dirty-query', ...base }
										: { type: 'update-dismissed', ...base };
		try {
			this.channel.postMessage(message);
		} catch {
			// Ignore channel post failures; localStorage remains a best-effort fallback.
		}
	}

	async unregisterOwnRegistration(options: UnregisterOwnOptions): Promise<UnregisterOwnResult> {
		if (options?.confirm !== true) {
			return { skipped: true, matched: 0, unregistered: 0 };
		}
		const serviceWorker = this.runtime.serviceWorker;
		if (!serviceWorker || typeof serviceWorker.getRegistrations !== 'function') {
			return { skipped: true, matched: 0, unregistered: 0 };
		}
		let registrations: readonly ServiceWorkerRegistrationLike[];
		try {
			registrations = await serviceWorker.getRegistrations();
		} catch {
			return { skipped: false, matched: 0, unregistered: 0 };
		}
		const origin = this.runtime.location?.origin;
		if (!origin) return { skipped: true, matched: 0, unregistered: 0 };
		const targets = selectOwnPwaRegistrations(registrations, {
			origin,
			scopePath: PWA_SERVICE_WORKER_SCOPE_PATH,
			scriptPath: PWA_SERVICE_WORKER_SCRIPT_PATH
		});
		let unregistered = 0;
		for (const registration of targets) {
			if (typeof registration.unregister !== 'function') continue;
			try {
				if (await registration.unregister()) unregistered += 1;
			} catch {
				// Keep counting remaining registrations.
			}
		}
		return { skipped: false, matched: targets.length, unregistered };
	}
}

export const PWA_SW_METADATA = {
	url: PWA_SERVICE_WORKER_URL,
	channelName: PWA_CHANNEL_NAME
} as const;
