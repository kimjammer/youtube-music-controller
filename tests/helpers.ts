import { DataTypes, MediaType, SongInfo } from "../src/common/api-types";
import { SettingsClientLike, WsClientLike } from "../src/common/player-state-store";
import { GlobalSettings } from "../src/common/types";

export class FakeWsClient implements WsClientLike {
	private subscribers = new Map<DataTypes, Array<(data: any) => void>>();
	private connectionListeners: Array<(connected: boolean) => void> = [];
	public settingsProvider: (() => GlobalSettings | Promise<GlobalSettings>) | null = null;

	subscribe(dataType: DataTypes, callback: (data: any) => void): void {
		const list = this.subscribers.get(dataType) ?? [];
		list.push(callback);
		this.subscribers.set(dataType, list);
	}

	unsubscribe(dataType: DataTypes, callback: (data: any) => void): void {
		const list = this.subscribers.get(dataType) ?? [];
		this.subscribers.set(
			dataType,
			list.filter((cb) => cb !== callback)
		);
	}

	setSettingsProvider(provider: (() => GlobalSettings | Promise<GlobalSettings>) | null): void {
		this.settingsProvider = provider;
	}

	onConnectionChange(callback: (connected: boolean) => void): void {
		this.connectionListeners.push(callback);
	}

	offConnectionChange(callback: (connected: boolean) => void): void {
		this.connectionListeners = this.connectionListeners.filter((cb) => cb !== callback);
	}

	emit(dataType: DataTypes, data: any): void {
		const list = this.subscribers.get(dataType) ?? [];
		for (const cb of list) {
			cb(data);
		}
	}

	emitConnectionChange(connected: boolean): void {
		for (const cb of this.connectionListeners) {
			cb(connected);
		}
	}
}

export class FakeSettingsClient implements SettingsClientLike {
	public getCalls = 0;
	public setCalls = 0;
	public current: GlobalSettings;
	private listeners: Array<(ev: { settings: GlobalSettings }) => void> = [];

	constructor(initial?: Partial<GlobalSettings>) {
		this.current = {
			host: initial?.host ?? "127.0.0.1",
			port: initial?.port ?? 26538,
			auth_token: initial?.auth_token ?? "test-token",
			auth_ok: initial?.auth_ok ?? true,
			conn_ok: initial?.conn_ok ?? true
		};
	}

	async getGlobalSettings<T = GlobalSettings>(): Promise<T> {
		this.getCalls++;
		return { ...this.current } as unknown as T;
	}

	async setGlobalSettings(settings: GlobalSettings): Promise<void> {
		this.setCalls++;
		this.current = { ...settings };
	}

	onDidReceiveGlobalSettings<T = GlobalSettings>(
		listener: (ev: { settings: T }) => void
	): { dispose(): void } {
		const wrapped = listener as unknown as (ev: { settings: GlobalSettings }) => void;
		this.listeners.push(wrapped);
		return {
			dispose: () => {
				this.listeners = this.listeners.filter((l) => l !== wrapped);
			}
		};
	}

	pushSettingsUpdate(patch: Partial<GlobalSettings>): void {
		this.current = { ...this.current, ...patch };
		for (const listener of this.listeners) {
			listener({ settings: { ...this.current } });
		}
	}
}

export function makeSong(overrides: Partial<SongInfo> = {}): SongInfo {
	return {
		title: "Test Track",
		artist: "Test Artist",
		album: "Test Album",
		views: 1000,
		songDuration: 200,
		elapsedSeconds: 10,
		isPaused: false,
		videoId: "vid-1",
		mediaType: MediaType.Audio,
		imageSrc: "",
		...overrides
	};
}

export function createMockKeyEvent(id: string, row = 0, column = 0) {
	const images: string[] = [];
	const titles: string[] = [];
	let alertCount = 0;

	const action = {
		id,
		isKey: () => true,
		isNeoInfobar: () => false,
		setImage: async (img: string) => {
			images.push(img);
		},
		setTitle: async (title: string) => {
			titles.push(title);
		},
		showAlert: async () => {
			alertCount++;
		},
		setSettings: async () => {}
	};

	const ev = {
		action,
		payload: {
			isInMultiAction: false,
			coordinates: { row, column },
			settings: {}
		}
	};

	return {
		ev: ev as any,
		images,
		titles,
		getAlertCount: () => alertCount
	};
}

export function createMockNeoEvent(id: string, settings: Record<string, any> = {}) {
	const layouts: string[] = [];
	const feedbacks: Array<Record<string, any>> = [];

	const action = {
		id,
		isKey: () => false,
		isNeoInfobar: () => true,
		setFeedbackLayout: async (layout: string) => {
			layouts.push(layout);
		},
		setFeedback: async (feedback: Record<string, any>) => {
			feedbacks.push(feedback);
		}
	};

	const ev = {
		action,
		payload: {
			isInMultiAction: false,
			settings
		}
	};

	return {
		ev: ev as any,
		layouts,
		feedbacks
	};
}

export async function flushMicrotasks(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 0));
}
