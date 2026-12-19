import {action, KeyDownEvent, SingletonAction, WillAppearEvent, WillDisappearEvent} from "@elgato/streamdeck";
import {ApiClient} from "../common/api-client";
import {Endpoints} from "../common/endpoints";
import {PlayerStateChangeEvent, PlayerStateStore} from "../common/player-state-store";
import {findInstance, findInstanceIndex} from "../common/utils";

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
		//Add current instance to list
		let instance: Instance = {
			ev: ev,
		};
		this.instances.push(instance);
		this.store.registerVisibleInstance(ev.action.id, ["volume"]);

		const state = this.store.getState();
		if (state.muted !== null) {
			await this.updateImage(state.muted);
			return;
		}

		try {
			const volumeStatus = await this.store.ensureVolumeState();
			if (volumeStatus) {
				await this.updateImage(volumeStatus.isMuted);
			}
		} catch {
			// Ignore transient fetch failures on appear
		}
	}

	override onWillDisappear(ev: WillDisappearEvent<ToggleMuteSettings>): void {
		this.store.unregisterVisibleInstance(ev.action.id);

		let instance = findInstance(this.instances, ev) as Instance;
		let instanceIndex = findInstanceIndex(this.instances, ev);

		if (instance && instanceIndex != null && instanceIndex >= 0) {
			this.instances.splice(instanceIndex, 1);
			return;
		}

		this.instances = this.instances.filter((item) => item.ev.action.id !== ev.action.id);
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
		for (let instance of this.instances) {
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