import vercel from '@sveltejs/adapter-vercel';
import node from '@sveltejs/adapter-node';
import cloudflare from '@sveltejs/adapter-cloudflare';

export function deploymentAdapter() {
	const target = process.env.DEPLOY_TARGET ?? 'vercel';
	switch (target) {
		case 'vercel':
			return vercel();
		case 'cloudflare':
			return cloudflare();
		case 'node':
			return node();
		default:
			throw new Error(`Unsupported DEPLOY_TARGET "${target}". Choose vercel, cloudflare or node.`);
	}
}

