import { createHash } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { resolve as pathResolve } from 'node:path';

import type { Runtime } from '../types/FNLBConfig';

const PREFIX = 'zenith-rs-';
const SYSTEMS: Partial<Record<NodeJS.Platform, string>> = { win32: 'win', linux: 'linux', darwin: 'mac' };
const SUPPORTED = ['win-x64', 'linux-x64', 'linux-arm64', 'mac-x64', 'mac-arm64'];

/** File the updater writes. It is never started itself, because a running program cannot be overwritten. */
export const RUST_DOWNLOAD = 'zenith-rs.download';

/** Name of the release for this computer. The Rust client has names of its own, apart from `zenith` and `zenith-bun`. */
export function rustPackageName(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
	const target = `${SYSTEMS[platform]}-${arch}`;
	if (!SUPPORTED.includes(target)) {
		throw new Error(
			`The Rust runtime is not available for ${platform} ${arch}. Set \`runtime\` to \`javascript\` or leave it out.`
		);
	}
	return PREFIX + target;
}

/** What runs when nobody chose a runtime. A pinned version stays with `javascript`, which had those versions first. */
export function defaultRuntime(
	channel: string,
	overrideVersion?: string,
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch
): Runtime {
	const available = SUPPORTED.includes(`${SYSTEMS[platform]}-${arch}`);
	return channel === 'dev' && !overrideVersion?.trim() && available ? 'rust' : 'javascript';
}

/** Puts the downloaded client next to the download as a program named after its contents, and returns its path. */
export async function prepareRustProgram(
	directory: string,
	platform: NodeJS.Platform = process.platform
): Promise<string> {
	const data = await readFile(pathResolve(directory, RUST_DOWNLOAD));
	const hash = createHash('sha256').update(data).digest('hex').slice(0, 16);
	const name = `${PREFIX}${hash}${platform === 'win32' ? '.exe' : ''}`;
	const program = pathResolve(directory, name);

	const existing = await stat(program).catch(() => null);
	if (existing?.size !== data.length) {
		await mkdir(directory, { recursive: true });
		const partial = pathResolve(directory, `${name}.${process.pid}.tmp`);
		await writeFile(partial, data);
		await chmod(partial, 0o755);
		await rename(partial, program);
	}

	for (const entry of await readdir(directory)) {
		// Windows refuses to remove a version that still runs. It goes the next time.
		if (/^zenith-rs-[0-9a-f]{16}(\.exe)?$/.test(entry) && entry !== name) {
			await rm(pathResolve(directory, entry), { force: true }).catch(() => {});
		}
	}
	return program;
}
