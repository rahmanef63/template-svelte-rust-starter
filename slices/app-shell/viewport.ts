export type ShellViewportState = {
	height: number | null;
	offsetTop: number;
};

export type VisualViewportMetrics = {
	height: number;
	offsetTop: number;
	scale: number;
};

export type ShellViewportTarget = {
	readonly innerHeight: number;
	readonly visualViewport:
		| (VisualViewportMetrics & {
				addEventListener(
					type: 'resize' | 'scroll',
					listener: () => void,
					options?: AddEventListenerOptions
				): void;
				removeEventListener(type: 'resize' | 'scroll', listener: () => void): void;
		  })
		| null;
	addEventListener(
		type: 'resize' | 'orientationchange',
		listener: () => void,
		options?: AddEventListenerOptions
	): void;
	removeEventListener(type: 'resize' | 'orientationchange', listener: () => void): void;
	requestAnimationFrame(callback: FrameRequestCallback): number;
	cancelAnimationFrame(handle: number): void;
};

const DEFAULT_STATE: ShellViewportState = { height: null, offsetTop: 0 };

export function resolveShellViewport(
	layoutHeight: number,
	viewport: VisualViewportMetrics | null
): ShellViewportState {
	if (!Number.isFinite(layoutHeight) || layoutHeight <= 0 || !viewport) return { ...DEFAULT_STATE };
	if (!Number.isFinite(viewport.height) || viewport.height <= 0) return { ...DEFAULT_STATE };
	if (!Number.isFinite(viewport.scale) || viewport.scale > 1.01) return { ...DEFAULT_STATE };
	if (viewport.height >= layoutHeight - 1) return { ...DEFAULT_STATE };

	const height = Math.floor(viewport.height);
	const maxOffset = Math.max(0, Math.floor(layoutHeight) - height);
	const rawOffset = Number.isFinite(viewport.offsetTop) ? viewport.offsetTop : 0;
	const offsetTop = Math.min(Math.max(0, Math.round(rawOffset)), maxOffset);
	return { height, offsetTop };
}

export function observeShellViewport(
	target: ShellViewportTarget,
	onChange: (state: ShellViewportState) => void
): () => void {
	const viewport = target.visualViewport;
	if (!viewport) return () => {};

	let frame: number | null = null;
	let last: ShellViewportState | null = null;

	const apply = () => {
		const next = resolveShellViewport(target.innerHeight, viewport);
		if (last && last.height === next.height && last.offsetTop === next.offsetTop) return;
		last = next;
		onChange(next);
	};

	const schedule = () => {
		if (frame !== null) return;
		frame = target.requestAnimationFrame(() => {
			frame = null;
			apply();
		});
	};

	apply();
	viewport.addEventListener('resize', schedule, { passive: true });
	viewport.addEventListener('scroll', schedule, { passive: true });
	target.addEventListener('resize', schedule, { passive: true });
	target.addEventListener('orientationchange', schedule, { passive: true });

	let active = true;
	return () => {
		if (!active) return;
		active = false;
		if (frame !== null) {
			target.cancelAnimationFrame(frame);
			frame = null;
		}
		viewport.removeEventListener('resize', schedule);
		viewport.removeEventListener('scroll', schedule);
		target.removeEventListener('resize', schedule);
		target.removeEventListener('orientationchange', schedule);
	};
}
