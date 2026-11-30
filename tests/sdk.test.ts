import { afterEach, describe, expect, test } from 'bun:test';
import { fork } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import FNLB, { Events, PartyPrivacy, Playlist, SDK_BRIDGE_UNAVAILABLE, type SdkMethod } from '../src/index';
import type { Bot } from '../src/structures/Bot';
import type { Message } from '../src/structures/Message';
import type { FnlbVoiceAudioEvent, FnlbVoiceSpeakingEvent } from '../src/types/ClientEvents';

const fixtureDir = fileURLToPath(new URL('./fixtures/', import.meta.url));
const sdkShard = resolve(fixtureDir, 'sdkShard.mjs');
const silentShard = resolve(fixtureDir, 'silentShard.mjs');

describe('local shard bridge', () => {
	let fnlb: FNLB | undefined;

	afterEach(async () => {
		await fnlb?.stop();
		fnlb = undefined;
	});

	test('caches bots, emits events, and round-trips commands and party meta', async () => {
		fnlb = new FNLB({ disableLogs: true, sdkHelloTimeoutMs: 2000 });
		const messages: Message[] = [];
		fnlb.on(Events.PartyMemberMessage, (message) => {
			messages.push(message);
		});
		const ready = new Promise<Bot>((resolveBot, reject) => {
			const timer = setTimeout(() => reject(new Error('ready timed out')), 2000);
			fnlb?.once(Events.Ready, (readyBot: Bot) => {
				clearTimeout(timer);
				resolveBot(readyBot);
			});
		});

		const child = fork(sdkShard, [], {
			stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
			env: { ...process.env, SHARD_ID: 'shard-1' }
		});
		fnlb.attachShard('shard-1', child);

		const bot = await ready;

		expect(bot.id).toBe('bot-1');
		expect(bot.displayName).toBe('Alpha');
		expect(fnlb.bots.cache.get('bot-1')?.id).toBe('bot-1');

		await new Promise((resolveWait) => setTimeout(resolveWait, 50));
		expect(messages[0]?.content).toBe('!ping');
		await messages[0]?.reply('pong');

		const refreshed = await bot.fetch();
		expect(refreshed.party.id).toBe('party-1');
		expect(await refreshed.party.meta.get()).toEqual({ 'Default:CustomMatchKey_s': 'my-key' });
		expect(await refreshed.party.meta.set('Default:CustomMatchKey_s', 'my-key')).toBe('my-key');
		expect(await refreshed.runCommand('outfit', ['renegade'])).toMatchObject({
			content: 'outfit set',
			success: true
		});
	});

	test('sends lobby, cosmetic, and friend calls across the shard bridge', async () => {
		fnlb = new FNLB({ disableLogs: true, sdkHelloTimeoutMs: 2000 });
		const ready = new Promise<Bot>((resolveBot, reject) => {
			const timer = setTimeout(() => reject(new Error('ready timed out')), 2000);
			fnlb?.once(Events.Ready, (readyBot: Bot) => {
				clearTimeout(timer);
				resolveBot(readyBot);
			});
		});

		const child = fork(sdkShard, [], {
			stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
			env: { ...process.env, SHARD_ID: 'shard-1' }
		});
		fnlb.attachShard('shard-1', child);
		const bot = await ready;
		await bot.fetch();

		await bot.party.setPrivacy(PartyPrivacy.PRIVATE);
		await bot.party.setPlaylist(Playlist.SQUAD, 'NAE');
		await bot.party.setCustomMatchmakingKey('my-key');
		await bot.party.setSquadFill(false);
		await bot.party.setMaxSize(4);
		await bot.party.hideMember('epic-2', true);
		await bot.party.me?.setOutfit('CID_028_Athena_Commando_F', [{ variantIndex: 1 }]);
		await bot.party.setEmote('EID_Wave');
		await bot.party.clearEmote();
		await bot.party.setReady(true);
		await bot.party.setBanner('OtherBanner', 'DefaultColor');
		await bot.addFriend('FriendName');
		await bot.block('epic-9');
		await bot.setStatus('Lobby bot', 'away');
		await bot.join('party-2');
		await bot.requestToJoin('epic-3');

		const other = bot.party.members.get('epic-2');
		await expect(other?.setOutfit('CID_001')).rejects.toThrow('Only this bot can change its own member.');

		const calls = await bot.shard.request<Array<Record<string, unknown>>>('test.calls' as SdkMethod);
		expect(calls.map((call) => call['action'])).toEqual([
			'party.privacy',
			'party.playlist',
			'party.matchKey',
			'party.squadFill',
			'party.maxSize',
			'party.hide',
			'member.outfit',
			'member.emote',
			'member.clearEmote',
			'member.ready',
			'member.banner',
			'friends.add',
			'friends.block',
			'presence.set',
			'party.join',
			'party.joinRequest'
		]);
		expect(calls[0]).toMatchObject({ privacy: 'PRIVATE', botId: 'bot-1' });
		expect(calls[1]).toMatchObject({ playlist: 'playlist_defaultsquad', region: 'NAE' });
		expect(calls[6]).toMatchObject({
			id: 'CID_028_Athena_Commando_F',
			variants: [{ variantIndex: 1 }]
		});
		expect(calls[13]).toMatchObject({ status: 'Lobby bot', onlineType: 'away' });
		expect(calls.some((call) => call['action'] === 'member.outfit' && call['id'] === 'CID_001')).toBe(false);
	});

	test('listens to party audio and decodes voice events', async () => {
		fnlb = new FNLB({ disableLogs: true, sdkHelloTimeoutMs: 2000 });
		const ready = new Promise<Bot>((resolveBot, reject) => {
			const timer = setTimeout(() => reject(new Error('ready timed out')), 2000);
			fnlb?.once(Events.Ready, (readyBot: Bot) => {
				clearTimeout(timer);
				resolveBot(readyBot);
			});
		});
		const child = fork(sdkShard, [], {
			stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
			env: { ...process.env, SHARD_ID: 'shard-1' }
		});
		fnlb.attachShard('shard-1', child);
		const bot = await ready;

		const speaking = new Promise<FnlbVoiceSpeakingEvent>((resolve) => fnlb?.once(Events.VoiceSpeaking, resolve));
		const audio = new Promise<FnlbVoiceAudioEvent>((resolve) => fnlb?.once(Events.VoiceAudio, resolve));

		expect(await bot.voice.listen({ format: 'pcm' })).toMatchObject({ listening: true });
		expect(await speaking).toMatchObject({ accountId: 'user-1', speaking: true });
		const packet = await audio;
		expect(packet.bot.id).toBe('bot-1');
		expect(packet).toMatchObject({ stream: 1, timestamp: 2880, format: 'pcm' });
		expect(Array.from(packet.audio)).toEqual([1, 2, 3]);

		expect(await bot.voice.stopListening()).toMatchObject({ listening: false });

		const calls = await bot.shard.request<Array<Record<string, unknown>>>('test.calls' as SdkMethod);
		expect(calls.filter((call) => call['action'] === 'voice.listen')).toEqual([
			expect.objectContaining({ listen: true, format: 'pcm' }),
			expect.objectContaining({ listen: false })
		]);
	});

	test('sends voice calls with base64 audio across the shard bridge', async () => {
		fnlb = new FNLB({ disableLogs: true, sdkHelloTimeoutMs: 2000 });
		const ready = new Promise<Bot>((resolveBot, reject) => {
			const timer = setTimeout(() => reject(new Error('ready timed out')), 2000);
			fnlb?.once(Events.Ready, (readyBot: Bot) => {
				clearTimeout(timer);
				resolveBot(readyBot);
			});
		});

		const child = fork(sdkShard, [], {
			stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
			env: { ...process.env, SHARD_ID: 'shard-1' }
		});
		fnlb.attachShard('shard-1', child);
		const bot = await ready;

		const dir = await mkdtemp(join(tmpdir(), 'fnlb-voice-'));
		try {
			const wav = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
			const pcmPath = join(dir, 'clip.pcm');
			await writeFile(pcmPath, new Uint8Array([1, 0, 2, 0]));

			await bot.voice.join();
			await bot.voice.join({ persistent: false });
			await bot.voice.play(wav, { wait: false });
			await bot.voice.play(pcmPath);
			await bot.voice.status();
			await bot.voice.leave();
		} finally {
			await rm(dir, { recursive: true, force: true });
		}

		const calls = await bot.shard.request<Array<Record<string, unknown>>>('test.calls' as SdkMethod);
		expect(calls.map((call) => call['action'])).toEqual([
			'voice.join',
			'voice.join',
			'voice.play',
			'voice.play',
			'voice.status',
			'voice.leave'
		]);
		expect(calls[0]).toMatchObject({ botId: 'bot-1', persistent: true });
		expect(calls[1]).toMatchObject({ persistent: false });
		expect(calls[2]).toMatchObject({ format: 'wav', wait: false, label: 'SDK audio', audio: 'UklGRgECAwQ=' });
		expect(calls[3]).toMatchObject({ format: 'pcm', wait: true, label: 'clip.pcm', audio: 'AQACAA==' });
	});

	test('fails local calls when the shard never says hello', async () => {
		fnlb = new FNLB({ disableLogs: true, sdkHelloTimeoutMs: 200 });
		const child = fork(silentShard, [], {
			stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
			env: { ...process.env, SHARD_ID: 'silent' }
		});
		const shard = fnlb.attachShard('silent', child);
		await expect(shard.request('shard.info')).rejects.toThrow(SDK_BRIDGE_UNAVAILABLE);
	});
});
