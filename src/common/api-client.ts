import streamDeck from "@elgato/streamdeck";
import {GlobalSettings} from "./types";

export interface SettingsAccessor {
	getSettings(): GlobalSettings;
	updateSettings(patch: Partial<GlobalSettings>): Promise<void>;
}

export class ApiClient {
	private static settingsAccessor: SettingsAccessor | null = null;

	public static setSettingsAccessor(accessor: SettingsAccessor | null): void {
		ApiClient.settingsAccessor = accessor;
	}

	private static async readSettings(): Promise<GlobalSettings> {
		if (ApiClient.settingsAccessor) {
			return ApiClient.settingsAccessor.getSettings();
		}
		return await streamDeck.settings.getGlobalSettings<GlobalSettings>();
	}

	private static async persistSettingsPatch(currentSettings: GlobalSettings, patch: Partial<GlobalSettings>): Promise<void> {
		if (ApiClient.settingsAccessor) {
			await ApiClient.settingsAccessor.updateSettings(patch);
			return;
		}
		const updated: GlobalSettings = { ...currentSettings, ...patch };
		await streamDeck.settings.setGlobalSettings(updated);
	}

	public static async post(endpoint: string, body: any = {}): Promise<void> {
		const settings = await ApiClient.readSettings();
		let response: Response;

		try {
			response = await fetch("http://" + settings.host + ":" + settings.port + endpoint, {
				method: "POST",
				headers: {
					"Authorization": "Bearer " + settings.auth_token as string,
					"Content-Type": "application/json"
				},
				body: JSON.stringify(body)
			});
		} catch (error) {
			await ApiClient.persistSettingsPatch(settings, { conn_ok: false });
			streamDeck.logger.error("Failed to fetch ", error);
			throw new Error("Failed to fetch" + error);
		}

		// If connection was previously bad, it is now good
		if (settings.conn_ok === false) {
			await ApiClient.persistSettingsPatch(settings, { conn_ok: true });
		}

		if (response.status === 401) {
			await ApiClient.persistSettingsPatch(settings, { auth_ok: false });
		}

		if (!response.ok) {
			streamDeck.logger.error("Failed to post to " + endpoint + ": " + response.statusText);
			throw new Error("Failed to post to " + endpoint + ": " + response.statusText);
		}
	}

	public static async get(endpoint: string): Promise<any> {
		const settings = await ApiClient.readSettings();

		let response: Response;
		try {
			response = await fetch("http://" + settings.host + ":" + settings.port + endpoint, {
				method: "GET",
				headers: {
					"Authorization": "Bearer " + settings.auth_token as string,
				}
			});
		} catch (error) {
			await ApiClient.persistSettingsPatch(settings, { conn_ok: false });
			streamDeck.logger.error("Failed to fetch ", error);
			throw new Error("Failed to fetch" + error);
		}

		// If connection was previously bad, it is now good
		if (settings.conn_ok === false) {
			await ApiClient.persistSettingsPatch(settings, { conn_ok: true });
		}

		if (response.status === 401) {
			await ApiClient.persistSettingsPatch(settings, { auth_ok: false });
		}

		if (!response.ok) {
			streamDeck.logger.error("Failed to get from " + endpoint + ": " + response.statusText);
			throw new Error("Failed to get from " + endpoint + ": " + response.statusText);
		}

		if (response.status === 204) {
			return 204;
		}

		try {
			return response.json();
		} catch (error) {
			streamDeck.logger.error(error);
			throw new Error("Failed to parse response: " + error);
		}
	}
}