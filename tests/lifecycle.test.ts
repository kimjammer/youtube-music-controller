import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import streamDeck from "@elgato/streamdeck";
import { TogglePlay } from "../src/actions/toggle-play";
import { ToggleMute } from "../src/actions/toggle-mute";
import { Repeat } from "../src/actions/repeat";
import { Shuffle } from "../src/actions/shuffle";
import { ApiClient } from "../src/common/api-client";
import { DataTypes } from "../src/common/api-types";
import { Endpoints } from "../src/common/endpoints";
import { PlayerStateStore } from "../src/common/player-state-store";
import { GlobalSettings } from "../src/common/types";
import { findInstance, findInstanceIndex } from "../src/common/utils";
import type { WsClient } from "../src/common/ws-client";

type GlobalSettingsListener = (ev: { settings: GlobalSettings }) => Promise<void> | void;

class MockWsClient {
	private listeners = new Map<DataTypes, Array<(data: any) => Promise<void> | void>>();

	subscribe(dataType: DataTypes, callback: (data: any) => Promise<void> | void): void {
		const list = this.listeners.get(dataType) ?? [];
		list.push(callback);
		this.listeners.set(dataType, list);
	}

	async emit(dataType: DataTypes, data: any): Promise<void> {
		const list = this.listeners.get(dataType) ?? [];
		for (const cb of list) {
			await cb(data);
		}
	}
}

interface MockKeyRecord {
	id: string;
	setTitleCalls: string[];
	setImageCalls: string[];
	ev: any;
}

function createMockEvent(options: {
	id?: string;
	isInMultiAction?: boolean;
	column?: number;
	row?: number;
	isKey?: boolean;
}): MockKeyRecord {
	const setTitleCalls: string[] = [];
	const setImageCalls: string[] = [];
	const isInMultiAction = options.isInMultiAction ?? false;

	const action: any = {
		isKey: () => options.isKey ?? true,
		setTitle: async (title: string) => {
			setTitleCalls.push(title);
		},
		setImage: async (image: string) => {
			setImageCalls.push(image);
		},
		showAlert: async () => {},
	};

	if (options.id !== undefined) {
		action.id = options.id;
	}

	const payload: any = {
		isInMultiAction,
		settings: {},
	};
	if (!isInMultiAction && options.column !== undefined && options.row !== undefined) {
		payload.coordinates = { column: options.column, row: options.row };
	}

	return {
		id: options.id ?? "",
		setTitleCalls,
		setImageCalls,
		ev: { action, payload },
	};
}

describe("utils: findInstance and findInstanceIndex", () => {
	it("matches standard and multi-action keys by action.id", () => {
		const standard = createMockEvent({ id: "std-1", column: 0, row: 0 });
		const multi = createMockEvent({ id: "multi-1", isInMultiAction: true });
		const instances = [{ ev: standard.ev }, { ev: multi.ev }];

		assert.equal(findInstance(instances, standard.ev), instances[0]);
		assert.equal(findInstanceIndex(instances, standard.ev), 0);

		assert.equal(findInstance(instances, multi.ev), instances[1]);
		assert.equal(findInstanceIndex(instances, multi.ev), 1);
	});

	it("distinguishes keys on different devices at identical coordinates via action.id", () => {
		const deviceA = createMockEvent({ id: "device-a-key-0-0", column: 0, row: 0 });
		const deviceB = createMockEvent({ id: "device-b-key-0-0", column: 0, row: 0 });
		const unknownDevice = createMockEvent({ id: "device-c-key-0-0", column: 0, row: 0 });
		const instances = [{ ev: deviceA.ev }, { ev: deviceB.ev }];

		assert.equal(findInstance(instances, deviceB.ev), instances[1]);
		assert.equal(findInstanceIndex(instances, deviceB.ev), 1);

		// Must not fall back to coordinate matching when action.id is present
		assert.equal(findInstance(instances, unknownDevice.ev), undefined);
		assert.equal(findInstanceIndex(instances, unknownDevice.ev), -1);
	});

	it("falls back to coordinate matching only when action.id is absent", () => {
		const mockKey = createMockEvent({ column: 2, row: 1 });
		const mockMulti = createMockEvent({ isInMultiAction: true });
		const instances = [{ ev: mockKey.ev }];

		assert.equal(findInstance(instances, createMockEvent({ column: 2, row: 1 }).ev), instances[0]);
		assert.equal(findInstanceIndex(instances, createMockEvent({ column: 2, row: 1 }).ev), 0);
		assert.equal(findInstance(instances, mockMulti.ev), undefined);
		assert.equal(findInstanceIndex(instances, mockMulti.ev), undefined);
	});
});

describe("action lifecycle leak regressions", () => {
	let globalSettingsListeners: GlobalSettingsListener[];
	let currentGlobalSettings: GlobalSettings;
	let mockWs: MockWsClient;

	beforeEach(() => {
		globalSettingsListeners = [];
		currentGlobalSettings = {
			host: "127.0.0.1",
			port: 26538,
			auth_token: "token",
			auth_ok: true,
			conn_ok: true,
		};
		mockWs = new MockWsClient();

		mock.method(streamDeck.settings, "onDidReceiveGlobalSettings", (listener: GlobalSettingsListener) => {
			globalSettingsListeners.push(listener);
			return {
				dispose: () => {
					const idx = globalSettingsListeners.indexOf(listener);
					if (idx >= 0) globalSettingsListeners.splice(idx, 1);
				},
			};
		});

		mock.method(streamDeck.settings, "getGlobalSettings", async () => ({ ...currentGlobalSettings }));
		mock.method(streamDeck.settings, "setGlobalSettings", async (settings: GlobalSettings) => {
			currentGlobalSettings = { ...settings };
			for (const listener of [...globalSettingsListeners]) {
				await listener({ settings: { ...currentGlobalSettings } });
			}
		});

		mock.method(ApiClient, "get", async (endpoint: string) => {
			switch (endpoint) {
				case Endpoints.Song:
					return { isPaused: false };
				case Endpoints.Volume:
					return { state: 50, isMuted: false };
				case Endpoints.RepeatMode:
					return { mode: "NONE" };
				case Endpoints.Shuffle:
					return { state: false };
				default:
					return {};
			}
		});
	});

	afterEach(() => {
		ApiClient.setSettingsAccessor(null);
		mock.restoreAll();
	});

	it("TogglePlay registers one global settings listener and cleans up standard & multi-action keys over 100 cycles", async () => {
		const store = new PlayerStateStore(mockWs as unknown as WsClient);
		await store.initialize();
		const togglePlay = new TogglePlay(store);
		assert.equal(globalSettingsListeners.length, 1);

		const allHistoricalKeys: MockKeyRecord[] = [];
		for (let i = 0; i < 100; i++) {
			const stdKey = createMockEvent({ id: `tp-std-${i}`, column: 0, row: 0 });
			const multiKey = createMockEvent({ id: `tp-multi-${i}`, isInMultiAction: true });
			allHistoricalKeys.push(stdKey, multiKey);

			await togglePlay.onWillAppear(stdKey.ev);
			await togglePlay.onWillAppear(multiKey.ev);
			assert.equal((togglePlay as any).instances.length, 2);

			togglePlay.onWillDisappear(stdKey.ev);
			togglePlay.onWillDisappear(multiKey.ev);
			assert.equal((togglePlay as any).instances.length, 0);
		}

		assert.equal(globalSettingsListeners.length, 1);

		// Reset call logs on all historical keys and verify no stale IPC calls occur
		for (const key of allHistoricalKeys) {
			key.setTitleCalls.length = 0;
			key.setImageCalls.length = 0;
		}

		await streamDeck.settings.setGlobalSettings({ ...currentGlobalSettings, auth_ok: false });
		await mockWs.emit(DataTypes.PlayerStateChanged, { isPlaying: false });

		const staleTitleCalls = allHistoricalKeys.reduce((sum, k) => sum + k.setTitleCalls.length, 0);
		const staleImageCalls = allHistoricalKeys.reduce((sum, k) => sum + k.setImageCalls.length, 0);
		assert.equal(staleTitleCalls, 0);
		assert.equal(staleImageCalls, 0);

		// Verify active keys still receive updates proportionally to active count (2 active keys)
		const activeA = createMockEvent({ id: "tp-active-a", column: 0, row: 0 });
		const activeB = createMockEvent({ id: "tp-active-b", isInMultiAction: true });
		await togglePlay.onWillAppear(activeA.ev);
		await togglePlay.onWillAppear(activeB.ev);

		activeA.setTitleCalls.length = 0;
		activeB.setTitleCalls.length = 0;
		activeA.setImageCalls.length = 0;
		activeB.setImageCalls.length = 0;

		await streamDeck.settings.setGlobalSettings({ ...currentGlobalSettings, auth_ok: true });
		await mockWs.emit(DataTypes.PlayerStateChanged, { isPlaying: true });

		assert.deepEqual(activeA.setTitleCalls, [""]);
		assert.deepEqual(activeB.setTitleCalls, [""]);
		assert.deepEqual(activeA.setImageCalls, ["imgs/actions/toggle-play/pause"]);
		assert.deepEqual(activeB.setImageCalls, ["imgs/actions/toggle-play/pause"]);
	});

	it("ToggleMute cleans up standard & multi-action keys on disappear over 100 cycles", async () => {
		const store = new PlayerStateStore(mockWs as unknown as WsClient);
		await store.initialize();
		const toggleMute = new ToggleMute(store);
		const allHistoricalKeys: MockKeyRecord[] = [];

		for (let i = 0; i < 100; i++) {
			const stdKey = createMockEvent({ id: `tm-std-${i}`, column: 1, row: 0 });
			const multiKey = createMockEvent({ id: `tm-multi-${i}`, isInMultiAction: true });
			allHistoricalKeys.push(stdKey, multiKey);

			await toggleMute.onWillAppear(stdKey.ev);
			await toggleMute.onWillAppear(multiKey.ev);
			assert.equal((toggleMute as any).instances.length, 2);

			toggleMute.onWillDisappear(stdKey.ev);
			toggleMute.onWillDisappear(multiKey.ev);
			assert.equal((toggleMute as any).instances.length, 0);
		}

		for (const key of allHistoricalKeys) {
			key.setImageCalls.length = 0;
		}

		await mockWs.emit(DataTypes.VolumeChanged, { muted: true });
		await mockWs.emit(DataTypes.PlayerInfo, { muted: false });

		const staleImageCalls = allHistoricalKeys.reduce((sum, k) => sum + k.setImageCalls.length, 0);
		assert.equal(staleImageCalls, 0);

		// Active key receives updates normally
		const activeKey = createMockEvent({ id: "tm-active", column: 1, row: 0 });
		await toggleMute.onWillAppear(activeKey.ev);
		activeKey.setImageCalls.length = 0;

		await mockWs.emit(DataTypes.VolumeChanged, { muted: true });
		assert.deepEqual(activeKey.setImageCalls, ["imgs/actions/volume-mute/volume-mute"]);
	});

	it("Repeat and Shuffle clean up standard & multi-action keys over 100 cycles", async () => {
		const store = new PlayerStateStore(mockWs as unknown as WsClient);
		await store.initialize();
		const repeat = new Repeat(store);
		const shuffle = new Shuffle(store);
		const historicalRepeat: MockKeyRecord[] = [];
		const historicalShuffle: MockKeyRecord[] = [];

		for (let i = 0; i < 100; i++) {
			const rStd = createMockEvent({ id: `rep-std-${i}`, column: 2, row: 0 });
			const rMulti = createMockEvent({ id: `rep-multi-${i}`, isInMultiAction: true });
			const sStd = createMockEvent({ id: `shuf-std-${i}`, column: 3, row: 0 });
			const sMulti = createMockEvent({ id: `shuf-multi-${i}`, isInMultiAction: true });
			historicalRepeat.push(rStd, rMulti);
			historicalShuffle.push(sStd, sMulti);

			await repeat.onWillAppear(rStd.ev);
			await repeat.onWillAppear(rMulti.ev);
			await shuffle.onWillAppear(sStd.ev);
			await shuffle.onWillAppear(sMulti.ev);

			assert.equal((repeat as any).instances.length, 2);
			assert.equal((shuffle as any).instances.length, 2);

			repeat.onWillDisappear(rStd.ev);
			repeat.onWillDisappear(rMulti.ev);
			shuffle.onWillDisappear(sStd.ev);
			shuffle.onWillDisappear(sMulti.ev);

			assert.equal((repeat as any).instances.length, 0);
			assert.equal((shuffle as any).instances.length, 0);
		}

		for (const k of [...historicalRepeat, ...historicalShuffle]) {
			k.setImageCalls.length = 0;
		}

		await mockWs.emit(DataTypes.RepeatChanged, { repeat: "ONE" });
		await mockWs.emit(DataTypes.ShuffleChanged, { shuffle: true });

		assert.equal(historicalRepeat.reduce((sum, k) => sum + k.setImageCalls.length, 0), 0);
		assert.equal(historicalShuffle.reduce((sum, k) => sum + k.setImageCalls.length, 0), 0);
	});

	it("deduplicates repeated onWillAppear calls for the same action.id in TogglePlay and ToggleMute", async () => {
		const store = new PlayerStateStore(mockWs as unknown as WsClient);
		await store.initialize();
		const togglePlay = new TogglePlay(store);
		const toggleMute = new ToggleMute(store);

		const tpKey = createMockEvent({ id: "dup-tp", column: 0, row: 0 });
		const tmKey = createMockEvent({ id: "dup-tm", column: 1, row: 0 });

		await togglePlay.onWillAppear(tpKey.ev);
		await togglePlay.onWillAppear(tpKey.ev);
		assert.equal((togglePlay as any).instances.length, 1);

		await toggleMute.onWillAppear(tmKey.ev);
		await toggleMute.onWillAppear(tmKey.ev);
		assert.equal((toggleMute as any).instances.length, 1);
	});

	it("skips title and image updates if key disappears before async initialization resolves", async () => {
		let resolveSong!: (value: any) => void;
		let resolveVolume!: (value: any) => void;

		mock.method(ApiClient, "get", (endpoint: string) => {
			if (endpoint === Endpoints.Song) {
				return new Promise((r) => {
					resolveSong = r;
				});
			}
			if (endpoint === Endpoints.Volume) {
				return new Promise((r) => {
					resolveVolume = r;
				});
			}
			return Promise.resolve({});
		});

		const store = new PlayerStateStore(mockWs as unknown as WsClient);
		await store.initialize();
		const togglePlay = new TogglePlay(store);
		const toggleMute = new ToggleMute(store);

		const tpKey = createMockEvent({ id: "race-tp", column: 0, row: 0 });
		const tmKey = createMockEvent({ id: "race-tm", column: 1, row: 0 });

		const tpAppear = togglePlay.onWillAppear(tpKey.ev);
		const tmAppear = toggleMute.onWillAppear(tmKey.ev);

		// Allow initial synchronous title sync to yield into ensureSongState/ensureVolumeState
		await Promise.resolve();

		// Disappear before async state fetches resolve
		togglePlay.onWillDisappear(tpKey.ev);
		toggleMute.onWillDisappear(tmKey.ev);
		tpKey.setTitleCalls.length = 0;

		await streamDeck.settings.setGlobalSettings({ ...currentGlobalSettings, auth_ok: false });
		resolveSong({ isPaused: false });
		resolveVolume({ state: 50, isMuted: true });

		await Promise.all([tpAppear, tmAppear]);

		assert.equal((togglePlay as any).instances.length, 0);
		assert.equal((toggleMute as any).instances.length, 0);
		assert.equal(tpKey.setTitleCalls.length, 0);
		assert.equal(tpKey.setImageCalls.length, 0);
		assert.equal(tmKey.setImageCalls.length, 0);
	});

	it("benchmark: 100 page-switch cycles across all four actions keep IPC calls O(active keys)", async () => {
		const store = new PlayerStateStore(mockWs as unknown as WsClient);
		await store.initialize();
		const togglePlay = new TogglePlay(store);
		const toggleMute = new ToggleMute(store);
		const repeat = new Repeat(store);
		const shuffle = new Shuffle(store);

		const cycles = 100;
		const startMs = performance.now();
		let totalTitleCallsDuringEvent = 0;
		let totalImageCallsDuringEvent = 0;

		for (let i = 0; i < cycles; i++) {
			const keys = {
				tpStd: createMockEvent({ id: `bench-tp-std-${i}`, column: 0, row: 0 }),
				tpMulti: createMockEvent({ id: `bench-tp-multi-${i}`, isInMultiAction: true }),
				tmStd: createMockEvent({ id: `bench-tm-std-${i}`, column: 1, row: 0 }),
				tmMulti: createMockEvent({ id: `bench-tm-multi-${i}`, isInMultiAction: true }),
				repStd: createMockEvent({ id: `bench-rep-std-${i}`, column: 2, row: 0 }),
				repMulti: createMockEvent({ id: `bench-rep-multi-${i}`, isInMultiAction: true }),
				shufStd: createMockEvent({ id: `bench-shuf-std-${i}`, column: 3, row: 0 }),
				shufMulti: createMockEvent({ id: `bench-shuf-multi-${i}`, isInMultiAction: true }),
			};

			await Promise.all([
				togglePlay.onWillAppear(keys.tpStd.ev),
				togglePlay.onWillAppear(keys.tpMulti.ev),
				toggleMute.onWillAppear(keys.tmStd.ev),
				toggleMute.onWillAppear(keys.tmMulti.ev),
				repeat.onWillAppear(keys.repStd.ev),
				repeat.onWillAppear(keys.repMulti.ev),
				shuffle.onWillAppear(keys.shufStd.ev),
				shuffle.onWillAppear(keys.shufMulti.ev),
			]);

			// Clear initial appear IPC counts before measuring event fanout
			for (const k of Object.values(keys)) {
				k.setTitleCalls.length = 0;
				k.setImageCalls.length = 0;
			}

			await streamDeck.settings.setGlobalSettings({ ...currentGlobalSettings, auth_ok: i % 2 === 0 });
			await mockWs.emit(DataTypes.PlayerStateChanged, { isPlaying: i % 2 === 0 });
			await mockWs.emit(DataTypes.VolumeChanged, { muted: i % 2 === 0 });
			await mockWs.emit(DataTypes.RepeatChanged, { repeat: i % 2 === 0 ? "ONE" : "NONE" });
			await mockWs.emit(DataTypes.ShuffleChanged, { shuffle: i % 2 === 0 });

			totalTitleCallsDuringEvent += keys.tpStd.setTitleCalls.length + keys.tpMulti.setTitleCalls.length;
			totalImageCallsDuringEvent += Object.values(keys).reduce((sum, k) => sum + k.setImageCalls.length, 0);

			togglePlay.onWillDisappear(keys.tpStd.ev);
			togglePlay.onWillDisappear(keys.tpMulti.ev);
			toggleMute.onWillDisappear(keys.tmStd.ev);
			toggleMute.onWillDisappear(keys.tmMulti.ev);
			repeat.onWillDisappear(keys.repStd.ev);
			repeat.onWillDisappear(keys.repMulti.ev);
			shuffle.onWillDisappear(keys.shufStd.ev);
			shuffle.onWillDisappear(keys.shufMulti.ev);
		}

		const elapsedMs = performance.now() - startMs;

		// Exactly 2 active TogglePlay keys per cycle * 100 cycles = 200 title updates
		assert.equal(totalTitleCallsDuringEvent, cycles * 2);
		// Exactly 8 active keys across 4 actions per cycle * 100 cycles = 800 image updates
		assert.equal(totalImageCallsDuringEvent, cycles * 8);
		assert.equal(globalSettingsListeners.length, 1);
		assert.equal((togglePlay as any).instances.length, 0);
		assert.equal((toggleMute as any).instances.length, 0);
		assert.equal((repeat as any).instances.length, 0);
		assert.equal((shuffle as any).instances.length, 0);

		console.log(
			`[benchmark] ${cycles} page-switch cycles completed in ${elapsedMs.toFixed(1)}ms ` +
			`(globalSettingsListeners=${globalSettingsListeners.length}, ` +
			`titleCalls=${totalTitleCallsDuringEvent}, imageCalls=${totalImageCallsDuringEvent})`
		);
	});
});
