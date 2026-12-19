import streamDeck from "@elgato/streamdeck";
import { ApiClient, SettingsAccessor } from "./api-client";
import {
	DataTypes,
	PlayerInfoData,
	PlayerStateChangedData,
	PositionChangedData,
	RepeatChangedData,
	RepeatMode,
	ShuffleChangedData,
	SongInfo,
	VideoChangedData,
	VolumeChangedData
} from "./api-types";
import { Endpoints } from "./endpoints";
import { GlobalSettings } from "./types";

export type StateInterest =
	| "song"
	| "playback"
	| "position"
	| "volume"
	| "repeat"
	| "shuffle"
	| "settings";

export type PlayerStateChangeReason =
	| "settings"
	| "connection"
	| "player-info"
	| "video-changed"
	| "player-state-changed"
	| "position-changed"
	| "volume-changed"
	| "repeat-changed"
	| "shuffle-changed";

export interface PlayerStateSnapshot {
	settings: GlobalSettings;
	connected: boolean;
	song: SongInfo | null;
	isPlaying: boolean | null;
	position: number;
	volume: number | null;
	muted: boolean | null;
	repeat: RepeatMode | null;
	shuffle: boolean | null;
}

export interface PlayerStateChangeEvent {
	reason: PlayerStateChangeReason;
	state: PlayerStateSnapshot;
}

export type PlayerStateListener = (event: PlayerStateChangeEvent) => void | Promise<void>;

export interface WsClientLike {
	subscribe(dataType: DataTypes, callback: (data: any) => void): void;
	unsubscribe?(dataType: DataTypes, callback: (data: any) => void): void;
	setSettingsProvider?(provider: (() => GlobalSettings | Promise<GlobalSettings>) | null): void;
	onConnectionChange?(callback: (connected: boolean) => void): void;
	offConnectionChange?(callback: (connected: boolean) => void): void;
}

export interface SettingsClientLike {
	getGlobalSettings<T = GlobalSettings>(): Promise<T>;
	setGlobalSettings(settings: GlobalSettings): Promise<void>;
	onDidReceiveGlobalSettings<T = GlobalSettings>(
		listener: (ev: { settings: T }) => void
	): { dispose(): void } | void;
}

export interface ApiClientLike {
	get(endpoint: string): Promise<any>;
	post(endpoint: string, body?: any): Promise<void>;
	setSettingsAccessor?(accessor: SettingsAccessor | null): void;
}

export interface PlayerStateStoreOptions {
	settingsClient?: SettingsClientLike;
	apiClient?: ApiClientLike;
}

type VolumeApiResponse = {
	state: number;
	isMuted: boolean;
};

type RepeatApiResponse = {
	mode: RepeatMode;
};

type ShuffleApiResponse = {
	state: boolean;
};

const DEFAULT_GLOBAL_SETTINGS: GlobalSettings = {
	host: "127.0.0.1",
	port: 26538,
	auth_token: "",
	auth_ok: false,
	conn_ok: true
};

/**
 * Centralized state coordinator for the YouTube Music Stream Deck plugin.
 *
 * Owns cached GlobalSettings, WebSocket event ingestion, active action visibility,
 * deduplicated paused-track song fetches, and optimistic volume updates.
 */
export class PlayerStateStore implements SettingsAccessor {
	private readonly wsClient: WsClientLike | null;
	private readonly settingsClient: SettingsClientLike;
	private readonly apiClient: ApiClientLike;

	private state: PlayerStateSnapshot = {
		settings: { ...DEFAULT_GLOBAL_SETTINGS },
		connected: false,
		song: null,
		isPlaying: null,
		position: 0,
		volume: null,
		muted: null,
		repeat: null,
		shuffle: null
	};

	private initialized = false;
	private listeners = new Set<PlayerStateListener>();
	private visibleInstances = new Map<string, Set<StateInterest>>();

	private volumeVersion = 0;
	private songEventVersion = 0;

	private inFlightSongFetch: Promise<SongInfo | null> | null = null;
	private inFlightVolumeFetch: Promise<VolumeApiResponse | null> | null = null;
	private inFlightRepeatFetch: Promise<RepeatMode | null> | null = null;
	private inFlightShuffleFetch: Promise<boolean | null> | null = null;

	private settingsListenerDisposable: { dispose(): void } | null = null;

	private readonly boundOnPlayerInfo: (data: PlayerInfoData) => void;
	private readonly boundOnVideoChanged: (data: VideoChangedData) => void;
	private readonly boundOnPlayerStateChanged: (data: PlayerStateChangedData) => void;
	private readonly boundOnPositionChanged: (data: PositionChangedData) => void;
	private readonly boundOnVolumeChanged: (data: VolumeChangedData) => void;
	private readonly boundOnRepeatChanged: (data: RepeatChangedData) => void;
	private readonly boundOnShuffleChanged: (data: ShuffleChangedData) => void;
	private readonly boundOnConnectionChange: (connected: boolean) => void;

	constructor(wsClient: WsClientLike | null = null, options: PlayerStateStoreOptions = {}) {
		this.wsClient = wsClient;
		this.settingsClient = options.settingsClient ?? (streamDeck.settings as unknown as SettingsClientLike);
		this.apiClient = options.apiClient ?? ApiClient;

		this.boundOnPlayerInfo = (data) => {
			void this.handlePlayerInfo(data);
		};
		this.boundOnVideoChanged = (data) => {
			void this.handleVideoChanged(data);
		};
		this.boundOnPlayerStateChanged = (data) => {
			void this.handlePlayerStateChanged(data);
		};
		this.boundOnPositionChanged = (data) => {
			void this.handlePositionChanged(data);
		};
		this.boundOnVolumeChanged = (data) => {
			void this.handleVolumeChanged(data);
		};
		this.boundOnRepeatChanged = (data) => {
			void this.handleRepeatChanged(data);
		};
		this.boundOnShuffleChanged = (data) => {
			void this.handleShuffleChanged(data);
		};
		this.boundOnConnectionChange = (connected) => {
			void this.handleConnectionChange(connected);
		};

		this.apiClient.setSettingsAccessor?.(this);

		if (this.wsClient) {
			this.wsClient.setSettingsProvider?.(() => this.getSettings());
			this.wsClient.subscribe(DataTypes.PlayerInfo, this.boundOnPlayerInfo);
			this.wsClient.subscribe(DataTypes.VideoChanged, this.boundOnVideoChanged);
			this.wsClient.subscribe(DataTypes.PlayerStateChanged, this.boundOnPlayerStateChanged);
			this.wsClient.subscribe(DataTypes.PositionChanged, this.boundOnPositionChanged);
			this.wsClient.subscribe(DataTypes.VolumeChanged, this.boundOnVolumeChanged);
			this.wsClient.subscribe(DataTypes.RepeatChanged, this.boundOnRepeatChanged);
			this.wsClient.subscribe(DataTypes.ShuffleChanged, this.boundOnShuffleChanged);
			this.wsClient.onConnectionChange?.(this.boundOnConnectionChange);
		}
	}

	/**
	 * Loads GlobalSettings once and subscribes to reactive GlobalSettings updates.
	 */
	public async initialize(): Promise<GlobalSettings> {
		if (this.initialized) {
			return this.getSettings();
		}

		this.apiClient.setSettingsAccessor?.(this);
		this.wsClient?.setSettingsProvider?.(() => this.getSettings());

		const raw = (await this.settingsClient.getGlobalSettings<Partial<GlobalSettings>>()) ?? {};
		let settingsChanged = false;
		const normalized: GlobalSettings = {
			host: raw.host || DEFAULT_GLOBAL_SETTINGS.host,
			port: raw.port || DEFAULT_GLOBAL_SETTINGS.port,
			auth_token: raw.auth_token ?? DEFAULT_GLOBAL_SETTINGS.auth_token,
			auth_ok: raw.auth_ok ?? DEFAULT_GLOBAL_SETTINGS.auth_ok,
			conn_ok: raw.conn_ok ?? DEFAULT_GLOBAL_SETTINGS.conn_ok
		};

		if (!raw.host || !raw.port || raw.auth_token === undefined || raw.auth_ok === undefined) {
			settingsChanged = true;
		}

		this.state.settings = normalized;

		if (settingsChanged) {
			await this.settingsClient.setGlobalSettings({ ...normalized });
		}

		const disposable = this.settingsClient.onDidReceiveGlobalSettings<Partial<GlobalSettings>>((event) => {
			const incoming = event.settings ?? {};
			this.state.settings = {
				host: incoming.host ?? this.state.settings.host,
				port: incoming.port ?? this.state.settings.port,
				auth_token: incoming.auth_token ?? this.state.settings.auth_token,
				auth_ok: incoming.auth_ok ?? this.state.settings.auth_ok,
				conn_ok: incoming.conn_ok ?? this.state.settings.conn_ok
			};
			void this.notify("settings");
		});
		if (disposable && typeof disposable.dispose === "function") {
			this.settingsListenerDisposable = disposable;
		}

		this.initialized = true;
		await this.notify("settings");
		return this.getSettings();
	}

	public dispose(): void {
		this.settingsListenerDisposable?.dispose();
		this.settingsListenerDisposable = null;
		if (this.wsClient) {
			this.wsClient.unsubscribe?.(DataTypes.PlayerInfo, this.boundOnPlayerInfo);
			this.wsClient.unsubscribe?.(DataTypes.VideoChanged, this.boundOnVideoChanged);
			this.wsClient.unsubscribe?.(DataTypes.PlayerStateChanged, this.boundOnPlayerStateChanged);
			this.wsClient.unsubscribe?.(DataTypes.PositionChanged, this.boundOnPositionChanged);
			this.wsClient.unsubscribe?.(DataTypes.VolumeChanged, this.boundOnVolumeChanged);
			this.wsClient.unsubscribe?.(DataTypes.RepeatChanged, this.boundOnRepeatChanged);
			this.wsClient.unsubscribe?.(DataTypes.ShuffleChanged, this.boundOnShuffleChanged);
			this.wsClient.offConnectionChange?.(this.boundOnConnectionChange);
		}
		this.listeners.clear();
		this.visibleInstances.clear();
	}

	/**
	 * Synchronous GlobalSettings accessor for ApiClient and WsClient.
	 */
	public getSettings(): GlobalSettings {
		return { ...this.state.settings };
	}

	/**
	 * Updates cached GlobalSettings and persists to Stream Deck without an extra getGlobalSettings IPC call.
	 */
	public async updateSettings(patch: Partial<GlobalSettings>): Promise<void> {
		this.state.settings = {
			...this.state.settings,
			...patch
		};
		await this.settingsClient.setGlobalSettings({ ...this.state.settings });
		await this.notify("settings");
	}

	/**
	 * Returns an immutable shallow snapshot of the current player state.
	 */
	public getState(): PlayerStateSnapshot {
		return {
			...this.state,
			settings: { ...this.state.settings }
		};
	}

	public subscribe(listener: PlayerStateListener): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	public registerVisibleInstance(instanceId: string, interests: StateInterest[]): void {
		this.visibleInstances.set(instanceId, new Set(interests));
	}

	public unregisterVisibleInstance(instanceId: string): void {
		this.visibleInstances.delete(instanceId);
	}

	public getVisibleInstanceCount(): number {
		return this.visibleInstances.size;
	}

	public hasActiveSongOrPlaybackSubscriber(): boolean {
		for (const interests of this.visibleInstances.values()) {
			if (interests.has("song") || interests.has("playback")) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Applies an optimistic clamped volume delta (+5 / -5 within 0..100) and sends a single POST.
	 * Falls back to a single GET /api/v1/volume only when volume state is currently unknown.
	 */
	public async adjustVolume(delta: number): Promise<number> {
		let currentVolume = this.state.volume;
		if (currentVolume === null) {
			const fetched = await this.ensureVolumeState();
			if (!fetched || typeof fetched.state !== "number") {
				throw new Error("Unable to determine current volume");
			}
			currentVolume = fetched.state;
		}

		const nextVolume = Math.max(0, Math.min(100, currentVolume + delta));
		const previousVolume = this.state.volume;
		const version = ++this.volumeVersion;

		this.state.volume = nextVolume;
		await this.notify("volume-changed");

		try {
			await this.apiClient.post(Endpoints.Volume, { volume: nextVolume });
			return nextVolume;
		} catch (error) {
			if (this.volumeVersion === version) {
				this.state.volume = previousVolume;
				await this.notify("volume-changed");
			}
			throw error;
		}
	}

	/**
	 * Fetches song state once if not yet populated, deduplicating concurrent callers.
	 */
	public async ensureSongState(): Promise<SongInfo | null> {
		if (this.state.song !== null || this.state.isPlaying !== null) {
			return this.state.song;
		}
		if (!this.inFlightSongFetch) {
			this.inFlightSongFetch = (async () => {
				try {
					const response = await this.apiClient.get(Endpoints.Song);
					if (response && typeof response === "object" && "title" in response) {
						const song = response as SongInfo;
						this.state.song = song;
						this.state.isPlaying = !song.isPaused;
						this.state.position = song.elapsedSeconds ?? this.state.position;
						await this.notify("player-info");
						return song;
					}
					return null;
				} finally {
					this.inFlightSongFetch = null;
				}
			})();
		}
		return this.inFlightSongFetch;
	}

	/**
	 * Fetches volume/mute state once if not yet populated, deduplicating concurrent callers.
	 */
	public async ensureVolumeState(): Promise<VolumeApiResponse | null> {
		if (this.state.volume !== null && this.state.muted !== null) {
			return { state: this.state.volume, isMuted: this.state.muted };
		}
		if (!this.inFlightVolumeFetch) {
			this.inFlightVolumeFetch = (async () => {
				try {
					const response = await this.apiClient.get(Endpoints.Volume);
					if (response && typeof response === "object" && typeof response.state === "number") {
						const volumeResp = response as VolumeApiResponse;
						this.volumeVersion++;
						this.state.volume = volumeResp.state;
						this.state.muted = Boolean(volumeResp.isMuted);
						await this.notify("volume-changed");
						return volumeResp;
					}
					return null;
				} finally {
					this.inFlightVolumeFetch = null;
				}
			})();
		}
		return this.inFlightVolumeFetch;
	}

	/**
	 * Fetches repeat mode once if not yet populated, deduplicating concurrent callers.
	 */
	public async ensureRepeatState(): Promise<RepeatMode | null> {
		if (this.state.repeat !== null) {
			return this.state.repeat;
		}
		if (!this.inFlightRepeatFetch) {
			this.inFlightRepeatFetch = (async () => {
				try {
					const response = await this.apiClient.get(Endpoints.RepeatMode);
					if (response && typeof response === "object" && "mode" in response) {
						const repeatResp = response as RepeatApiResponse;
						this.state.repeat = repeatResp.mode;
						await this.notify("repeat-changed");
						return repeatResp.mode;
					}
					return null;
				} finally {
					this.inFlightRepeatFetch = null;
				}
			})();
		}
		return this.inFlightRepeatFetch;
	}

	/**
	 * Fetches shuffle state once if not yet populated, deduplicating concurrent callers.
	 */
	public async ensureShuffleState(): Promise<boolean | null> {
		if (this.state.shuffle !== null) {
			return this.state.shuffle;
		}
		if (!this.inFlightShuffleFetch) {
			this.inFlightShuffleFetch = (async () => {
				try {
					const response = await this.apiClient.get(Endpoints.Shuffle);
					if (response && typeof response === "object" && "state" in response) {
						const shuffleResp = response as ShuffleApiResponse;
						this.state.shuffle = Boolean(shuffleResp.state);
						await this.notify("shuffle-changed");
						return this.state.shuffle;
					}
					return null;
				} finally {
					this.inFlightShuffleFetch = null;
				}
			})();
		}
		return this.inFlightShuffleFetch;
	}

	public async handleConnectionChange(connected: boolean): Promise<void> {
		if (this.state.connected === connected) return;
		this.state.connected = connected;
		await this.notify("connection");
	}

	public async handlePlayerInfo(data: PlayerInfoData): Promise<void> {
		this.songEventVersion++;
		this.state.connected = true;
		this.state.song = data.song ?? null;
		this.state.isPlaying = data.song ? (data.isPlaying ?? false) : false;
		this.state.position = data.song ? (data.position ?? 0) : 0;

		if (typeof data.volume === "number") {
			this.volumeVersion++;
			this.state.volume = data.volume;
		}
		if (typeof data.muted === "boolean") {
			this.state.muted = data.muted;
		}
		if (data.repeat !== undefined) {
			this.state.repeat = data.repeat;
		}
		if (typeof data.shuffle === "boolean") {
			this.state.shuffle = data.shuffle;
		}

		await this.notify("player-info");
	}

	public async handleVideoChanged(data: VideoChangedData): Promise<void> {
		if (!data.song) return;

		const version = ++this.songEventVersion;
		this.state.song = data.song;
		this.state.position = data.position ?? 0;

		if (data.song.isPaused === false) {
			this.state.isPlaying = true;
			await this.notify("video-changed");
			return;
		}

		if (data.song.isPaused === true) {
			if (!this.hasActiveSongOrPlaybackSubscriber()) {
				this.state.isPlaying = false;
				await this.notify("video-changed");
				return;
			}

			try {
				const fetched = await this.apiClient.get(Endpoints.Song);
				if (this.songEventVersion !== version) {
					return;
				}
				if (fetched && typeof fetched === "object" && "title" in fetched) {
					const reconciled = fetched as SongInfo;
					this.state.song = { ...data.song, ...reconciled };
					this.state.isPlaying = !reconciled.isPaused;
					if (typeof reconciled.elapsedSeconds === "number") {
						this.state.position = reconciled.elapsedSeconds;
					}
				} else {
					this.state.isPlaying = false;
				}
			} catch {
				if (this.songEventVersion !== version) {
					return;
				}
				this.state.isPlaying = true;
			}

			await this.notify("video-changed");
			return;
		}

		this.state.isPlaying = true;
		await this.notify("video-changed");
	}

	public async handlePlayerStateChanged(data: PlayerStateChangedData): Promise<void> {
		this.state.isPlaying = data.isPlaying ?? false;
		if (data.position !== undefined) {
			this.state.position = data.position;
		}
		await this.notify("player-state-changed");
	}

	public async handlePositionChanged(data: PositionChangedData): Promise<void> {
		if (data.position !== undefined) {
			this.state.position = data.position;
			await this.notify("position-changed");
		}
	}

	public async handleVolumeChanged(data: VolumeChangedData): Promise<void> {
		this.volumeVersion++;
		if (typeof data.volume === "number") {
			this.state.volume = data.volume;
		}
		if (typeof data.muted === "boolean") {
			this.state.muted = data.muted;
		}
		await this.notify("volume-changed");
	}

	public async handleRepeatChanged(data: RepeatChangedData): Promise<void> {
		this.state.repeat = data.repeat;
		await this.notify("repeat-changed");
	}

	public async handleShuffleChanged(data: ShuffleChangedData): Promise<void> {
		this.state.shuffle = data.shuffle;
		await this.notify("shuffle-changed");
	}

	private async notify(reason: PlayerStateChangeReason): Promise<void> {
		const event: PlayerStateChangeEvent = {
			reason,
			state: this.getState()
		};
		const tasks: Array<Promise<void>> = [];
		for (const listener of this.listeners) {
			try {
				const result = listener(event);
				if (result && typeof (result as Promise<void>).then === "function") {
					tasks.push(result as Promise<void>);
				}
			} catch {
				// Isolate listener errors so other subscribers still receive updates
			}
		}
		if (tasks.length > 0) {
			await Promise.allSettled(tasks);
		}
	}
}
