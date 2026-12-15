import * as sdk from '../dist/index.js';

const required = ['FNLB', 'default', 'Events', 'RestClient', 'ApiError'];
for (const name of required) {
	if (!(name in sdk)) throw new Error(`Missing export: ${name}`);
}

const fnlb = new sdk.FNLB({ disableLogs: true });
if (typeof fnlb.start !== 'function' || typeof fnlb.stop !== 'function') {
	throw new Error('FNLB instance is missing start/stop');
}

console.log('dist/index.js loads in Node and exposes the public API');
process.exit(0);
