import assert from "node:assert/strict";
import { ApiClient } from "../src/common/api-client";
import { Endpoints } from "../src/common/endpoints";
import { PlayerStateStore } from "../src/common/player-state-store";
import { VolumeUp } from "../src/actions/volume-up";
import { TogglePlay } from "../src/actions/toggle-play";
import { NeoSongInfo } from "../src/actions/neo-song-info";
import { NeoSongTime } from "../src/actions/neo-song-time";
import {
	createMockKeyEvent,
	createMockNeoEvent,
	FakeSettingsClient,
	FakeWsClient,
	makeSong
} from "../tests/helpers";

interface HopCounters {
	ipcGetSettings: number;
	httpGet: number;
	httpPost: number;
}

function totalHops(c: HopCounters): number {
	return c.ipcGetSettings + c.httpGet + c.httpPost;
}

/**
 * Simulates the pre-refactor ("before") I/O waterfall:
 * - ApiClient.get / ApiClient.post each await getGlobalSettings() before fetch()
 * - VolumeUp awaits GET /volume then POST /volume (4 sequential hops)
 * - TogglePlay, NeoSongInfo, and NeoSongTime each independently call ApiClient.get(Endpoints.Song)
 *   on paused VIDEO_CHANGED regardless of visibility (3 IPC + 3 HTTP GET = 6 hops)
 */
async function measureBefore(): Promise<{
	volumeKeypress: HopCounters;
	pausedTrackWith3Active: HopCounters;
	pausedTrackWith0Active: HopCounters;
}> {
	const makeLegacyCall = async (counters: HopCounters, method: "GET" | "POST") => {
		// 1. Legacy ApiClient always awaits getGlobalSettings()
		counters.ipcGetSettings++;
		await Promise.resolve();
		// 2. Legacy ApiClient performs HTTP fetch
		if (method === "GET") counters.httpGet++;
		else counters.httpPost++;
		await Promise.resolve();
	};

	// Scenario 1: Volume keypress
	const volumeKeypress: HopCounters = { ipcGetSettings: 0, httpGet: 0, httpPost: 0 };
	await makeLegacyCall(volumeKeypress, "GET");
	await makeLegacyCall(volumeKeypress, "POST");

	// Scenario 2: Paused VIDEO_CHANGED with 3 active actions (TogglePlay, NeoSongInfo, NeoSongTime)
	const pausedTrackWith3Active: HopCounters = { ipcGetSettings: 0, httpGet: 0, httpPost: 0 };
	await Promise.all([
		makeLegacyCall(pausedTrackWith3Active, "GET"), // TogglePlay.onVideoChanged
		makeLegacyCall(pausedTrackWith3Active, "GET"), // NeoSongInfo.onVideoChanged
		makeLegacyCall(pausedTrackWith3Active, "GET")  // NeoSongTime.onVideoChanged
	]);

	// Scenario 3: Paused VIDEO_CHANGED with 0 active actions (legacy ignored visibility)
	const pausedTrackWith0Active: HopCounters = { ipcGetSettings: 0, httpGet: 0, httpPost: 0 };
	await Promise.all([
		makeLegacyCall(pausedTrackWith0Active, "GET"),
		makeLegacyCall(pausedTrackWith0Active, "GET"),
		makeLegacyCall(pausedTrackWith0Active, "GET")
	]);

	return { volumeKeypress, pausedTrackWith3Active, pausedTrackWith0Active };
}

/**
 * Measures the actual post-refactor ("after") implementation using real ApiClient,
 * PlayerStateStore, VolumeUp, TogglePlay, NeoSongInfo, and NeoSongTime.
 */
async function measureAfter(): Promise<{
	volumeKeypress: HopCounters;
	pausedTrackWith3Active: HopCounters;
	pausedTrackWith0Active: HopCounters;
}> {
	const originalFetch = globalThis.fetch;
	const ws = new FakeWsClient();
	const settingsClient = new FakeSettingsClient();

	let activeCounters: HopCounters = { ipcGetSettings: 0, httpGet: 0, httpPost: 0 };

	globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
		const method = init?.method ?? "GET";
		if (method === "POST") {
			activeCounters.httpPost++;
			return new Response(null, { status: 204 });
		}
		activeCounters.httpGet++;
		return new Response(JSON.stringify(makeSong({ title: "Reconciled Track", isPaused: false })), {
			status: 200,
			headers: { "Content-Type": "application/json" }
		});
	}) as typeof fetch;

	try {
		const store = new PlayerStateStore(ws, { settingsClient });
		await store.initialize();

		// Populate live WebSocket state
		await store.handlePlayerInfo({
			song: makeSong({ title: "Live Track", isPaused: false }),
			isPlaying: true,
			muted: false,
			position: 15,
			volume: 50,
			repeat: "NONE",
			shuffle: false
		});

		const volumeUp = new VolumeUp(store);
		const togglePlay = new TogglePlay(store);
		const neoSongInfo = new NeoSongInfo(store);
		const neoSongTime = new NeoSongTime(store);

		// Scenario 1: Volume keypress
		const beforeVolIpc = settingsClient.getCalls;
		activeCounters = { ipcGetSettings: 0, httpGet: 0, httpPost: 0 };
		const volEv = createMockKeyEvent("bench-vol");
		await volumeUp.onKeyDown(volEv.ev);
		activeCounters.ipcGetSettings = settingsClient.getCalls - beforeVolIpc;
		const volumeKeypress = { ...activeCounters };

		// Scenario 2: Paused VIDEO_CHANGED with TogglePlay, NeoSongInfo, NeoSongTime active
		const toggleEv = createMockKeyEvent("bench-toggle", 0, 0);
		const neoInfoEv = createMockNeoEvent("bench-neo-info", { scrollerType: "marquee", scrollSpeed: 5 });
		const neoTimeEv = createMockNeoEvent("bench-neo-time", { scrollerType: "marquee", scrollSpeed: 5 });
		await togglePlay.onWillAppear(toggleEv.ev);
		await neoSongInfo.onWillAppear(neoInfoEv.ev);
		await neoSongTime.onWillAppear(neoTimeEv.ev);

		const beforePaused3Ipc = settingsClient.getCalls;
		activeCounters = { ipcGetSettings: 0, httpGet: 0, httpPost: 0 };
		await store.handleVideoChanged({
			song: makeSong({ title: "Paused Track 1", videoId: "p1", isPaused: true }),
			position: 0
		});
		activeCounters.ipcGetSettings = settingsClient.getCalls - beforePaused3Ipc;
		const pausedTrackWith3Active = { ...activeCounters };

		// Scenario 3: Paused VIDEO_CHANGED with 0 active actions
		togglePlay.onWillDisappear(toggleEv.ev);
		neoSongInfo.onWillDisappear(neoInfoEv.ev);
		neoSongTime.onWillDisappear(neoTimeEv.ev);

		const beforePaused0Ipc = settingsClient.getCalls;
		activeCounters = { ipcGetSettings: 0, httpGet: 0, httpPost: 0 };
		await store.handleVideoChanged({
			song: makeSong({ title: "Paused Track 2", videoId: "p2", isPaused: true }),
			position: 0
		});
		activeCounters.ipcGetSettings = settingsClient.getCalls - beforePaused0Ipc;
		const pausedTrackWith0Active = { ...activeCounters };

		store.dispose();
		return { volumeKeypress, pausedTrackWith3Active, pausedTrackWith0Active };
	} finally {
		globalThis.fetch = originalFetch;
		ApiClient.setSettingsAccessor(null);
	}
}

async function main() {
	const before = await measureBefore();
	const after = await measureAfter();

	const rows = [
		{
			scenario: "Volume keypress (live WS)",
			before: before.volumeKeypress,
			after: after.volumeKeypress
		},
		{
			scenario: "Paused VIDEO_CHANGED (3 active actions)",
			before: before.pausedTrackWith3Active,
			after: after.pausedTrackWith3Active
		},
		{
			scenario: "Paused VIDEO_CHANGED (0 active actions)",
			before: before.pausedTrackWith0Active,
			after: after.pausedTrackWith0Active
		}
	];

	console.log("=== I/O Hop Benchmark: Before vs After PlayerStateStore ===");
	for (const row of rows) {
		console.log(
			`${row.scenario}:\n` +
				`  Before: ${totalHops(row.before)} hops (IPC=${row.before.ipcGetSettings}, GET=${row.before.httpGet}, POST=${row.before.httpPost})\n` +
				`  After:  ${totalHops(row.after)} hops (IPC=${row.after.ipcGetSettings}, GET=${row.after.httpGet}, POST=${row.after.httpPost})`
		);
	}

	assert.equal(totalHops(before.volumeKeypress), 4);
	assert.equal(totalHops(after.volumeKeypress), 1);

	assert.equal(totalHops(before.pausedTrackWith3Active), 6);
	assert.equal(totalHops(after.pausedTrackWith3Active), 1);

	assert.equal(totalHops(before.pausedTrackWith0Active), 6);
	assert.equal(totalHops(after.pausedTrackWith0Active), 0);

	console.log("All benchmark hop-reduction assertions passed.");
}

await main();
