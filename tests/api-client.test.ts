import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { ApiClient } from "../src/common/api-client";
import { Endpoints } from "../src/common/endpoints";
import { PlayerStateStore } from "../src/common/player-state-store";
import { FakeSettingsClient, FakeWsClient } from "./helpers";

const originalFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = originalFetch;
	ApiClient.setSettingsAccessor(null);
});

describe("ApiClient with PlayerStateStore settings caching", () => {
	it("issues zero getGlobalSettings IPC calls during steady-state GET and POST requests", async () => {
		const ws = new FakeWsClient();
		const settingsClient = new FakeSettingsClient({
			host: "127.0.0.1",
			port: 26538,
			auth_token: "abc",
			auth_ok: true,
			conn_ok: true
		});

		const store = new PlayerStateStore(ws, { settingsClient });
		await store.initialize();
		assert.equal(settingsClient.getCalls, 1);

		const requests: Array<{ url: string; method: string; auth: string | null }> = [];
		globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
			requests.push({
				url: String(input),
				method: init?.method ?? "GET",
				auth: (init?.headers as Record<string, string>)?.Authorization ?? null
			});
			return new Response(JSON.stringify({ state: 50, isMuted: false }), {
				status: 200,
				headers: { "Content-Type": "application/json" }
			});
		}) as typeof fetch;

		const vol = await ApiClient.get(Endpoints.Volume);
		assert.deepEqual(vol, { state: 50, isMuted: false });

		await ApiClient.post(Endpoints.Volume, { volume: 55 });
		await ApiClient.post(Endpoints.TogglePlay);

		// Still only the single initial getGlobalSettings call
		assert.equal(settingsClient.getCalls, 1);
		assert.equal(requests.length, 3);
		assert.equal(requests[0]?.auth, "Bearer abc");
		store.dispose();
	});

	it("preserves HTTP 401 auth_ok=false updates with zero extra getGlobalSettings IPC calls", async () => {
		const ws = new FakeWsClient();
		const settingsClient = new FakeSettingsClient({ auth_ok: true, conn_ok: true });

		const store = new PlayerStateStore(ws, { settingsClient });
		await store.initialize();
		assert.equal(settingsClient.getCalls, 1);

		globalThis.fetch = (async () => {
			return new Response("Unauthorized", { status: 401, statusText: "Unauthorized" });
		}) as typeof fetch;

		await assert.rejects(() => ApiClient.get(Endpoints.Song), /Failed to get/);
		assert.equal(store.getSettings().auth_ok, false);
		assert.equal(settingsClient.current.auth_ok, false);
		assert.equal(settingsClient.getCalls, 1);

		// Reset auth_ok and test POST 401 as well
		settingsClient.pushSettingsUpdate({ auth_ok: true });
		await assert.rejects(() => ApiClient.post(Endpoints.TogglePlay), /Failed to post/);
		assert.equal(store.getSettings().auth_ok, false);
		assert.equal(settingsClient.getCalls, 1);

		store.dispose();
	});

	it("preserves conn_ok false on network error and recovers conn_ok true on success with zero extra getGlobalSettings IPC calls", async () => {
		const ws = new FakeWsClient();
		const settingsClient = new FakeSettingsClient({ auth_ok: true, conn_ok: true });

		const store = new PlayerStateStore(ws, { settingsClient });
		await store.initialize();
		assert.equal(settingsClient.getCalls, 1);

		// Simulate network failure
		globalThis.fetch = (async () => {
			throw new Error("ECONNREFUSED");
		}) as typeof fetch;

		await assert.rejects(() => ApiClient.post(Endpoints.Next), /Failed to fetch/);
		assert.equal(store.getSettings().conn_ok, false);
		assert.equal(settingsClient.current.conn_ok, false);
		assert.equal(settingsClient.getCalls, 1);

		// Simulate recovery
		globalThis.fetch = (async () => {
			return new Response(null, { status: 204 });
		}) as typeof fetch;

		const res = await ApiClient.get(Endpoints.Song);
		assert.equal(res, 204);
		assert.equal(store.getSettings().conn_ok, true);
		assert.equal(settingsClient.current.conn_ok, true);
		assert.equal(settingsClient.getCalls, 1);

		store.dispose();
	});
});
