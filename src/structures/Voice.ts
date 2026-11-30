import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import type { SdkVoiceAudioFormat, SdkVoiceListenFormat, SdkVoicePlayResult, SdkVoiceStatus } from '../ipc/protocol';
import type { Bot } from './Bot';
import { fortniteAction } from './fortniteAction';

/** Joining runs several Epic calls plus the voice server handshake. */
const JOIN_TIMEOUT_MS = 60_000;
/** Extra time on top of the audio length for joining, encoding, and the reply. */
const PLAY_OVERHEAD_MS = 60_000;

/** Options for {@link Voice.play}. */
export interface VoicePlayOptions {
	/** `wav` (default for `.wav` files and bytes) or `pcm` for raw s16le 48kHz stereo. Paths ending in `.pcm` or `.raw` default to `pcm`. */
	format?: SdkVoiceAudioFormat;
	/** Wait until the audio has finished playing. Default `true`. With `false` the promise resolves once playback has started. */
	wait?: boolean;
}

function toBytes(audio: Uint8Array | ArrayBuffer): Uint8Array {
	return audio instanceof Uint8Array ? audio : new Uint8Array(audio);
}

function ascii(bytes: Uint8Array, offset: number, length: number) {
	return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

/** Rough audio length, used only to size the request timeout. */
function estimateDurationMs(bytes: Uint8Array, format: SdkVoiceAudioFormat) {
	if (format === 'pcm') return (bytes.byteLength / (48_000 * 4)) * 1000;

	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let byteRate = 0;
	let dataSize = 0;
	for (let offset = 12; offset + 8 <= bytes.byteLength; ) {
		const id = ascii(bytes, offset, 4);
		const size = view.getUint32(offset + 4, true);
		if (id === 'fmt ' && offset + 16 <= bytes.byteLength) byteRate = view.getUint32(offset + 16, true);
		if (id === 'data') dataSize = Math.min(size, bytes.byteLength - offset - 8);
		offset += 8 + size + (size % 2);
	}
	// Unknown header: assume the slowest common format (8kHz, 8-bit, mono) so the timeout is never too short.
	return ((dataSize || bytes.byteLength) / (byteRate || 8_000)) * 1000;
}

/**
 * Party voice for one bot: join its party's voice room and play audio into it.
 *
 * The shard does the voice connection, Opus encoding, and the signed audio Epic requires. Audio travels to the shard over IPC, so keep clips to a few minutes.
 *
 * @example
 * ```ts
 * await bot.voice.join();
 * await bot.voice.play('./sounds/hello.wav');
 * await bot.voice.leave();
 * ```
 */
export class Voice {
	/** @internal */
	public constructor(public readonly bot: Bot) {}

	/**
	 * Join the voice room of the bot's current party.
	 *
	 * The bot stays in voice until {@link Voice.leave}, or until it leaves the party. Pass `persistent: false` to leave automatically after 60 seconds without audio.
	 *
	 * @param options `persistent` (default `true`).
	 * @returns The voice status after joining.
	 */
	public async join(options: { persistent?: boolean } = {}): Promise<SdkVoiceStatus> {
		return await fortniteAction<SdkVoiceStatus>(
			this.bot,
			'voice.join',
			{ persistent: options.persistent !== false },
			{ timeoutMs: JOIN_TIMEOUT_MS }
		);
	}

	/**
	 * Receive the party's audio as {@link Events.VoiceAudio} events, joining voice first if needed (and staying, as with {@link Voice.join}).
	 *
	 * The voice server only sends someone's audio to a client that subscribed to them; this subscribes to everyone in the room, including people who join later. Audio crosses IPC as it arrives, so ask for `pcm` only when you need decoded samples.
	 *
	 * @param options `format`: `opus` packets (default) or decoded `pcm`.
	 * @returns The voice status, with `listening: true`.
	 * @example
	 * ```ts
	 * fnlb.on(Events.VoiceAudio, ({ bot, stream, audio }) => {
	 *   recorder.write(bot.id, stream, audio);
	 * });
	 * await bot.voice.listen({ format: 'pcm' });
	 * ```
	 */
	public async listen(options: { format?: SdkVoiceListenFormat } = {}): Promise<SdkVoiceStatus> {
		return await fortniteAction<SdkVoiceStatus>(
			this.bot,
			'voice.listen',
			{ listen: true, format: options.format ?? 'opus' },
			{ timeoutMs: JOIN_TIMEOUT_MS }
		);
	}

	/** Stop receiving party audio. The bot stays in voice; {@link Voice.leave} also stops listening. */
	public async stopListening(): Promise<SdkVoiceStatus> {
		return await fortniteAction<SdkVoiceStatus>(this.bot, 'voice.listen', { listen: false });
	}

	/** Leave the voice room and release the bot's voice claim in the party. Does nothing when not in voice. */
	public async leave(): Promise<{ ok: true }> {
		return await fortniteAction(this.bot, 'voice.leave');
	}

	/** Whether the bot is in party voice, and in which room. */
	public async status(): Promise<SdkVoiceStatus> {
		return await fortniteAction<SdkVoiceStatus>(this.bot, 'voice.status');
	}

	/**
	 * Play audio in party voice, joining the voice room first if needed.
	 *
	 * Plays are queued: a second `play()` starts when the first one ends. If this call joined voice, the bot leaves again after 60 seconds without audio; call {@link Voice.join} first to stay.
	 *
	 * @param audio A file path, or the file's bytes. See {@link VoicePlayOptions.format} for what is accepted.
	 * @param options Format, and whether to wait for playback to finish.
	 * @example
	 * ```ts
	 * await bot.voice.play('./clip.wav');
	 * await bot.voice.play(pcmBytes, { format: 'pcm', wait: false });
	 * ```
	 */
	public async play(
		audio: string | Uint8Array | ArrayBuffer,
		options: VoicePlayOptions = {}
	): Promise<SdkVoicePlayResult> {
		const path = typeof audio === 'string' ? audio : undefined;
		const bytes = path ? new Uint8Array(await readFile(path)) : toBytes(audio as Uint8Array | ArrayBuffer);
		const extension = path ? extname(path).toLowerCase() : '';
		const format = options.format ?? (extension === '.pcm' || extension === '.raw' ? 'pcm' : 'wav');
		const wait = options.wait !== false;

		const timeoutMs = PLAY_OVERHEAD_MS + (wait ? estimateDurationMs(bytes, format) : 0);
		return await fortniteAction<SdkVoicePlayResult>(
			this.bot,
			'voice.play',
			{
				audio: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64'),
				format,
				wait,
				label: path ? basename(path) : 'SDK audio'
			},
			{ timeoutMs }
		);
	}
}
