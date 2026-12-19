import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DataTypes } from "../src/common/api-types";
import { Endpoints } from "../src/common/endpoints";
import { ApiClientLike, PlayerStateChangeEvent, PlayerStateStore } from "../src/common/player-state-store";
import { TogglePlay } from "../src/actions/toggle-play";
import { NeoSongInfo } from "../src/actions/neo-song-info";
import { NeoSongTime } from "../src/actions/neo-song-time";
import {
	createMockKeyEvent,
	createMockNeoEvent,
	FakeSettingsClient,
	FakeWsClient,
	flushMicrotasks,
	makeSong
} from "./helpers";

describe("PlayerStateStore", () => {
	it("loads GlobalSettings once on initialize and reacts to onDidReceiveGlobalSettings", async () => {
		const ws = new FakeWsClient();
		const settingsClient = new FakeSettingsClient({
			host: "127.0.0.1",
			port: 26538,
			auth_token: "initial-token",
			auth_ok: true,
			conn_ok: true
		});
		const apiClient: ApiClientLike = {
			get: async () => ({}),
			post: async () => {}
		};

		const store = new PlayerStateStore(ws, { settingsClient, apiClient });
		const events: PlayerStateChangeEvent[] = [];
		store.subscribe((ev) => {
			events.push(ev);
		});

		await store.initialize();
		await store.initialize(); // Idempotent

		assert.equal(settingsClient.getCalls, 1);
		assert.equal(store.getSettings().auth_token, "initial-token");

		settingsClient.pushSettingsUpdate({ auth_token: "updated-token", auth_ok: false });
		await flushMicrotasks();

		assert.equal(settingsClient.getCalls, 1);
		assert.equal(store.getSettings().auth_token, "updated-token");
		assert.equal(store.getSettings().auth_ok, false);
		assert.equal(events[events.length - 1]?.reason, "settings");
		store.dispose();
	});

	it("handles PLAYER_INFO, VOLUME_CHANGED, PLAYER_STATE_CHANGED, VIDEO_CHANGED, POSITION_CHANGED, REPEAT_CHANGED, and SHUFFLE_CHANGED consistently across listeners", async () => {
		const ws = new FakeWsClient();
		const settingsClient = new FakeSettingsClient();
		const apiClient: ApiClientLike = {
			get: async () => makeSong({ isPaused: false }),
			post: async () => {}
		};

		const store = new PlayerStateStore(ws, { settingsClient, apiClient });
		await store.initialize();

		const listenerA: PlayerStateChangeEvent[] = [];
		const listenerB: PlayerStateChangeEvent[] = [];
		store.subscribe((ev) => {
			listenerA.push(ev);
		});
		store.subscribe((ev) => {
			listenerB.push(ev);
		});

		const song1 = makeSong({ title: "Song One", artist: "Artist A", videoId: "v1" });
		ws.emit(DataTypes.PlayerInfo, {
			song: song1,
			isPlaying: true,
			muted: false,
			position: 42,
			volume: 65,
			repeat: "ALL",
			shuffle: true
		});
		await flushMicrotasks();

		let snapshot = store.getState();
		assert.equal(snapshot.connected, true);
		assert.equal(snapshot.song?.title, "Song One");
		assert.equal(snapshot.isPlaying, true);
		assert.equal(snapshot.position, 42);
		assert.equal(snapshot.volume, 65);
		assert.equal(snapshot.muted, false);
		assert.equal(snapshot.repeat, "ALL");
		assert.equal(snapshot.shuffle, true);

		ws.emit(DataTypes.VolumeChanged, { volume: 80, muted: true });
		await flushMicrotasks();
		assert.equal(store.getState().volume, 80);
		assert.equal(store.getState().muted, true);

		ws.emit(DataTypes.PlayerStateChanged, { isPlaying: false, position: 50 });
		await flushMicrotasks();
		assert.equal(store.getState().isPlaying, false);
		assert.equal(store.getState().position, 50);

		ws.emit(DataTypes.PositionChanged, { position: 75 });
		await flushMicrotasks();
		assert.equal(store.getState().position, 75);

		ws.emit(DataTypes.RepeatChanged, { repeat: "ONE" });
		await flushMicrotasks();
		assert.equal(store.getState().repeat, "ONE");

		ws.emit(DataTypes.ShuffleChanged, { shuffle: false });
		await flushMicrotasks();
		assert.equal(store.getState().shuffle, false);

		const song2 = makeSong({ title: "Song Two", artist: "Artist B", videoId: "v2", isPaused: false });
		ws.emit(DataTypes.VideoChanged, { song: song2, position: 0 });
		await flushMicrotasks();
		snapshot = store.getState();
		assert.equal(snapshot.song?.title, "Song Two");
		assert.equal(snapshot.isPlaying, true);
		assert.equal(snapshot.position, 0);

		// Both listeners received the exact same sequence of reasons and snapshots
		assert.equal(listenerA.length, listenerB.length);
		assert.deepEqual(
			listenerA.map((e) => e.reason),
			listenerB.map((e) => e.reason)
		);
		assert.deepEqual(listenerA[listenerA.length - 1]?.state, listenerB[listenerB.length - 1]?.state);

		store.dispose();
	});

	it("issues zero Endpoints.Song HTTP calls on paused VIDEO_CHANGED when zero song/playback subscribers are active", async () => {
		const ws = new FakeWsClient();
		const settingsClient = new FakeSettingsClient();
		let songGetCalls = 0;
		const apiClient: ApiClientLike = {
			get: async (endpoint: string) => {
				if (endpoint === Endpoints.Song) songGetCalls++;
				return makeSong({ isPaused: true });
			},
			post: async () => {}
		};

		const store = new PlayerStateStore(ws, { settingsClient, apiClient });
		await store.initialize();

		// Even if a volume-only subscriber is visible, no song/playback subscriber is active
		store.registerVisibleInstance("vol-1", ["volume"]);

		await store.handleVideoChanged({
			song: makeSong({ title: "Paused Track", videoId: "paused-1", isPaused: true }),
			position: 0
		});

		assert.equal(songGetCalls, 0);
		assert.equal(store.getState().song?.title, "Paused Track");
		assert.equal(store.getState().isPlaying, false);

		store.dispose();
	});

	it("issues exactly one Endpoints.Song HTTP call on paused VIDEO_CHANGED when TogglePlay, NeoSongInfo, and NeoSongTime are all active", async () => {
		const ws = new FakeWsClient();
		const settingsClient = new FakeSettingsClient();
		let songGetCalls = 0;

		const initialSong = makeSong({ title: "Initial Track", videoId: "init-1", isPaused: false, elapsedSeconds: 12 });
		const reconciledSong = makeSong({
			title: "New Track",
			artist: "New Artist",
			videoId: "new-2",
			isPaused: false, // Server reports actually playing despite stale WS flag
			elapsedSeconds: 3
		});

		const apiClient: ApiClientLike = {
			get: async (endpoint: string) => {
				if (endpoint === Endpoints.Song) {
					songGetCalls++;
					return reconciledSong;
				}
				return {};
			},
			post: async () => {}
		};

		const store = new PlayerStateStore(ws, { settingsClient, apiClient });
		await store.initialize();

		// Pre-populate store via PLAYER_INFO so onWillAppear renders cached state with zero GETs
		await store.handlePlayerInfo({
			song: initialSong,
			isPlaying: true,
			muted: false,
			position: 12,
			volume: 50,
			repeat: "NONE",
			shuffle: false
		});

		const togglePlay = new TogglePlay(store);
		const neoSongInfo = new NeoSongInfo(store);
		const neoSongTime = new NeoSongTime(store);

		const toggleEv = createMockKeyEvent("toggle-1", 0, 0);
		const neoInfoEv = createMockNeoEvent("neo-info-1", { scrollerType: "marquee", scrollSpeed: 5 });
		const neoTimeEv = createMockNeoEvent("neo-time-1", { scrollerType: "marquee", scrollSpeed: 5 });

		await togglePlay.onWillAppear(toggleEv.ev);
		await neoSongInfo.onWillAppear(neoInfoEv.ev);
		await neoSongTime.onWillAppear(neoTimeEv.ev);

		// Appearing with cached state required zero HTTP GETs
		assert.equal(songGetCalls, 0);

		// Trigger paused VIDEO_CHANGED
		await store.handleVideoChanged({
			song: makeSong({ title: "New Track", artist: "New Artist", videoId: "new-2", isPaused: true }),
			position: 0
		});

		assert.equal(songGetCalls, 1);
		assert.equal(store.getState().isPlaying, true);
		assert.equal(store.getState().position, 3);

		// All three actions received the reconciled update
		assert.equal(toggleEv.images[toggleEv.images.length - 1], "imgs/actions/toggle-play/pause");
		const lastNeoInfoFeedback = neoInfoEv.feedbacks[neoInfoEv.feedbacks.length - 1];
		assert.equal(lastNeoInfoFeedback?.title, "New Track");
		const lastNeoTimeFeedback = neoTimeEv.feedbacks[neoTimeEv.feedbacks.length - 1];
		assert.equal(lastNeoTimeFeedback?.state?.value, "PLAYING");

		// Unregister all three actions and confirm paused VIDEO_CHANGED now makes 0 calls
		togglePlay.onWillDisappear(toggleEv.ev);
		neoSongInfo.onWillDisappear(neoInfoEv.ev);
		neoSongTime.onWillDisappear(neoTimeEv.ev);

		await store.handleVideoChanged({
			song: makeSong({ title: "Hidden Track", videoId: "hidden-3", isPaused: true }),
			position: 0
		});

		assert.equal(songGetCalls, 1);

		store.dispose();
	});
});
