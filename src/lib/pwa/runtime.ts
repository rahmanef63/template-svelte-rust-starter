import type {
	ChannelLike,
	MediaQueryReader,
	NavigatorLike,
	ServiceWorkerContainerLike,
	StorageLike
} from './environment.ts';

export interface PwaListenerTarget {
	addEventListener(type: string, listener: (event: unknown) => void, options?: unknown): void;
	removeEventListener(type: string, listener: (event: unknown) => void, options?: unknown): void;
}

export interface PwaLocationLike {
	origin?: string;
	reload?: () => void;
}

export interface PwaRuntime {
	browser: boolean;
	prod: boolean;
	navigator: NavigatorLike | null;
	serviceWorker: ServiceWorkerContainerLike | null;
	media: MediaQueryReader | null;
	windowEvents: PwaListenerTarget | null;
	documentEvents: PwaListenerTarget | null;
	location: PwaLocationLike | null;
	createChannel: ((name: string) => ChannelLike | null) | null;
	storage: StorageLike | null;
	now: () => number;
	tabId: string;
	secureContext?: boolean;
}

export function createNullRuntime(): PwaRuntime {
	return {
		browser: false,
		prod: false,
		navigator: null,
		serviceWorker: null,
		media: null,
		windowEvents: null,
		documentEvents: null,
		location: null,
		createChannel: null,
		storage: null,
		now: () => Date.now(),
		tabId: 'ssr',
		secureContext: false
	};
}

function createTabId(): string {
	try {
		const cryptoApi = globalThis.crypto;
		if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
			return `tab-${cryptoApi.randomUUID()}`;
		}
	} catch {
		// Fall through to a random in-memory id.
	}
	return `tab-${Math.random().toString(36).slice(2, 12)}`;
}

export function createBrowserRuntime(options?: { prod?: boolean }): PwaRuntime {
	if (typeof window === 'undefined' || typeof navigator === 'undefined') {
		return createNullRuntime();
	}

	const nav = navigator as unknown as NavigatorLike & { serviceWorker?: unknown };
	const serviceWorker =
		nav.serviceWorker && typeof nav.serviceWorker === 'object'
			? (nav.serviceWorker as ServiceWorkerContainerLike)
			: null;

	const media: MediaQueryReader | null =
		typeof window.matchMedia === 'function'
			? (query) => {
					try {
						return window.matchMedia(query) as unknown as {
							matches: boolean;
							addEventListener?: (type: string, listener: (event: unknown) => void) => void;
							removeEventListener?: (type: string, listener: (event: unknown) => void) => void;
						};
					} catch {
						return null;
					}
				}
			: null;

	let storage: StorageLike | null;
	try {
		storage = window.localStorage as unknown as StorageLike;
	} catch {
		storage = null;
	}

	let createChannel: ((name: string) => ChannelLike | null) | null = null;
	try {
		if (typeof window.BroadcastChannel === 'function') {
			createChannel = (name: string): ChannelLike | null => {
				try {
					return new window.BroadcastChannel(name) as unknown as ChannelLike;
				} catch {
					return null;
				}
			};
		}
	} catch {
		createChannel = null;
	}

	const win = window as unknown as PwaListenerTarget & {
		isSecureContext?: boolean;
		location?: { origin?: string; reload?: () => void };
	};
	const doc = typeof document !== 'undefined' ? (document as unknown as PwaListenerTarget) : null;

	return {
		browser: true,
		prod: options?.prod === true,
		navigator: {
			userAgent: nav.userAgent,
			platform: nav.platform,
			maxTouchPoints: nav.maxTouchPoints,
			standalone: (nav as { standalone?: boolean }).standalone,
			get onLine() {
				return nav.onLine;
			}
		},
		serviceWorker,
		media,
		windowEvents: win,
		documentEvents: doc,
		location: {
			origin: win.location?.origin,
			reload: () => {
				win.location?.reload?.();
			}
		},
		createChannel,
		storage,
		now: () => Date.now(),
		tabId: createTabId(),
		secureContext: win.isSecureContext === true
	};
}
