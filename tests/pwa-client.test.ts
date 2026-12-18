import { expect, test } from 'vitest';
import { PwaController, isEditableFormTarget } from '../src/lib/pwa/controller';
import {
	ACTIVATE_UPDATE_MESSAGE,
	PWA_CHANNEL_NAME,
	PWA_FLAG_STORAGE_KEY,
	PWA_SERVICE_WORKER_URL,
	UPDATE_ACTIVATED_MESSAGE,
	detectIos,
	detectPwaCapabilities,
	detectStandalone,
	encodeSafeFlag,
	parsePwaChannelMessage,
	parseSafeFlag,
	resolveRegistrationPlan,
	type ChannelLike,
	type MediaQueryLike,
	type NavigatorLike,
	type PwaStoredFlag,
	type ServiceWorkerContainerLike,
	type ServiceWorkerLike,
	type ServiceWorkerRegistrationLike,
	type StorageLike
} from '../src/lib/pwa/environment';
import { createBrowserRuntime, createNullRuntime, type PwaRuntime } from '../src/lib/pwa/runtime';
import {
	createInitialPwaState,
	reducePwaState,
	selectConnectivityNotice,
	selectInstallCta,
	selectUpdateToast
} from '../src/lib/pwa/state';

type Listener = (event: unknown) => void;

interface FakeTarget {
	listeners: Map<string, Set<Listener>>;
	addedTypes: string[];
	addEventListener(type: string, listener: Listener, options?: unknown): void;
	removeEventListener(type: string, listener: Listener, options?: unknown): void;
	dispatch(type: string, event?: unknown): void;
}

function createFakeTarget(): FakeTarget {
	const listeners = new Map<string, Set<Listener>>();
	const addedTypes: string[] = [];
	return {
		listeners,
		addedTypes,
		addEventListener(type, listener) {
			addedTypes.push(type);
			let set = listeners.get(type);
			if (!set) {
				set = new Set();
				listeners.set(type, set);
			}
			set.add(listener);
		},
		removeEventListener(type, listener) {
			listeners.get(type)?.delete(listener);
		},
		dispatch(type, event = {}) {
			for (const listener of [...(listeners.get(type) ?? [])]) listener(event);
		}
	};
}

interface FakeWorker extends ServiceWorkerLike {
	state: string;
	scriptURL: string;
	posted: unknown[];
	target: FakeTarget;
	addEventListener(type: string, listener: Listener): void;
	removeEventListener(type: string, listener: Listener): void;
	setState(state: string): void;
}

function createFakeWorker(
	scriptURL = 'https://app.example/service-worker.js',
	initialState = 'installed'
): FakeWorker {
	const target = createFakeTarget();
	const worker: FakeWorker = {
		state: initialState,
		scriptURL,
		posted: [],
		target,
		postMessage(message) {
			worker.posted.push(message);
		},
		addEventListener(type, listener) {
			target.addEventListener(type, listener);
		},
		removeEventListener(type, listener) {
			target.removeEventListener(type, listener);
		},
		setState(state) {
			worker.state = state;
			target.dispatch('statechange', {});
		}
	};
	return worker;
}

interface FakeRegistration extends ServiceWorkerRegistrationLike {
	scope: string;
	scriptURL?: string;
	waiting: ServiceWorkerLike | null;
	installing: ServiceWorkerLike | null;
	active: ServiceWorkerLike | null;
	unregisterCalls: number;
	target: FakeTarget;
	addEventListener(type: string, listener: Listener): void;
	removeEventListener(type: string, listener: Listener): void;
	unregister(): Promise<boolean>;
	update(): Promise<void>;
	emitUpdateFound(): void;
}

function createFakeRegistration(options?: {
	scope?: string;
	scriptURL?: string | null;
	waiting?: ServiceWorkerLike | null;
	installing?: ServiceWorkerLike | null;
	active?: ServiceWorkerLike | null;
}): FakeRegistration {
	const target = createFakeTarget();
	const registration: FakeRegistration = {
		scope: options?.scope ?? 'https://app.example/',
		...(options?.scriptURL === null
			? {}
			: { scriptURL: options?.scriptURL ?? 'https://app.example/service-worker.js' }),
		waiting: options?.waiting ?? null,
		installing: options?.installing ?? null,
		active: options?.active ?? null,
		unregisterCalls: 0,
		target,
		addEventListener(type, listener) {
			target.addEventListener(type, listener);
		},
		removeEventListener(type, listener) {
			target.removeEventListener(type, listener);
		},
		unregister() {
			registration.unregisterCalls += 1;
			return Promise.resolve(true);
		},
		update() {
			return Promise.resolve();
		},
		emitUpdateFound() {
			target.dispatch('updatefound', {});
		}
	};
	return registration;
}

interface FakeServiceWorker extends ServiceWorkerContainerLike {
	controller: ServiceWorkerLike | null;
	target: FakeTarget;
	registerCalls: Array<{ url: string; options?: { type?: 'module' | 'classic'; scope?: string } }>;
	registration: ServiceWorkerRegistrationLike;
	registrations: readonly ServiceWorkerRegistrationLike[];
	addEventListener(type: string, listener: Listener): void;
	removeEventListener(type: string, listener: Listener): void;
	emitControllerChange(): void;
	emitMessage(data: unknown): void;
}

function createFakeServiceWorker(
	registration: ServiceWorkerRegistrationLike,
	registrations?: readonly ServiceWorkerRegistrationLike[]
): FakeServiceWorker {
	const target = createFakeTarget();
	const registerCalls: FakeServiceWorker['registerCalls'] = [];
	const fake: FakeServiceWorker = {
		controller: null,
		target,
		registerCalls,
		registration,
		registrations: registrations ?? [registration],
		register(url, options) {
			registerCalls.push({ url, options });
			return Promise.resolve(registration);
		},
		getRegistrations() {
			return Promise.resolve(fake.registrations);
		},
		addEventListener(type, listener) {
			target.addEventListener(type, listener);
		},
		removeEventListener(type, listener) {
			target.removeEventListener(type, listener);
		},
		emitControllerChange() {
			target.dispatch('controllerchange', {});
		},
		emitMessage(data) {
			target.dispatch('message', { data });
		}
	};
	return fake;
}

interface ChannelBus {
	createChannel(name: string): ChannelLike | null;
	createdCount(): number;
}

function createChannelBus(): ChannelBus {
	const channels = new Map<
		string,
		Set<{ deliver(event: { data: unknown }): void; channel: ChannelLike }>
	>();
	let created = 0;
	return {
		createdCount: () => created,
		createChannel(name) {
			created += 1;
			const listeners = new Set<(event: { data: unknown }) => void>();
			let onmessage: ((event: { data: unknown }) => void) | null = null;
			const entry: { deliver(event: { data: unknown }): void; channel: ChannelLike } = {
				deliver(event) {
					for (const listener of [...listeners]) listener(event);
					onmessage?.(event);
				},
				channel: null as unknown as ChannelLike
			};
			entry.channel = {
				postMessage(message) {
					for (const peer of channels.get(name) ?? new Set()) {
						if (peer === entry) continue;
						peer.deliver({ data: message });
					}
				},
				close() {
					channels.get(name)?.delete(entry);
				},
				addEventListener(type, listener) {
					if (type === 'message') listeners.add(listener);
				},
				removeEventListener(type, listener) {
					if (type === 'message') listeners.delete(listener);
				},
				get onmessage() {
					return onmessage;
				},
				set onmessage(value) {
					onmessage = value;
				}
			};
			let set = channels.get(name);
			if (!set) {
				set = new Set();
				channels.set(name, set);
			}
			set.add(entry);
			return entry.channel;
		}
	};
}

interface FakeStorage extends StorageLike {
	data: Map<string, string>;
}

function createFakeStorage(): FakeStorage {
	const data = new Map<string, string>();
	return {
		data,
		getItem: (key) => data.get(key) ?? null,
		setItem: (key, value) => {
			data.set(key, value);
		},
		removeItem: (key) => {
			data.delete(key);
		}
	};
}

interface FakeMedia {
	reader: (query: string) => MediaQueryLike | null;
	setMatches(matches: boolean): void;
}

function createFakeMedia(initial = false): FakeMedia {
	const queries = new Map<string, { matches: boolean; target: FakeTarget }>();
	return {
		reader(query) {
			let entry = queries.get(query);
			if (!entry) {
				entry = { matches: initial, target: createFakeTarget() };
				queries.set(query, entry);
			}
			const current = entry;
			return {
				get matches() {
					return current.matches;
				},
				addEventListener(type, listener) {
					current.target.addEventListener(type, listener);
				},
				removeEventListener(type, listener) {
					current.target.removeEventListener(type, listener);
				}
			};
		},
		setMatches(matches) {
			for (const entry of queries.values()) {
				entry.matches = matches;
				entry.target.dispatch('change', {});
			}
		}
	};
}

interface HarnessOptions {
	enabled?: boolean;
	prod?: boolean;
	browser?: boolean;
	origin?: string;
	secureContext?: boolean;
	navigator?: Partial<NavigatorLike>;
	registration?: FakeRegistration;
	registrations?: readonly ServiceWorkerRegistrationLike[];
	standalone?: boolean;
	online?: boolean;
	tabId?: string;
	bus?: ChannelBus;
	storage?: FakeStorage;
}

function createHarness(options: HarnessOptions = {}) {
	const enabled = options.enabled ?? true;
	const prod = options.prod ?? true;
	const browser = options.browser ?? true;
	const origin = options.origin ?? 'https://app.example';
	const bus = options.bus ?? createChannelBus();
	const storage = options.storage ?? createFakeStorage();
	const windowTarget = createFakeTarget();
	const documentTarget = createFakeTarget();
	const reloadCalls: number[] = [];
	const media = createFakeMedia(options.standalone ?? false);
	const registration = options.registration ?? createFakeRegistration();
	const serviceWorker = createFakeServiceWorker(registration, options.registrations);
	const navigator: NavigatorLike = {
		userAgent:
			'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
		platform: 'Linux x86_64',
		maxTouchPoints: 0,
		onLine: options.online ?? true,
		...options.navigator
	};
	const runtime: PwaRuntime = {
		browser,
		prod,
		navigator,
		serviceWorker,
		media: media.reader,
		windowEvents: windowTarget,
		documentEvents: documentTarget,
		location: {
			origin,
			reload: () => {
				reloadCalls.push(1);
			}
		},
		createChannel: (name) => bus.createChannel(name),
		storage,
		now: () => 1700000000000 + reloadCalls.length,
		tabId: options.tabId ?? `tab-${Math.random().toString(36).slice(2, 10)}`,
		secureContext:
			options.secureContext ?? (origin.startsWith('https://') || origin.includes('localhost'))
	};
	const controller = new PwaController({ enabled, runtime });
	return {
		controller,
		runtime,
		registration,
		serviceWorker,
		windowTarget,
		documentTarget,
		media,
		reloadCalls,
		bus,
		storage
	};
}

async function flush(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
	await Promise.resolve();
}

test('update available shows an explicit update toast and Later keeps the waiting worker', async () => {
	const waiting = createFakeWorker();
	const harness = createHarness({ registration: createFakeRegistration({ waiting }) });
	harness.controller.start();
	await flush();

	expect(harness.serviceWorker.registerCalls).toEqual([
		{ url: PWA_SERVICE_WORKER_URL, options: { type: 'module' } }
	]);
	expect(harness.controller.getState().status).toBe('ready');
	expect(harness.controller.getState().updateAvailable).toBe(true);
	expect(harness.controller.getState().needsReload).toBe(false);

	const toast = selectUpdateToast(harness.controller.getState());
	expect(toast).toMatchObject({
		kind: 'available',
		message: 'A new version is available. Reload to use it.',
		reloadLabel: 'Reload',
		laterLabel: 'Later',
		canReload: true,
		canDismiss: true
	});

	harness.controller.dismissUpdate();
	const dismissed = harness.controller.getState();
	expect(dismissed.updateAvailable).toBe(true);
	expect(dismissed.updateDismissed).toBe(true);
	expect(dismissed.needsReload).toBe(false);
	expect(selectUpdateToast(dismissed)).toBeNull();
	expect(waiting.posted).toEqual([]);
	expect(harness.registration.waiting).toBe(waiting);
	expect(harness.reloadCalls).toHaveLength(0);
});

test('explicit reload sends ACTIVATE_UPDATE and reloads only after explicit confirmation', async () => {
	const waiting = createFakeWorker();
	const harness = createHarness({ registration: createFakeRegistration({ waiting }) });
	harness.controller.start();
	await flush();

	expect(harness.controller.requestReload()).toBe(false);
	expect(harness.reloadCalls).toHaveLength(0);

	expect(harness.controller.activateUpdate()).toBe('sent');
	expect(waiting.posted).toEqual([{ type: ACTIVATE_UPDATE_MESSAGE }]);
	expect(harness.controller.getState().activating).toBe(true);
	expect(selectUpdateToast(harness.controller.getState())?.kind).toBe('activating');
	expect(harness.reloadCalls).toHaveLength(0);

	harness.serviceWorker.emitMessage({
		type: UPDATE_ACTIVATED_MESSAGE,
		version: 'build-2'
	});
	const ready = harness.controller.getState();
	expect(ready.needsReload).toBe(true);
	expect(ready.updateActivated).toBe(true);
	expect(ready.activatedVersion).toBe('build-2');
	expect(ready.updateAvailable).toBe(false);
	expect(selectUpdateToast(ready)).toMatchObject({
		kind: 'reload-ready',
		message: 'Update ready. Reload to finish.'
	});
	expect(harness.reloadCalls).toHaveLength(0);

	expect(harness.controller.requestReload()).toBe(true);
	expect(harness.reloadCalls).toHaveLength(1);
	expect(harness.controller.getState().reloading).toBe(true);
});

test('controllerchange requires an explicit reload and does not auto-reload unsaved tabs', async () => {
	const waiting = createFakeWorker();
	const harness = createHarness({ registration: createFakeRegistration({ waiting }) });
	harness.controller.start();
	await flush();
	expect(harness.controller.activateUpdate()).toBe('sent');

	harness.serviceWorker.emitControllerChange();
	expect(harness.controller.getState().needsReload).toBe(true);
	expect(harness.reloadCalls).toHaveLength(0);

	harness.controller.setDirty(true);
	expect(harness.controller.requestReload()).toBe(false);
	expect(harness.reloadCalls).toHaveLength(0);
	expect(harness.controller.getState().unsavedBlocked).toBe(true);
	expect(selectUpdateToast(harness.controller.getState())?.kind).toBe('unsaved');
});

test('unsaved work guard blocks automatic activation and asks for Later', async () => {
	const waiting = createFakeWorker();
	const harness = createHarness({ registration: createFakeRegistration({ waiting }) });
	harness.controller.start();
	await flush();

	harness.documentTarget.dispatch('input', {
		target: { tagName: 'INPUT', type: 'text' }
	});
	expect(harness.controller.getState().dirty).toBe(true);
	expect(harness.controller.activateUpdate()).toBe('blocked-unsaved');
	expect(waiting.posted).toHaveLength(0);
	expect(harness.reloadCalls).toHaveLength(0);
	expect(harness.controller.getState().activating).toBe(false);

	const toast = selectUpdateToast(harness.controller.getState());
	expect(toast).toMatchObject({
		kind: 'unsaved',
		message: 'You have unsaved changes. Save or discard them before reloading.',
		canReload: false,
		canDismiss: true,
		laterLabel: 'Later'
	});

	expect(isEditableFormTarget({ tagName: 'TEXTAREA' })).toBe(true);
	expect(isEditableFormTarget({ tagName: 'SELECT' })).toBe(true);
	expect(isEditableFormTarget({ tagName: 'INPUT', type: 'checkbox' })).toBe(true);
	expect(isEditableFormTarget({ tagName: 'INPUT', type: 'submit' })).toBe(false);
	expect(isEditableFormTarget({ tagName: 'BUTTON' })).toBe(false);
	expect(isEditableFormTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
	expect(harness.windowTarget.addedTypes).not.toContain('beforeunload');
	expect(harness.documentTarget.addedTypes).toContain('input');
	expect(harness.documentTarget.addedTypes).toContain('change');

	harness.documentTarget.dispatch('reset', {});
	expect(harness.controller.getState().dirty).toBe(false);
	expect(harness.controller.getState().unsavedBlocked).toBe(false);
});

test('unsaved guard clears only when every edited field is empty or reset', async () => {
	const harness = createHarness();
	harness.controller.start();
	await flush();
	const first = { tagName: 'INPUT', type: 'text', value: 'draft' };
	const second = { tagName: 'TEXTAREA', value: 'notes' };
	harness.documentTarget.dispatch('input', { target: first });
	harness.documentTarget.dispatch('input', { target: second });
	expect(harness.controller.getState().dirty).toBe(true);
	first.value = '';
	harness.documentTarget.dispatch('input', { target: first });
	expect(harness.controller.getState().dirty).toBe(true);
	second.value = '';
	harness.documentTarget.dispatch('input', { target: second });
	expect(harness.controller.getState().dirty).toBe(false);
	expect(harness.controller.getState().unsavedBlocked).toBe(false);
});

test('two tabs coordinate update discovery and activation through BroadcastChannel', async () => {
	const bus = createChannelBus();
	const waiting = createFakeWorker();
	const tabA = createHarness({
		registration: createFakeRegistration({ waiting }),
		bus,
		tabId: 'tab-a'
	});
	const tabB = createHarness({ bus, tabId: 'tab-b' });

	tabB.controller.start();
	tabA.controller.start();
	await flush();

	expect(tabA.controller.getState().updateAvailable).toBe(true);
	expect(tabB.controller.getState().updateAvailable).toBe(true);
	expect(tabB.controller.getState().peerUpdateAvailable).toBe(true);
	expect(selectUpdateToast(tabB.controller.getState())?.kind).toBe('available');
	expect(bus.createdCount()).toBe(2);

	expect(tabB.controller.activateUpdate()).toBe('requested');
	expect(waiting.posted).toEqual([{ type: ACTIVATE_UPDATE_MESSAGE }]);
	expect(tabA.controller.getState().activating).toBe(true);
	expect(tabB.controller.getState().activating).toBe(true);
	expect(tabA.reloadCalls).toHaveLength(0);
	expect(tabB.reloadCalls).toHaveLength(0);

	tabA.serviceWorker.emitMessage({ type: 'UPDATE_ACTIVATED', version: 'build-2' });
	expect(tabA.controller.getState().needsReload).toBe(true);
	expect(tabB.controller.getState().needsReload).toBe(true);
	expect(tabB.controller.getState().activatedVersion).toBe('build-2');
	expect(tabA.reloadCalls).toHaveLength(0);
	expect(tabB.reloadCalls).toHaveLength(0);

	expect(tabB.controller.requestReload()).toBe(true);
	expect(tabB.reloadCalls).toHaveLength(1);
	expect(tabA.reloadCalls).toHaveLength(0);
});

test('Later in one tab coordinates dismissal without activating the waiting worker', async () => {
	const bus = createChannelBus();
	const waiting = createFakeWorker();
	const tabA = createHarness({
		registration: createFakeRegistration({ waiting }),
		bus,
		tabId: 'tab-a'
	});
	const tabB = createHarness({ bus, tabId: 'tab-b' });
	tabB.controller.start();
	tabA.controller.start();
	await flush();

	tabB.controller.dismissUpdate();
	expect(tabB.controller.getState().updateDismissed).toBe(true);
	expect(tabA.controller.getState().updateDismissed).toBe(true);
	expect(tabA.controller.getState().updateAvailable).toBe(true);
	expect(waiting.posted).toHaveLength(0);
	expect(tabA.reloadCalls).toHaveLength(0);
	expect(tabB.reloadCalls).toHaveLength(0);
});

test('beforeinstallprompt shows install CTA and prompts only on explicit click', async () => {
	const harness = createHarness();
	harness.controller.start();
	await flush();

	expect(selectInstallCta(harness.controller.getState())).toBeNull();
	let prevented = 0;
	let promptCalls = 0;
	const promptEvent = {
		preventDefault() {
			prevented += 1;
		},
		prompt() {
			promptCalls += 1;
			return Promise.resolve();
		},
		userChoice: Promise.resolve({ outcome: 'accepted' })
	};
	harness.windowTarget.dispatch('beforeinstallprompt', promptEvent);

	expect(prevented).toBe(1);
	expect(promptCalls).toBe(0);
	expect(harness.controller.getState().installPromptAvailable).toBe(true);
	expect(selectInstallCta(harness.controller.getState())).toMatchObject({
		kind: 'prompt',
		title: 'Install app',
		message: 'Install this app for quick access from your home screen.',
		installLabel: 'Install',
		dismissLabel: 'Not now'
	});

	expect(await harness.controller.promptInstall()).toBe('accepted');
	expect(promptCalls).toBe(1);
	expect(harness.controller.getState().installed).toBe(true);
	expect(harness.controller.getState().installPromptAvailable).toBe(false);
	expect(selectInstallCta(harness.controller.getState())).toBeNull();
	expect(await harness.controller.promptInstall()).toBe('unavailable');

	const dismissedHarness = createHarness();
	dismissedHarness.controller.start();
	await flush();
	dismissedHarness.controller.handleBeforeInstallPrompt({
		prompt: () => Promise.resolve(),
		userChoice: Promise.resolve({ outcome: 'dismissed' })
	});
	expect(await dismissedHarness.controller.promptInstall()).toBe('dismissed');
	expect(dismissedHarness.controller.getState().installDismissed).toBe(true);
	expect(selectInstallCta(dismissedHarness.controller.getState())).toBeNull();
});

test('iOS Home Screen instructions require iOS and non-standalone state', async () => {
	const iphoneUserAgent =
		'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
	const ios = createHarness({
		navigator: { userAgent: iphoneUserAgent, platform: 'iPhone' }
	});
	ios.controller.start();
	await flush();

	const cta = selectInstallCta(ios.controller.getState());
	expect(cta).toMatchObject({
		kind: 'ios',
		title: 'Install on iPhone or iPad',
		message: 'In Safari, tap Share, then choose Add to Home Screen.',
		dismissLabel: 'Dismiss'
	});
	ios.controller.dismissInstall();
	expect(selectInstallCta(ios.controller.getState())).toBeNull();

	const standaloneIos = createHarness({
		navigator: { userAgent: iphoneUserAgent, platform: 'iPhone', standalone: true }
	});
	standaloneIos.controller.start();
	await flush();
	expect(standaloneIos.controller.getState().standalone).toBe(true);
	expect(selectInstallCta(standaloneIos.controller.getState())).toBeNull();

	expect(
		detectIos({
			userAgent:
				'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15',
			platform: 'MacIntel',
			maxTouchPoints: 5
		})
	).toBe(true);
	expect(
		detectIos({
			userAgent:
				'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15',
			platform: 'MacIntel',
			maxTouchPoints: 0
		})
	).toBe(false);
});

test('standalone awareness uses display-mode and navigator.standalone', async () => {
	expect(detectStandalone({ standalone: true }, null)).toBe(true);
	expect(
		detectStandalone({ standalone: false }, (query) => ({
			matches: query === '(display-mode: standalone)'
		}))
	).toBe(true);
	expect(detectStandalone({ standalone: false }, () => ({ matches: false }))).toBe(false);

	const harness = createHarness();
	harness.controller.start();
	await flush();
	expect(harness.controller.getState().standalone).toBe(false);

	harness.media.setMatches(true);
	expect(harness.controller.getState().standalone).toBe(true);

	harness.controller.handleBeforeInstallPrompt({
		prompt: () => Promise.resolve()
	});
	expect(harness.controller.getState().installPromptAvailable).toBe(false);
	expect(selectInstallCta(harness.controller.getState())).toBeNull();
});

test('offline and online notifications follow connectivity events', async () => {
	const harness = createHarness();
	harness.controller.start();
	await flush();
	expect(selectConnectivityNotice(harness.controller.getState())).toBeNull();

	harness.windowTarget.dispatch('offline', {});
	expect(harness.controller.getState().online).toBe(false);
	expect(selectConnectivityNotice(harness.controller.getState())).toMatchObject({
		kind: 'offline',
		message:
			'You are offline. Cached views may still be available; network requests resume when you reconnect.'
	});

	harness.windowTarget.dispatch('online', {});
	expect(harness.controller.getState().online).toBe(true);
	expect(harness.controller.getState().reconnected).toBe(true);
	expect(selectConnectivityNotice(harness.controller.getState())).toEqual({
		kind: 'online',
		message: 'You are back online.'
	});

	harness.controller.dismissConnectivityNotice();
	expect(selectConnectivityNotice(harness.controller.getState())).toBeNull();

	const initiallyOffline = createHarness({ online: false });
	expect(initiallyOffline.controller.getState().online).toBe(false);
	expect(selectConnectivityNotice(initiallyOffline.controller.getState())?.kind).toBe('offline');
});

test('disabled PWA never registers, listens or unregisters workers', async () => {
	const harness = createHarness({ enabled: false });
	harness.controller.start();
	await flush();

	expect(harness.serviceWorker.registerCalls).toHaveLength(0);
	expect(harness.controller.getState().status).toBe('disabled');
	expect(harness.windowTarget.addedTypes).toEqual([]);
	expect(harness.documentTarget.addedTypes).toEqual([]);
	expect(harness.bus.createdCount()).toBe(0);
	expect(harness.storage.data.size).toBe(0);
	expect(selectUpdateToast(harness.controller.getState())).toBeNull();
	expect(selectInstallCta(harness.controller.getState())).toBeNull();
	expect(selectConnectivityNotice(harness.controller.getState())).toBeNull();
	harness.controller.stop();
	expect(harness.registration.unregisterCalls).toBe(0);

	expect(
		resolveRegistrationPlan({
			enabled: true,
			browser: true,
			prod: false,
			origin: 'https://app.example',
			serviceWorker: harness.serviceWorker
		})
	).toMatchObject({ shouldRegister: false, reason: 'not-production' });
	expect(
		resolveRegistrationPlan({
			enabled: true,
			browser: true,
			prod: true,
			origin: 'http://app.example',
			secureContext: false,
			serviceWorker: harness.serviceWorker
		})
	).toMatchObject({ shouldRegister: false, reason: 'insecure-context' });
	const devHarness = createHarness({ prod: false });
	devHarness.controller.start();
	await flush();
	expect(devHarness.serviceWorker.registerCalls).toHaveLength(0);
});

test('SSR-safe modules avoid browser globals and never register without a browser', async () => {
	expect(typeof window).toBe('undefined');
	const runtime = createBrowserRuntime({ prod: true });
	expect(runtime.browser).toBe(false);
	expect(runtime.prod).toBe(false);
	expect(createNullRuntime().browser).toBe(false);
	expect(createNullRuntime().serviceWorker).toBeNull();

	const ssrHarness = createHarness({ browser: false });
	ssrHarness.controller.start();
	await flush();
	expect(ssrHarness.serviceWorker.registerCalls).toHaveLength(0);
	expect(ssrHarness.windowTarget.addedTypes).toEqual([]);
	expect(ssrHarness.controller.getState().status).toBe('disabled');
	expect(
		resolveRegistrationPlan({
			enabled: true,
			browser: false,
			prod: true,
			origin: 'https://app.example'
		})
	).toMatchObject({ shouldRegister: false, reason: 'not-browser' });
	expect(
		detectPwaCapabilities({
			enabled: true,
			browser: true,
			prod: true,
			navigator: null,
			origin: 'http://example.com'
		})
	).toMatchObject({
		serviceWorkerSupported: false,
		secureContext: false,
		canRegister: false,
		online: true,
		ios: false
	});
});

test('explicit rollback unregisters only the exact own scope and script', async () => {
	const own = createFakeRegistration({
		scope: 'https://app.example/',
		scriptURL: 'https://app.example/service-worker.js'
	});
	const otherScope = createFakeRegistration({
		scope: 'https://app.example/admin/',
		scriptURL: 'https://app.example/service-worker.js'
	});
	const otherScript = createFakeRegistration({
		scope: 'https://app.example/',
		scriptURL: 'https://app.example/other-sw.js'
	});
	const crossOrigin = createFakeRegistration({
		scope: 'https://evil.example/',
		scriptURL: 'https://evil.example/service-worker.js'
	});
	const queryScript = createFakeRegistration({
		scope: 'https://app.example/',
		scriptURL: 'https://app.example/service-worker.js?v=1'
	});
	const noScript = createFakeRegistration({
		scope: 'https://app.example/',
		scriptURL: null
	});
	const all = [own, otherScope, otherScript, crossOrigin, queryScript, noScript];
	const harness = createHarness({
		registration: own,
		registrations: all
	});
	harness.controller.start();
	await flush();
	harness.controller.stop();
	expect(all.map((registration) => registration.unregisterCalls)).toEqual([0, 0, 0, 0, 0, 0]);

	expect(await harness.controller.unregisterOwnRegistration({ confirm: false })).toEqual({
		skipped: true,
		matched: 0,
		unregistered: 0
	});
	expect(all.map((registration) => registration.unregisterCalls)).toEqual([0, 0, 0, 0, 0, 0]);

	expect(await harness.controller.unregisterOwnRegistration({ confirm: true })).toEqual({
		skipped: false,
		matched: 1,
		unregistered: 1
	});
	expect(all.map((registration) => registration.unregisterCalls)).toEqual([1, 0, 0, 0, 0, 0]);
});

test('channel messages and safe storage flags stay typed and minimal', () => {
	expect(
		parsePwaChannelMessage({
			type: 'update-available',
			tabId: 'tab-b',
			at: 12.9,
			token: 'secret-token'
		})
	).toEqual({ type: 'update-available', tabId: 'tab-b', at: 12 });
	expect(
		parsePwaChannelMessage({
			type: 'update-activated',
			tabId: 'tab-b',
			at: 12,
			version: 'build 2/../',
			extra: 'ignored'
		})
	).toEqual({
		type: 'update-activated',
		tabId: 'tab-b',
		at: 12,
		version: 'build_2_..'
	});
	expect(parsePwaChannelMessage({ type: 'unknown', tabId: 'tab-b', at: 1 })).toBeNull();
	expect(parsePwaChannelMessage({ type: 'update-available', tabId: '', at: 1 })).toBeNull();
	expect(parsePwaChannelMessage({ type: 'update-available', tabId: 'bad tab', at: 1 })).toBeNull();
	expect(parsePwaChannelMessage('raw')).toBeNull();
	expect(PWA_CHANNEL_NAME).toBe('svelte-rust-starter:pwa');

	const unsafeFlag = {
		status: 'update-available',
		at: 123.9,
		version: 'build 2',
		token: 'secret-token'
	};
	const encoded = encodeSafeFlag(unsafeFlag as PwaStoredFlag);
	expect(encoded).toBe('{"status":"update-available","at":123,"version":"build_2"}');
	expect(encoded).not.toContain('secret-token');
	expect(parseSafeFlag(encoded)).toEqual({
		status: 'update-available',
		at: 123,
		version: 'build_2'
	});
	expect(parseSafeFlag('not json')).toBeNull();
	expect(parseSafeFlag('{"status":"other","at":1}')).toBeNull();

	const harness = createHarness();
	harness.controller.start();
	harness.controller.handleStorageEvent({
		key: PWA_FLAG_STORAGE_KEY,
		newValue: encodeSafeFlag({ status: 'update-available', at: 5 })
	});
	expect(harness.controller.getState().peerUpdateAvailable).toBe(true);
	expect(harness.controller.getState().updateAvailable).toBe(true);
	harness.controller.stop();
});

test('reducer state machine keeps waiting state after Later and blocks dirty activation', () => {
	let state = createInitialPwaState({
		enabled: true,
		browser: true,
		supported: true,
		online: true
	});
	expect(state.status).toBe('idle');
	state = reducePwaState(state, { type: 'REGISTER_START' });
	expect(state.status).toBe('registering');
	state = reducePwaState(state, { type: 'REGISTER_READY' });
	expect(state.status).toBe('ready');
	state = reducePwaState(state, { type: 'UPDATE_WAITING' });
	expect(selectUpdateToast(state)?.kind).toBe('available');

	const dismissed = reducePwaState(state, { type: 'UPDATE_DISMISSED' });
	expect(dismissed.updateAvailable).toBe(true);
	expect(dismissed.updateDismissed).toBe(true);
	expect(selectUpdateToast(dismissed)).toBeNull();

	const dirty = reducePwaState(state, { type: 'DIRTY_CHANGED', dirty: true });
	const blocked = reducePwaState(dirty, { type: 'ACTIVATE_REQUESTED' });
	expect(blocked.activating).toBe(false);
	expect(blocked.unsavedBlocked).toBe(true);
	expect(selectUpdateToast(blocked)?.kind).toBe('unsaved');

	const activating = reducePwaState(state, { type: 'ACTIVATE_REQUESTED' });
	expect(activating.activating).toBe(true);
	const activated = reducePwaState(activating, {
		type: 'UPDATE_ACTIVATED',
		version: 'build-2'
	});
	expect(activated.needsReload).toBe(true);
	expect(selectUpdateToast(activated)?.kind).toBe('reload-ready');
	const reloading = reducePwaState(activated, { type: 'RELOAD_REQUESTED' });
	expect(reloading.reloading).toBe(true);
});
