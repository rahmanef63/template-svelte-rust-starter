// Optional development-only diagnostic: build/update status and viewport only.
// Never runs in production (requires explicit dev: true), has no session, storage,
// cookies, network or user identifiers.

export const PERF_VITALS_DIAGNOSTIC_ENV = 'PUBLIC_PERF_VITALS_DIAGNOSTIC';
export const VITALS_DIAGNOSTIC_MAX_DIMENSION = 65_535;
export const VITALS_DIAGNOSTIC_MAX_DPR = 16;

export type VitalsDiagnosticUpdate = 'available' | 'current' | 'unknown';

export interface VitalsDiagnosticViewport {
	readonly width: number;
	readonly height: number;
	readonly devicePixelRatio: number;
}

export interface VitalsDiagnosticSnapshot {
	readonly build: string;
	readonly update: VitalsDiagnosticUpdate;
	readonly viewport: VitalsDiagnosticViewport;
}

export interface VitalsDiagnosticInput {
	readonly build?: unknown;
	readonly update?: unknown;
	readonly width?: unknown;
	readonly height?: unknown;
	readonly devicePixelRatio?: unknown;
}

export interface VitalsDiagnosticWindowLike {
	readonly innerWidth?: number;
	readonly innerHeight?: number;
	readonly devicePixelRatio?: number;
	addEventListener(type: string, listener: (event: unknown) => void): void;
	removeEventListener(type: string, listener: (event: unknown) => void): void;
}

export interface VitalsDiagnosticOptions {
	/** Must be literal true (for example `$app/environment` dev); anything else is inert. */
	readonly dev?: boolean;
	readonly env?: Readonly<Record<string, string | undefined>>;
	readonly buildId?: string;
	readonly update?: VitalsDiagnosticUpdate | (() => VitalsDiagnosticUpdate);
	readonly viewport?: () => {
		readonly width?: number;
		readonly height?: number;
		readonly devicePixelRatio?: number;
	};
	readonly window?: VitalsDiagnosticWindowLike | null;
	readonly onSnapshot?: (snapshot: VitalsDiagnosticSnapshot) => void;
}

export interface VitalsDiagnosticSession {
	readonly snapshot: () => VitalsDiagnosticSnapshot | undefined;
	readonly stop: () => void;
}

const BUILD_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const UPDATES: readonly VitalsDiagnosticUpdate[] = ['available', 'current', 'unknown'];

export function isVitalsDiagnosticEnabled(value: string | undefined | null): boolean {
	return value === 'true';
}

function boundedDimension(value: unknown): number {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
	return Math.min(VITALS_DIAGNOSTIC_MAX_DIMENSION, Math.round(value));
}

function boundedDpr(value: unknown): number {
	if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 1;
	return Math.min(VITALS_DIAGNOSTIC_MAX_DPR, Math.round(value * 100) / 100);
}

function sanitizeUpdate(value: unknown): VitalsDiagnosticUpdate {
	return typeof value === 'string' && UPDATES.includes(value as VitalsDiagnosticUpdate)
		? (value as VitalsDiagnosticUpdate)
		: 'unknown';
}

/** Rebuild the diagnostic snapshot from allowlisted status fields only. */
export function createVitalsDiagnosticSnapshot(
	input: VitalsDiagnosticInput = {}
): VitalsDiagnosticSnapshot {
	const build =
		typeof input.build === 'string' && BUILD_PATTERN.test(input.build) ? input.build : 'unknown';
	return Object.freeze({
		build,
		update: sanitizeUpdate(input.update),
		viewport: Object.freeze({
			width: boundedDimension(input.width),
			height: boundedDimension(input.height),
			devicePixelRatio: boundedDpr(input.devicePixelRatio)
		})
	});
}

function inertDiagnostic(): VitalsDiagnosticSession {
	return { snapshot: () => undefined, stop() {} };
}

export function initVitalsDiagnostic(
	options: VitalsDiagnosticOptions = {}
): VitalsDiagnosticSession {
	if (options.dev !== true) return inertDiagnostic();
	if (!isVitalsDiagnosticEnabled(options.env?.[PERF_VITALS_DIAGNOSTIC_ENV]))
		return inertDiagnostic();
	let win: VitalsDiagnosticWindowLike | null;
	try {
		win =
			options.window === undefined
				? typeof window !== 'undefined'
					? (window as unknown as VitalsDiagnosticWindowLike)
					: null
				: options.window;
	} catch {
		return inertDiagnostic();
	}
	let active = true;
	const updateValue = (): VitalsDiagnosticUpdate => {
		if (typeof options.update === 'function') {
			try {
				return sanitizeUpdate(options.update());
			} catch {
				return 'unknown';
			}
		}
		return sanitizeUpdate(options.update);
	};
	const build = () => {
		let viewport: { width?: number; height?: number; devicePixelRatio?: number };
		try {
			viewport = options.viewport
				? options.viewport()
				: {
						width: win?.innerWidth,
						height: win?.innerHeight,
						devicePixelRatio: win?.devicePixelRatio
					};
		} catch {
			viewport = {};
		}
		return createVitalsDiagnosticSnapshot({
			build: options.buildId,
			update: updateValue(),
			width: viewport.width,
			height: viewport.height,
			devicePixelRatio: viewport.devicePixelRatio
		});
	};
	let current = build();
	const notify = () => {
		if (!active) return;
		current = build();
		try {
			options.onSnapshot?.(current);
		} catch {
			// Diagnostic callbacks must never affect the page.
		}
	};
	if (win && typeof win.addEventListener === 'function') {
		try {
			win.addEventListener('resize', notify);
		} catch {
			// Listener binding is best-effort.
		}
	}
	return {
		snapshot: () => (active ? current : undefined),
		stop() {
			if (!active) return;
			active = false;
			if (win && typeof win.removeEventListener === 'function') {
				try {
					win.removeEventListener('resize', notify);
				} catch {
					// Cleanup is best-effort.
				}
			}
		}
	};
}
