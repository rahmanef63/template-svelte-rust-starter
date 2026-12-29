import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, expect, it, vi } from 'vitest';
import { sendEmail } from './email';
import { resolveAuthConfig } from '../auth/config';
import { beginAuthorization, completeAuthorization } from '../auth/oidc';

afterEach(() => {
	vi.unstubAllGlobals();
});
const env = {
	AUTH_ENABLED: 'true',
	AUTH_PROVIDER: 'workos',
	AUTH_CLIENT_ID: 'client_test',
	AUTH_CLIENT_SECRET: 'fixture',
	AUTH_SESSION_SECRET: Buffer.alloc(32, 11).toString('base64url'),
	PUBLIC_SITE_URL: 'https://example.com'
};
it('binds AuthKit to the configured origin with state and PKCE', async () => {
	const cfg = resolveAuthConfig(env);
	if (!cfg.enabled) throw new Error('Expected WorkOS');
	const { url, transaction } = await beginAuthorization(cfg);
	expect(url.origin).toBe('https://api.workos.com');
	expect(url.searchParams.get('state')).toBe(transaction.state);
	expect(url.searchParams.get('code_challenge_method')).toBe('S256');
	expect(url.searchParams.get('redirect_uri')).toBe('https://example.com/auth/callback');
	expect(url.href).not.toContain(transaction.verifier);
	const call = vi.fn();
	vi.stubGlobal('fetch', call);
	await expect(
		completeAuthorization(cfg, new URL(cfg.redirectUri + '?code=test&state=wrong'), transaction)
	).rejects.toThrow();
	expect(call).not.toHaveBeenCalled();
	expect(() => resolveAuthConfig({ ...env, AUTH_PROFILE: 'better-auth' })).toThrow();
});
const mail = {
	EMAIL_ENABLED: 'true',
	EMAIL_PROVIDER: 'cloudflare',
	CLOUDFLARE_EMAIL_TOKEN: 'fixture',
	CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
	EMAIL_FROM: 'app@example.com'
};
const input = { to: ['user@example.com'], subject: 'Test', text: 'Test', idempotencyKey: 'test' };
it('checks Cloudflare recipient acceptance and never retries', async () => {
	const call = vi
		.fn()
		.mockResolvedValueOnce(
			Response.json({ success: true, result: { queued: input.to, message_id: 'abc' } })
		)
		.mockResolvedValueOnce(
			Response.json({ success: true, result: { suppressed: input.to, message_id: 'def' } })
		);
	vi.stubGlobal('fetch', call);
	await expect(sendEmail(mail, input)).resolves.toEqual({
		provider: 'cloudflare',
		messageId: 'abc'
	});
	await expect(sendEmail(mail, input)).rejects.toThrow('accept');
	await expect(sendEmail({ ...mail, CLOUDFLARE_ACCOUNT_ID: '../' }, input)).rejects.toThrow();
	expect(call).toHaveBeenCalledTimes(2);
});

it('verifies a signed AuthKit token against the selected application', async () => {
	const cfg = resolveAuthConfig(env);
	if (!cfg.enabled) throw new Error('Expected WorkOS');
	const { privateKey, publicKey } = await generateKeyPair('RS256');
	const jwk = { ...(await exportJWK(publicKey)), kid: 'fixture', alg: 'RS256' };
	const issue = (client_id: string) =>
		new SignJWT({ client_id })
			.setIssuer('https://api.workos.com/user_management/client_test')
			.setSubject('user_fixture')
			.setExpirationTime('5m')
			.setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
			.sign(privateKey);
	const { transaction } = await beginAuthorization(cfg);
	const callback = new URL(cfg.redirectUri + '?code=ok&state=' + transaction.state);
	let token = await issue('client_test');
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: URL | string) => {
			if (String(url) === 'https://api.workos.com/user_management/authenticate')
				return Response.json({ access_token: token });
			if (String(url) === 'https://api.workos.com/sso/jwks/client_test')
				return Response.json({ keys: [jwk] });
			throw new Error('Unexpected endpoint');
		})
	);
	await expect(completeAuthorization(cfg, callback, transaction)).resolves.toMatchObject({
		subject: 'user_fixture'
	});
	token = await issue('client_other');
	await expect(completeAuthorization(cfg, callback, transaction)).rejects.toThrow();
});
