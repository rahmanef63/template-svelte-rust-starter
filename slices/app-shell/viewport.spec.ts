import { describe, expect, it, vi } from 'vitest';
import {
	observeShellViewport,
	resolveShellViewport,
	type ShellViewportState,
	type ShellViewportTarget
} from './viewport';

type Listener = () => void;

function createListenerMap() {
	return {
		map: new Map<string, Set<Listener>>(),
		add(type: string, listener: Listener) {
			const listeners = this.map.get(type) ?? new Set<Listener>();
			listeners.add(listener);
			this.map.set(type, listeners);
		},
		remove(type: string, listener: Listener) {
			this.map.get(type)?.delete(listener);
		},
		count(type: string) {
			return this.map.get(type)?.size ?? 0;
		},
		total() {
			let total = 0;
			for (const listeners of this.map.values()) total += listeners.size;
			return total;
		}
	};
}

function createFakeShellViewport(layoutHeight = 844, visualHeight = 844) {
	const viewportEvents = createListenerMap();
	const windowEvents = createListenerMap();
	const frames = new Map<number, FrameRequestCallback>();
	let nextFrame = 1;
	let innerHeight = layoutHeight;
	const visualViewport = {
		height: visualHeight,
		offsetTop: 0,
		scale: 1,
		addEventListener(type: 'resize' | 'scroll', listener: Listener) {
			viewportEvents.add(type, listener);
		},
		removeEventListener(type: 'resize' | 'scroll', listener: Listener) {
			viewportEvents.remove(type, listener);
		}
	};
	const target: ShellViewportTarget = {
		get innerHeight() {
			return innerHeight;
		},
		visualViewport,
		addEventListener(type, listener) {
			windowEvents.add(type, listener);
		},
		removeEventListener(type, listener) {
			windowEvents.remove(type, listener);
		},
		requestAnimationFrame(callback) {
			const handle = nextFrame++;
			frames.set(handle, callback);
			return handle;
		},
		cancelAnimationFrame(handle) {
			frames.delete(handle);
		}
	};
	return {
		target,
		visualViewport,
		viewportEvents,
		windowEvents,
		frames,
		setLayoutHeight(value: number) {
			innerHeight = value;
		},
		fireViewport(type: 'resize' | 'scroll') {
			for (const listener of [...(viewportEvents.map.get(type) ?? [])]) listener();
		},
		fireWindow(type: 'resize' | 'orientationchange') {
			for (const listener of [...(windowEvents.map.get(type) ?? [])]) listener();
		},
		flushFrames() {
			const callbacks = [...frames.values()];
			frames.clear();
			for (const callback of callbacks) callback(0);
		}
	};
}

describe('resolveShellViewport', () => {
	it('keeps the CSS dvh shell when metrics match or no visual viewport exists', () => {
		expect(resolveShellViewport(844, null)).toEqual({ height: null, offsetTop: 0 });
		expect(resolveShellViewport(844, { height: 844, offsetTop: 0, scale: 1 })).toEqual({
			height: null,
			offsetTop: 0
		});
		expect(resolveShellViewport(844, { height: 843.4, offsetTop: 0, scale: 1 })).toEqual({
			height: null,
			offsetTop: 0
		});
	});

	it('follows keyboard-like visual viewport shrink and clamps the offset', () => {
		expect(resolveShellViewport(844, { height: 420.8, offsetTop: 0, scale: 1 })).toEqual({
			height: 420,
			offsetTop: 0
		});
		expect(resolveShellViewport(844, { height: 420, offsetTop: 48.4, scale: 1 })).toEqual({
			height: 420,
			offsetTop: 48
		});
		expect(resolveShellViewport(844, { height: 420, offsetTop: 900, scale: 1 })).toEqual({
			height: 420,
			offsetTop: 424
		});
		expect(resolveShellViewport(844, { height: 420, offsetTop: -30, scale: 1 })).toEqual({
			height: 420,
			offsetTop: 0
		});
	});

	it('leaves pinch zoom to the browser instead of resizing the layout', () => {
		expect(resolveShellViewport(844, { height: 420, offsetTop: 0, scale: 2 })).toEqual({
			height: null,
			offsetTop: 0
		});
		expect(resolveShellViewport(844, { height: 420, offsetTop: 50, scale: 1.005 })).toEqual({
			height: 420,
			offsetTop: 50
		});
	});

	it('ignores incomplete or invalid metrics', () => {
		expect(resolveShellViewport(0, { height: 420, offsetTop: 0, scale: 1 })).toEqual({
			height: null,
			offsetTop: 0
		});
		expect(resolveShellViewport(844, { height: 0, offsetTop: 0, scale: 1 })).toEqual({
			height: null,
			offsetTop: 0
		});
		expect(
			resolveShellViewport(844, {
				height: 420,
				offsetTop: Number.NaN,
				scale: 1
			})
		).toEqual({ height: 420, offsetTop: 0 });
	});
});

describe('observeShellViewport', () => {
	it('emits initial metrics, coalesces resize work and skips unchanged updates', () => {
		const fake = createFakeShellViewport();
		const changes: ShellViewportState[] = [];
		const stop = observeShellViewport(fake.target, (state) => changes.push(state));

		expect(changes).toEqual([{ height: null, offsetTop: 0 }]);
		expect(fake.viewportEvents.count('resize')).toBe(1);
		expect(fake.viewportEvents.count('scroll')).toBe(1);
		expect(fake.windowEvents.count('resize')).toBe(1);
		expect(fake.windowEvents.count('orientationchange')).toBe(1);

		fake.visualViewport.height = 420;
		fake.fireViewport('resize');
		fake.fireViewport('scroll');
		fake.fireWindow('resize');
		expect(fake.frames.size).toBe(1);
		fake.flushFrames();
		expect(changes.at(-1)).toEqual({ height: 420, offsetTop: 0 });

		fake.fireWindow('orientationchange');
		fake.flushFrames();
		expect(changes).toHaveLength(2);

		fake.setLayoutHeight(390);
		fake.visualViewport.height = 390;
		fake.fireWindow('resize');
		fake.flushFrames();
		expect(changes.at(-1)).toEqual({ height: null, offsetTop: 0 });
		expect(changes).toHaveLength(3);
		stop();
	});

	it('detaches every listener and cancels pending frames on teardown', () => {
		const fake = createFakeShellViewport();
		const onChange = vi.fn();
		const stop = observeShellViewport(fake.target, onChange);

		fake.visualViewport.height = 420;
		fake.fireViewport('resize');
		expect(fake.frames.size).toBe(1);

		stop();
		expect(fake.viewportEvents.total()).toBe(0);
		expect(fake.windowEvents.total()).toBe(0);
		expect(fake.frames.size).toBe(0);

		fake.fireViewport('resize');
		fake.fireWindow('orientationchange');
		fake.flushFrames();
		expect(onChange).toHaveBeenCalledTimes(1);
		stop();
		expect(fake.viewportEvents.total()).toBe(0);
	});

	it('does nothing when visualViewport is unavailable', () => {
		const windowEvents = createListenerMap();
		const target: ShellViewportTarget = {
			innerHeight: 844,
			visualViewport: null,
			addEventListener(type, listener) {
				windowEvents.add(type, listener);
			},
			removeEventListener(type, listener) {
				windowEvents.remove(type, listener);
			},
			requestAnimationFrame: () => 1,
			cancelAnimationFrame: () => {}
		};
		const onChange = vi.fn();
		const stop = observeShellViewport(target, onChange);
		expect(onChange).not.toHaveBeenCalled();
		expect(windowEvents.total()).toBe(0);
		stop();
	});
});
