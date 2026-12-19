import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Endpoints } from "../src/common/endpoints";
import { ApiClientLike, PlayerStateStore } from "../src/common/player-state-store";
import { VolumeUp } from "../src/actions/volume-up";
import { VolumeDown } from "../src/actions/volume-down";
import { createMockKeyEvent, FakeSettingsClient, FakeWsClient } from "./helpers";

describe("VolumeUp and VolumeDown with PlayerStateStore", () => {
	it("issues exactly one HTTP POST per keypress when volume state is populated, with clamping and optimistic updates", async () => {
		const ws = new FakeWsClient();
		const settingsClient = new FakeSettingsClient();
		const getCalls: string[] = [];
		const postCalls: Array<{ endpoint: string; body: any }> = [];

		const apiClient: ApiClientLike = {
			get: async (endpoint) => {
				getCalls.push(endpoint);
				return { state: 50, isMuted: false };
			},
			post: async (endpoint, body) => {
				postCalls.push({ endpoint, body });
			}
		};

		const store = new PlayerStateStore(ws, { settingsClient, apiClient });
		await store.initialize();
		await store.handleVolumeChanged({ volume: 96, muted: false });

		const volumeUp = new VolumeUp(store);
		const volumeDown = new VolumeDown(store);
		const keyEv = createMockKeyEvent("vol-key-1");

		// 96 + 5 -> clamped to 100
		await volumeUp.onKeyDown(keyEv.ev);
		assert.equal(getCalls.length, 0);
		assert.equal(postCalls.length, 1);
		assert.deepEqual(postCalls[0], { endpoint: Endpoints.Volume, body: { volume: 100 } });
		assert.equal(store.getState().volume, 100);

		// Optimistic step down: 100 - 5 -> 95
		await volumeDown.onKeyDown(keyEv.ev);
		assert.equal(getCalls.length, 0);
		assert.equal(postCalls.length, 2);
		assert.deepEqual(postCalls[1], { endpoint: Endpoints.Volume, body: { volume: 95 } });

		// Clamp at lower bound: 3 - 5 -> 0
		await store.handleVolumeChanged({ volume: 3, muted: false });
		await volumeDown.onKeyDown(keyEv.ev);
		assert.equal(getCalls.length, 0);
		assert.equal(postCalls.length, 3);
		assert.deepEqual(postCalls[2], { endpoint: Endpoints.Volume, body: { volume: 0 } });
		assert.equal(store.getState().volume, 0);

		assert.equal(settingsClient.getCalls, 1);
		store.dispose();
	});

	it("falls back to one GET when volume is unknown, then uses cached volume for subsequent keypresses", async () => {
		const ws = new FakeWsClient();
		const settingsClient = new FakeSettingsClient();
		const getCalls: string[] = [];
		const postCalls: Array<{ endpoint: string; body: any }> = [];

		const apiClient: ApiClientLike = {
			get: async (endpoint) => {
				getCalls.push(endpoint);
				return { state: 40, isMuted: false };
			},
			post: async (endpoint, body) => {
				postCalls.push({ endpoint, body });
			}
		};

		const store = new PlayerStateStore(ws, { settingsClient, apiClient });
		await store.initialize();
		assert.equal(store.getState().volume, null);

		const volumeUp = new VolumeUp(store);
		const keyEv = createMockKeyEvent("vol-key-2");

		// First press: 1 GET fallback + 1 POST
		await volumeUp.onKeyDown(keyEv.ev);
		assert.equal(getCalls.length, 1);
		assert.equal(getCalls[0], Endpoints.Volume);
		assert.equal(postCalls.length, 1);
		assert.deepEqual(postCalls[0], { endpoint: Endpoints.Volume, body: { volume: 45 } });

		// Second press: 0 GETs + 1 POST (45 -> 50)
		await volumeUp.onKeyDown(keyEv.ev);
		assert.equal(getCalls.length, 1);
		assert.equal(postCalls.length, 2);
		assert.deepEqual(postCalls[1], { endpoint: Endpoints.Volume, body: { volume: 50 } });

		store.dispose();
	});

	it("reverts optimistic volume and calls showAlert when POST fails", async () => {
		const ws = new FakeWsClient();
		const settingsClient = new FakeSettingsClient();

		const apiClient: ApiClientLike = {
			get: async () => ({ state: 50, isMuted: false }),
			post: async () => {
				throw new Error("Server unreachable");
			}
		};

		const store = new PlayerStateStore(ws, { settingsClient, apiClient });
		await store.initialize();
		await store.handleVolumeChanged({ volume: 50, muted: false });

		const volumeUp = new VolumeUp(store);
		const keyEv = createMockKeyEvent("vol-key-3");

		await volumeUp.onKeyDown(keyEv.ev);

		assert.equal(store.getState().volume, 50);
		assert.equal(keyEv.getAlertCount(), 1);

		store.dispose();
	});
});
