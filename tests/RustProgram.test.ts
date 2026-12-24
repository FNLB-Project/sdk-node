import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FNLB } from '../src/classes/FNLB';
import { prepareRustProgram, RUST_DOWNLOAD, rustPackageName } from '../src/classes/RustProgram';

let folder: string;
beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), 'fnlb-rust-'));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

describe('Rust runtime', () => {
	it('has a release of its own per system', () => {
		expect(rustPackageName('win32', 'x64')).toBe('zenith-rs-win-x64');
		expect(rustPackageName('linux', 'arm64')).toBe('zenith-rs-linux-arm64');
		expect(rustPackageName('darwin', 'arm64')).toBe('zenith-rs-mac-arm64');
		expect(() => rustPackageName('win32', 'arm64')).toThrow('not available');
		expect(() => rustPackageName('freebsd', 'x64')).toThrow('not available');
	});

	it('gives every version a program of its own and removes older ones', async () => {
		await writeFile(join(folder, RUST_DOWNLOAD), 'one');
		await writeFile(join(folder, 'zenith.mjs'), 'other');
		const first = await prepareRustProgram(folder);
		expect(await prepareRustProgram(folder)).toBe(first);
		await writeFile(join(folder, RUST_DOWNLOAD), 'two');
		const second = await prepareRustProgram(folder);
		expect(second).not.toBe(first);
		expect((await readdir(folder)).sort()).toEqual(
			[second.slice(folder.length + 1), RUST_DOWNLOAD, 'zenith.mjs'].sort()
		);
	});

	it('refuses a runtime it does not know', () => {
		expect(() => new FNLB({ disableLogs: true, runtime: 'go' as never })).toThrow('Invalid runtime');
	});
});
