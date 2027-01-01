import { Signal } from '@lit-labs/signals';
import { signalObject } from 'signal-utils/object';

type AccessorDescriptor<T> = { get?: () => T; set?: (v: T) => void };

// KEEP: an instance built without its constructor (`Object.create`) has no accessor storage to read
function readInitializer<T>(initial: () => T, instance: object): T | undefined {
	try {
		return initial.call(instance);
	} catch {
		return undefined;
	}
}

export function signalState<T>(options?: { afterChange?: (target: any, value: T) => void }) {
	return (_target: any, _fieldName: string, targetFields: AccessorDescriptor<T>) => {
		const initial = targetFields.get;
		if (initial == null || targetFields.set == null) {
			throw new Error(`@signalState can only be used on accessors`);
		}

		// KEEP: one signal per instance, seeded from the accessor's initializer — a legacy decorator runs once per class
		const signals = new WeakMap<object, Signal.State<T>>();
		function getSignal(instance: object): Signal.State<T> {
			let signal = signals.get(instance);
			if (signal == null) {
				signal = new Signal.State(readInitializer(initial!, instance) as T);
				signals.set(instance, signal);
			}
			return signal;
		}

		// oxlint-disable-next-line typescript/no-unsafe-return
		return {
			get: function (this: object) {
				return getSignal(this).get();
			},
			set: function (this: object, value: T) {
				getSignal(this).set(value);
				options?.afterChange?.(this, value);
			},
		} as any;
	};
}

export const signalObjectState = <T extends Record<PropertyKey, unknown> | undefined>(options?: {
	afterChange?: (target: any, value: T) => void;
}) => {
	return (_target: any, _fieldName: string, targetFields: AccessorDescriptor<T>) => {
		const initial = targetFields.get;
		if (initial == null || targetFields.set == null) {
			throw new Error(`@signalObjectState can only be used on accessors`);
		}

		// KEEP: one signal object per instance, seeded from the accessor's initializer — see `signalState`
		const signals = new WeakMap<object, Record<PropertyKey, unknown>>();
		function getSignal(instance: object): Record<PropertyKey, unknown> {
			let signal = signals.get(instance);
			if (signal == null) {
				signal = signalObject(readInitializer(initial!, instance));
				signals.set(instance, signal);
			}
			return signal;
		}

		// oxlint-disable-next-line typescript/no-unsafe-return
		return {
			get: function (this: object) {
				return getSignal(this);
			},
			set: function (this: object, value: any) {
				const signal = getSignal(this);
				for (const [k, v] of Object.entries(value)) {
					signal[k] = v;
				}
				options?.afterChange?.(this, value);
			},
		} as any;
	};
};
