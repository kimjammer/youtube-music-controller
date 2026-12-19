import {action, KeyDownEvent, SingletonAction, WillAppearEvent, WillDisappearEvent} from "@elgato/streamdeck";
import {ApiClient} from "../common/api-client";
import {Endpoints} from "../common/endpoints";
import {PlayerStateChangeEvent, PlayerStateStore} from "../common/player-state-store";
import {findInstanceIndex} from "../common/utils";

/**
 * Toggles mute
 */
@action({ UUID: "com.kimjammer.youtube-music-controller.toggle-mute" })
export class ToggleMute extends SingletonAction<ToggleMuteSettings> {
	private instances: Instance[] = [];

	constructor(private readonly store: PlayerStateStore) {
		super();
		this.store.subscribe(this.onStateChange.bind(this));
	}

	override async onWillAppear(ev: WillAppearEvent<ToggleMuteSettings>): Promise<void> {
		// Add or replace current instance in list (deduplicated by action ID)
		let instance: Instance = {
			ev: ev,
		};
		const existingIndex = findInstanceIndex(this.instances, ev);
		if (existingIndex != null && existingIndex >= 0) {
			this.instances[existingIndex] = instance;
		} else {
			this.instances.push(instance);
		}
		this.store.registerVisibleInstance(ev.action.id, ["volume"]);

		const state = this.store.getState();
		if (state.muted !== null) {
			await this.updateImage(state.muted);
			return;
		}

		try {
			const volumeStatus = await this.store.ensureVolumeState();
			if (!this.instances.includes(instance)) return;
			if (volumeStatus) {
				await this.updateImage(volumeStatus.isMuted);
			}
		} catch {
			// Ignore transient fetch failures on appear
		}
	}

	override onWillDisappear(ev: WillDisappearEvent<ToggleMuteSettings>): void {
		this.store.unregisterVisibleInstance(ev.action.id);
		const instanceIndex = findInstanceIndex(this.instances, ev);
		if (instanceIndex == null || instanceIndex < 0) return;

		// Remove instance from list
		this.instances.splice(instanceIndex, 1);
	}

	override async onKeyDown(ev: KeyDownEvent<ToggleMuteSettings>): Promise<void> {
		try {
			await ApiClient.post(Endpoints.ToggleMute);
		} catch (error) {
			await ev.action.showAlert();
		}
	}

	private async onStateChange(event: PlayerStateChangeEvent): Promise<void> {
		if (event.reason === "player-info" || event.reason === "volume-changed") {
			if (event.state.muted !== null) {
				await this.updateImage(event.state.muted);
			}
		}
	}

	private async updateImage(state: boolean) {
		for (let instance of [...this.instances]) {
			if (!this.instances.includes(instance)) continue;
			if (!instance.ev.action.isKey()) continue;
			if (state) {
				await instance.ev.action.setImage("imgs/actions/volume-mute/volume-mute");
			} else {
				await instance.ev.action.setImage("imgs/actions/volume-unmute/volume-unmute");
			}
		}
	}
}

/**
 * Settings for {@link ToggleMute}.
 */
type ToggleMuteSettings = {
};

type Instance = {
	ev: WillAppearEvent<ToggleMuteSettings>;
}