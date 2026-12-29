import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import * as environmentModule from '../scripts/check-env-examples.lib.mjs';

interface EnvError {
	code: string;
	file: string;
	line?: number;
	key?: string;
	message: string;
}

interface EnvCheckResult {
	ok: boolean;
	root: string;
	files: string[];
	errors: EnvError[];
	warnings: unknown[];
}

interface EnvExamplesModule {
	validateEnvExamples: (root: string, options?: { checkTrackable?: boolean }) => EnvCheckResult;
	discoverExampleFiles: (root: string) => string[];
	hasCredentialFormatHint: (text: string) => boolean;
	isSyntheticExample: (value: string) => boolean;
}

const envExamples = environmentModule as unknown as EnvExamplesModule;
const SCRIPT_PATH = resolve(
	dirname(fileURLToPath(import.meta.url)),
	'../scripts/check-env-examples.mjs'
);

const SRC_ENV = `import { defineEnvVars } from '@sveltejs/kit/env';
const schema = (value: string | undefined) => value;
export const variables = defineEnvVars({
	PUBLIC_SITE_URL: { public: true, schema },
	PUBLIC_SEO_INDEXABLE: { public: true, schema },
	PUBLIC_GOOGLE_SITE_VERIFICATION: { public: true, schema },
	PUBLIC_PWA_ENABLED: { public: true, schema },
	AUTH_ENABLED: { schema },
	AUTH_PROVIDER: { schema },
	AUTH_PROFILE: { schema },
	AUTH_CLIENT_ID: { schema },
	AUTH_CLIENT_SECRET: { schema },
	AUTH_SESSION_SECRET: { schema },
	DOKU_CLIENT_ID: { schema },
	DOKU_SECRET_KEY: { schema },
	RESEND_API_KEY: { schema },
	CLOUDFLARE_EMAIL_TOKEN: { schema },
	CLOUDFLARE_API_TOKEN: { schema },
	SHARED_STORE_TOKEN: { schema },
	CAPABILITY_ACCESS_TOKEN: { schema },
	MCP_SERVER_TOKEN: { schema },
	AI_MODELS_JSON: { schema },
	MCP_SERVERS_JSON: { schema }
});
`;

const BASE_EXAMPLE = `# Local example fixture.
# Example PUBLIC_SITE_URL=https://app.example.com
# https://vercel.com/docs/environment-variables
PUBLIC_SITE_URL=

# Example PUBLIC_SEO_INDEXABLE=false. Keep indexing off for previews.
PUBLIC_SEO_INDEXABLE=false

# Example PUBLIC_GOOGLE_SITE_VERIFICATION=google-verification-value
# Opaque verification metadata; no fixed prefix; site-verification scope only.
# https://support.google.com/webmasters/answer/9008080
PUBLIC_GOOGLE_SITE_VERIFICATION=

# Example PUBLIC_PWA_ENABLED=false. Off by default.
PUBLIC_PWA_ENABLED=false

# Example AUTH_ENABLED=false. Off by default; select provider scope.
AUTH_ENABLED=false
AUTH_PROVIDER=google
AUTH_PROFILE=google-oidc

# OAuth client identifier; select Google or WorkOS provider scope.
# Google client ID ends with .apps.googleusercontent.com; see https://console.cloud.google.com/auth/clients
# WorkOS client ID prefix client_; see https://workos.com/docs/authkit
# Example Google AUTH_CLIENT_ID=123456789012-example.apps.googleusercontent.com
# Example WorkOS AUTH_CLIENT_ID=client_EXAMPLE123
AUTH_CLIENT_ID=

# OAuth client secret; opaque confidential credential for the selected provider scope.
# Google prefix GOCSPX-; see https://console.cloud.google.com/auth/clients
# WorkOS prefix sk_; opaque key; see https://workos.com/docs/authkit
# Example Google AUTH_CLIENT_SECRET=GOCSPX-example-only
# Example WorkOS AUTH_CLIENT_SECRET=sk_test_EXAMPLE_NOT_REAL
AUTH_CLIENT_SECRET=

# Session cookie encryption key; 32 random bytes base64url (43 characters) per environment scope.
# https://nodejs.org/api/crypto.html#cryptorandombytessize-callback
# Example AUTH_SESSION_SECRET=EXAMPLE_ONLY_NOT_A_VALID_SESSION_SECRET
AUTH_SESSION_SECRET=

# Merchant ID prefix BRN-; copy from https://dashboard.doku.com/bo/login for sandbox scope.
# Example DOKU_CLIENT_ID=BRN-EXAMPLE-0000
DOKU_CLIENT_ID=

# Opaque signing secret; no fixed prefix; sandbox scope at https://docs.doku.com/get-started/manage-business/set-up-integration
# Example DOKU_SECRET_KEY=example-signing-secret
DOKU_SECRET_KEY=

# Resend API key; prefix re_; sending-only scope at https://resend.com/api-keys
# Example RESEND_API_KEY=re_example_sending_key
RESEND_API_KEY=

# Cloudflare Email Sending token; send-only scoped token for EMAIL_PROVIDER=cloudflare.
# Current user tokens use cfut_ and account-owned tokens use cfat_; legacy tokens are opaque
# 40-character strings with no fixed prefix.
# Create at https://developers.cloudflare.com/fundamentals/api/get-started/create-token/
# Account tokens https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/
# Email REST https://developers.cloudflare.com/email-service/api/send-emails/rest-api/
# Example CLOUDFLARE_EMAIL_TOKEN=cfut_EXAMPLE_NOT_A_REAL_TOKEN
# Example account CLOUDFLARE_EMAIL_TOKEN=cfat_EXAMPLE_NOT_A_REAL_TOKEN
CLOUDFLARE_EMAIL_TOKEN=

# Cloudflare API token; scoped least-privilege token; user tokens use cfut_ and account-owned
# tokens use cfat_; legacy tokens are opaque 40-character strings.
# Create at https://developers.cloudflare.com/fundamentals/api/get-started/create-token/
# Account-owned https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/
# Example CLOUDFLARE_API_TOKEN=cfut_EXAMPLE_NOT_A_REAL_TOKEN
CLOUDFLARE_API_TOKEN=

# Shared store bearer token; opaque no fixed prefix; shared quota scope at https://redis.io/docs/latest/develop/auth/
# Example SHARED_STORE_TOKEN=replace-with-opaque-token
SHARED_STORE_TOKEN=

# Operator bearer token; 32 characters minimum; operator scope; https://nodejs.org/api/crypto.html#cryptorandombytessize-callback
# Example CAPABILITY_ACCESS_TOKEN=replace-with-a-unique-32-char-or-longer-token
CAPABILITY_ACCESS_TOKEN=

# MCP server token; opaque 32 characters minimum; separate MCP endpoint scope; https://nodejs.org/api/crypto.html#cryptorandombytessize-callback
# Example MCP_SERVER_TOKEN=replace-with-a-different-32-char-or-longer-token
MCP_SERVER_TOKEN=

# Valid JSON model allowlist; see https://developers.openai.com/api/docs/models
# BYOK Google AI Studio keys are entered in the app, not env; new auth keys use AQ. and older
# standard keys often use AIza; create at https://aistudio.google.com/api-keys (never validate by prefix).
# Example AI_MODELS_JSON='{"openai":["openai-model-id"],"anthropic":["anthropic-model-id"],"google":["google-model-id"]}'
AI_MODELS_JSON=

# Valid JSON MCP allowlist; see https://modelcontextprotocol.io/
# Example MCP_SERVERS_JSON='[{"alias":"work","url":"https://your-mcp.example.com/mcp","auth":"bearer","tools":["read_status"]}]'
MCP_SERVERS_JSON=
`;

const STAGING_EXAMPLE = `# Staging runner reference only.
# Example STAGING_BASE_URL=https://staging.example.invalid
STAGING_BASE_URL=
STAGING_AUTH_PROFILE=google-oidc
# Example STAGING_ENABLE_LIVE_AI=false
STAGING_ENABLE_LIVE_AI=false
# Cookie header value; opaque name=value; dedicated staging test identity A scope.
# https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Cookie
# Example STAGING_AUTH_COOKIE_A=starter-session=example-cookie
STAGING_AUTH_COOKIE_A=
# Cookie header value for identity B; same format and scope as STAGING_AUTH_COOKIE_A only.
STAGING_AUTH_COOKIE_B=
# Marker secret; opaque operator-chosen text with no fixed prefix; staging notes isolation scope only.
# Example STAGING_NOTES_MARKER_A=synthetic-marker-a-not-real
STAGING_NOTES_MARKER_A=
# Marker B; same rules and scope as STAGING_NOTES_MARKER_A.
STAGING_NOTES_MARKER_B=
# DeepSeek API key; opaque no fixed prefix; staging AI scope only; https://api-docs.deepseek.com/
# Example STAGING_AI_API_KEY=synthetic-invalid-deepseek-key
STAGING_AI_API_KEY=
# Remote MCP token; opaque no fixed prefix; staging MCP alias scope; https://docs.composio.dev/docs/single-toolkit-mcp
# Example STAGING_MCP_REMOTE_TOKEN=synthetic-invalid-mcp-remote-token
STAGING_MCP_REMOTE_TOKEN=
`;

const DEVICE_EXAMPLE = `# Device acceptance runner reference only.
# Example DEVICE_ACCEPTANCE_ENDPOINT=http://127.0.0.1:4723
DEVICE_ACCEPTANCE_ENDPOINT=
# Example DEVICE_ACCEPTANCE_STAGING_URL=https://staging.example.invalid
DEVICE_ACCEPTANCE_STAGING_URL=
DEVICE_ACCEPTANCE_ALLOWED_ORIGINS=
# Example DEVICE_ACCEPTANCE_DEVICE_TAG=test-example-device
DEVICE_ACCEPTANCE_DEVICE_TAG=
DEVICE_ACCEPTANCE_PLATFORM=
DEVICE_ACCEPTANCE_BUILD=
DEVICE_ACCEPTANCE_EVIDENCE_DIR=
DEVICE_ACCEPTANCE_TIMEOUT_MS=15000
`;

const DEV_VARS_EXAMPLE = `# Local Worker dev reference only.
# Example PUBLIC_SITE_URL=https://app.example.invalid
PUBLIC_SITE_URL=
# Cloudflare account ID; 32-character hex; copy for the selected account scope from
# https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/
# Example CLOUDFLARE_ACCOUNT_ID=0123456789abcdef0123456789abcdef
CLOUDFLARE_ACCOUNT_ID=
# Convex deploy key; prod:deployment|<secret> or preview:team:project|<secret>; production scope only.
# https://docs.convex.dev/cli/deploy-key-types
# Example CONVEX_DEPLOY_KEY="prod:example-production-123|example-token"
# Example CONVEX_DEPLOY_KEY="preview:example-team:example-project|example-token"
CONVEX_DEPLOY_KEY=
# Example DEPLOY_TARGET=cloudflare
DEPLOY_TARGET=cloudflare
`;

const FIXTURE_FILES: Record<string, string> = {
	'src/env.ts': SRC_ENV,
	'.env.example': BASE_EXAMPLE,
	'.env.vercel.example': BASE_EXAMPLE,
	'.env.live-qa.example': STAGING_EXAMPLE,
	'.env.device.example': DEVICE_EXAMPLE,
	'.dev.vars.example': DEV_VARS_EXAMPLE
};

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function createFixture(mutator?: (root: string) => void): string {
	const root = mkdtempSync(join(tmpdir(), 'env-example-contract-'));
	roots.push(root);
	for (const [relative, content] of Object.entries(FIXTURE_FILES)) {
		const target = join(root, relative);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, content);
	}
	// Populated files must never be read or validated.
	writeFileSync(join(root, '.env'), 'AUTH_CLIENT_SECRET=never-read\nnot a valid assignment\n');
	writeFileSync(join(root, '.env.local'), 'AUTH_CLIENT_SECRET=also-never-read\n');
	writeFileSync(join(root, '.dev.vars'), 'AUTH_CLIENT_SECRET=dev-vars-never-read\n');
	mutator?.(root);
	return root;
}

function replaceInFile(root: string, relative: string, from: string, to: string): void {
	const target = join(root, relative);
	const source = readFileSync(target, 'utf8');
	expect(source, `fixture ${relative} must contain the mutated text`).toContain(from);
	writeFileSync(target, source.replace(from, to));
}

function hasError(result: EnvCheckResult, code: string, key?: string): boolean {
	return result.errors.some(
		(error) => error.code === code && (key === undefined || error.key === key)
	);
}

describe('environment example contract', () => {
	test('keeps the optional Axum origin empty and scoped to the web runtime', () => {
		const readExample = (file: string) =>
			readFileSync(new URL('../' + file, import.meta.url), 'utf8');
		for (const file of [
			'.env.example',
			'.env.node.example',
			'.env.rust.example',
			'.env.vercel.example',
			'.dev.vars.example'
		]) {
			const example = readExample(file);
			expect(example.match(/^RUST_API_URL=.*$/gm), file).toEqual(['RUST_API_URL=']);
			expect(example, file).not.toMatch(/^PUBLIC_RUST_API_URL=/m);
		}
		const worker = readExample('.env.cloudflare.example');
		expect(worker).toMatch(/^#\s+RUST_API_URL: bindings\.secret\(\),?$/m);
		expect(worker).not.toMatch(/^(?:PUBLIC_)?RUST_API_URL=/m);
	});

	test('positive fixture passes and only example files are read', () => {
		const root = createFixture();
		const result = envExamples.validateEnvExamples(root, { checkTrackable: false });
		expect(result.errors).toEqual([]);
		expect(result.ok).toBe(true);
		expect(result.files).toEqual([
			'.dev.vars.example',
			'.env.device.example',
			'.env.example',
			'.env.live-qa.example',
			'.env.vercel.example'
		]);
		expect(result.files).not.toContain('.env');
		expect(result.files).not.toContain('.env.local');
		expect(result.files).not.toContain('.dev.vars');
		expect(envExamples.discoverExampleFiles(root)).toEqual(result.files);
	});

	test('requires rules even for empty new credentials and never echoes invalid values', () => {
		const sentinel = 'invalid-value-must-not-appear';
		const root = createFixture((dir) => {
			replaceInFile(
				dir,
				'src/env.ts',
				'AUTH_SESSION_SECRET: { schema }',
				'NEW_SECRET: { schema }, AUTH_SESSION_SECRET: { schema }'
			);
			replaceInFile(
				dir,
				'.env.example',
				'\nAUTH_ENABLED=false\nAUTH_PROVIDER=google',
				'\nNEW_SECRET=\nAUTH_ENABLED=' + sentinel + '\nAUTH_PROVIDER=' + sentinel
			);
		});
		const result = envExamples.validateEnvExamples(root, { checkTrackable: false });
		expect(hasError(result, 'unclassified-credential', 'NEW_SECRET')).toBe(true);
		for (const key of ['AUTH_ENABLED', 'AUTH_PROVIDER'])
			expect(result.errors.some((e) => e.key === key)).toBe(true);
		expect(JSON.stringify(result.errors)).not.toContain(sentinel);
	});

	test('missing declared key fails', () => {
		const root = createFixture((dir) => {
			replaceInFile(dir, '.env.vercel.example', 'RESEND_API_KEY=\n', '');
		});
		const result = envExamples.validateEnvExamples(root, { checkTrackable: false });
		expect(result.ok).toBe(false);
		expect(hasError(result, 'missing-declared-key', 'RESEND_API_KEY')).toBe(true);
	});

	test('active secret assignment fails even when the value looks synthetic', () => {
		const root = createFixture((dir) => {
			replaceInFile(
				dir,
				'.env.example',
				'\nAUTH_CLIENT_SECRET=\n',
				'\nAUTH_CLIENT_SECRET=GOCSPX-example-only\n'
			);
		});
		const result = envExamples.validateEnvExamples(root, { checkTrackable: false });
		expect(result.ok).toBe(false);
		expect(hasError(result, 'active-credential-assignment', 'AUTH_CLIENT_SECRET')).toBe(true);
	});

	test('private/public declaration mismatch fails in both directions', () => {
		const publicMissingFlag = createFixture((dir) => {
			replaceInFile(
				dir,
				'src/env.ts',
				'PUBLIC_SITE_URL: { public: true, schema }',
				'PUBLIC_SITE_URL: { schema }'
			);
		});
		const missingResult = envExamples.validateEnvExamples(publicMissingFlag, {
			checkTrackable: false
		});
		expect(missingResult.ok).toBe(false);
		expect(hasError(missingResult, 'public-private-mismatch', 'PUBLIC_SITE_URL')).toBe(true);

		const privateMarkedPublic = createFixture((dir) => {
			replaceInFile(
				dir,
				'src/env.ts',
				'AUTH_SESSION_SECRET: { schema }',
				'AUTH_SESSION_SECRET: { public: true, schema }'
			);
		});
		const privateResult = envExamples.validateEnvExamples(privateMarkedPublic, {
			checkTrackable: false
		});
		expect(privateResult.ok).toBe(false);
		expect(hasError(privateResult, 'public-private-mismatch', 'AUTH_SESSION_SECRET')).toBe(true);
	});

	test('malformed active and commented JSON fails', () => {
		const activeJson = createFixture((dir) => {
			replaceInFile(dir, '.env.example', '\nAI_MODELS_JSON=\n', '\nAI_MODELS_JSON={"openai":[\n');
		});
		const activeResult = envExamples.validateEnvExamples(activeJson, { checkTrackable: false });
		expect(activeResult.ok).toBe(false);
		expect(hasError(activeResult, 'malformed-json', 'AI_MODELS_JSON')).toBe(true);

		const commentedJson = createFixture((dir) => {
			replaceInFile(
				dir,
				'.env.example',
				`# Example MCP_SERVERS_JSON='[{"alias":"work","url":"https://your-mcp.example.com/mcp","auth":"bearer","tools":["read_status"]}]'`,
				`# Example MCP_SERVERS_JSON='[{"alias":"work",}]'`
			);
		});
		const commentedResult = envExamples.validateEnvExamples(commentedJson, {
			checkTrackable: false
		});
		expect(commentedResult.ok).toBe(false);
		expect(hasError(commentedResult, 'malformed-json-example', 'MCP_SERVERS_JSON')).toBe(true);
	});

	test('duplicate keys and typo keys fail', () => {
		const duplicate = createFixture((dir) => {
			const target = join(dir, '.env.example');
			writeFileSync(target, `${readFileSync(target, 'utf8')}PUBLIC_SITE_URL=\n`);
		});
		const duplicateResult = envExamples.validateEnvExamples(duplicate, { checkTrackable: false });
		expect(duplicateResult.ok).toBe(false);
		expect(hasError(duplicateResult, 'duplicate-key', 'PUBLIC_SITE_URL')).toBe(true);

		const typo = createFixture((dir) => {
			const target = join(dir, '.env.example');
			writeFileSync(
				target,
				`${readFileSync(target, 'utf8')}PUBLIC_SITE_URLL=https://app.example.com\n`
			);
		});
		const typoResult = envExamples.validateEnvExamples(typo, { checkTrackable: false });
		expect(typoResult.ok).toBe(false);
		expect(hasError(typoResult, 'typo-key', 'PUBLIC_SITE_URLL')).toBe(true);
		const suggestion = typoResult.errors.find((error) => error.key === 'PUBLIC_SITE_URLL');
		expect(suggestion?.message).toContain('PUBLIC_SITE_URL');
	});

	test('fictitious environment variables fail', () => {
		const root = createFixture((dir) => {
			const target = join(dir, '.env.example');
			writeFileSync(target, `${readFileSync(target, 'utf8')}TOTALLY_FAKE_ENABLED=false\n`);
		});
		const result = envExamples.validateEnvExamples(root, { checkTrackable: false });
		expect(result.ok).toBe(false);
		expect(hasError(result, 'unknown-key', 'TOTALLY_FAKE_ENABLED')).toBe(true);
	});

	test('credentials require official links for every shared provider', () => {
		const missingAllLinks = createFixture((dir) => {
			replaceInFile(
				dir,
				'.env.example',
				`# Google prefix GOCSPX-; see https://console.cloud.google.com/auth/clients
# WorkOS prefix sk_; opaque key; see https://workos.com/docs/authkit`,
				`# Google prefix GOCSPX-; WorkOS prefix sk_; opaque key for the selected provider.`
			);
		});
		const missingAll = envExamples.validateEnvExamples(missingAllLinks, {
			checkTrackable: false
		});
		expect(missingAll.ok).toBe(false);
		expect(
			missingAll.errors.filter(
				(error) =>
					error.code === 'credential-missing-official-link' && error.key === 'AUTH_CLIENT_SECRET'
			).length
		).toBe(2);

		const missingWorkos = createFixture((dir) => {
			replaceInFile(
				dir,
				'.env.example',
				'# WorkOS prefix sk_; opaque key; see https://workos.com/docs/authkit',
				'# WorkOS prefix sk_; opaque key for the selected provider.'
			);
		});
		const missingWorkosResult = envExamples.validateEnvExamples(missingWorkos, {
			checkTrackable: false
		});
		expect(missingWorkosResult.ok).toBe(false);
		const linkError = missingWorkosResult.errors.find(
			(error) =>
				error.code === 'credential-missing-official-link' &&
				error.key === 'AUTH_CLIENT_SECRET' &&
				error.message.includes('WorkOS')
		);
		expect(linkError).toBeDefined();

		const missingCloudflare = createFixture((dir) => {
			const target = join(dir, '.env.example');
			const source = readFileSync(target, 'utf8');
			const block = `# Cloudflare Email Sending token; send-only scoped token for EMAIL_PROVIDER=cloudflare.
# Current user tokens use cfut_ and account-owned tokens use cfat_; legacy tokens are opaque
# 40-character strings with no fixed prefix.
# Create at https://developers.cloudflare.com/fundamentals/api/get-started/create-token/
# Account tokens https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/
# Email REST https://developers.cloudflare.com/email-service/api/send-emails/rest-api/
# Example CLOUDFLARE_EMAIL_TOKEN=cfut_EXAMPLE_NOT_A_REAL_TOKEN
# Example account CLOUDFLARE_EMAIL_TOKEN=cfat_EXAMPLE_NOT_A_REAL_TOKEN
CLOUDFLARE_EMAIL_TOKEN=`;
			expect(source).toContain(block);
			writeFileSync(
				target,
				source.replace(
					block,
					`# Cloudflare Email Sending token; send-only scoped token for EMAIL_PROVIDER=cloudflare.
# Current user tokens use cfut_ and account-owned tokens use cfat_; legacy tokens are opaque
# 40-character strings with no fixed prefix.
# Example CLOUDFLARE_EMAIL_TOKEN=cfut_EXAMPLE_NOT_A_REAL_TOKEN
# Example account CLOUDFLARE_EMAIL_TOKEN=cfat_EXAMPLE_NOT_A_REAL_TOKEN
CLOUDFLARE_EMAIL_TOKEN=`
				)
			);
		});
		const missingCloudflareResult = envExamples.validateEnvExamples(missingCloudflare, {
			checkTrackable: false
		});
		expect(missingCloudflareResult.ok).toBe(false);
		expect(
			hasError(
				missingCloudflareResult,
				'credential-missing-official-link',
				'CLOUDFLARE_EMAIL_TOKEN'
			)
		).toBe(true);
	});

	test('documented credential prefixes and formats match official docs', () => {
		expect(
			envExamples.hasCredentialFormatHint('User tokens use cfut_ and account tokens use cfat_.')
		).toBe(true);
		expect(
			envExamples.hasCredentialFormatHint('Google AI Studio authorization keys are AQ.<token>.')
		).toBe(true);
		expect(
			envExamples.hasCredentialFormatHint('Older Google keys often use AIza<token> in examples.')
		).toBe(true);
		expect(
			envExamples.hasCredentialFormatHint(
				'Convex keys look like prod:deployment|<secret> or preview:team:project|<secret>.'
			)
		).toBe(true);
		expect(
			envExamples.hasCredentialFormatHint(
				'Legacy Cloudflare tokens are opaque 40-character strings with no fixed prefix.'
			)
		).toBe(true);
		expect(
			envExamples.hasCredentialFormatHint(
				'Copy the secret from the dashboard for the selected environment.'
			)
		).toBe(false);
		expect(envExamples.isSyntheticExample('cfut_EXAMPLE_NOT_A_REAL_TOKEN')).toBe(true);
		expect(envExamples.isSyntheticExample('cfat_EXAMPLE_NOT_A_REAL_TOKEN')).toBe(true);
		expect(envExamples.isSyntheticExample('AQ.EXAMPLE_NOT_A_REAL_KEY')).toBe(true);
		expect(envExamples.isSyntheticExample('AIzaEXAMPLE_NOT_A_REAL_KEY')).toBe(true);
		expect(envExamples.isSyntheticExample('prod:example-production-123|example-token')).toBe(true);
		expect(
			envExamples.isSyntheticExample('preview:example-team:example-project|example-token')
		).toBe(true);
		expect(envExamples.isSyntheticExample('AQ.9fK2mQ7xR4tV8wZ1cN6bP3dL')).toBe(false);
	});

	test('credentials require a prefix/format hint and synthetic commented examples', () => {
		const missingFormat = createFixture((dir) => {
			replaceInFile(
				dir,
				'.env.example',
				`# OAuth client secret; opaque confidential credential for the selected provider scope.
# Google prefix GOCSPX-; see https://console.cloud.google.com/auth/clients
# WorkOS prefix sk_; opaque key; see https://workos.com/docs/authkit
# Example Google AUTH_CLIENT_SECRET=GOCSPX-example-only
# Example WorkOS AUTH_CLIENT_SECRET=sk_test_EXAMPLE_NOT_REAL`,
				`# OAuth client secret for the selected provider scope.
# Google https://console.cloud.google.com/auth/clients
# WorkOS https://workos.com/docs/authkit`
			);
		});
		const formatResult = envExamples.validateEnvExamples(missingFormat, {
			checkTrackable: false
		});
		expect(formatResult.ok).toBe(false);
		expect(hasError(formatResult, 'credential-missing-format-hint', 'AUTH_CLIENT_SECRET')).toBe(
			true
		);

		const nonsynthetic = createFixture((dir) => {
			replaceInFile(
				dir,
				'.env.example',
				'# Example Google AUTH_CLIENT_SECRET=GOCSPX-example-only',
				'# Example Google AUTH_CLIENT_SECRET=GOCSPX-9fK2mQ7xR4tV8wZ1cN6bP3dL'
			);
		});
		const nonsyntheticResult = envExamples.validateEnvExamples(nonsynthetic, {
			checkTrackable: false
		});
		expect(nonsyntheticResult.ok).toBe(false);
		expect(
			hasError(nonsyntheticResult, 'nonsynthetic-credential-example', 'AUTH_CLIENT_SECRET')
		).toBe(true);
	});

	test('opt-in flags must default off and base examples stay free of platform keys', () => {
		const unsafe = createFixture((dir) => {
			replaceInFile(
				dir,
				'.env.example',
				'\nPUBLIC_PWA_ENABLED=false\n',
				'\nPUBLIC_PWA_ENABLED=true\n'
			);
		});
		const unsafeResult = envExamples.validateEnvExamples(unsafe, { checkTrackable: false });
		expect(unsafeResult.ok).toBe(false);
		expect(hasError(unsafeResult, 'unsafe-default', 'PUBLIC_PWA_ENABLED')).toBe(true);

		const stagingOptIn = createFixture((dir) => {
			replaceInFile(
				dir,
				'.env.live-qa.example',
				'\nSTAGING_ENABLE_LIVE_AI=false\n',
				'\nSTAGING_ENABLE_LIVE_AI=true\n'
			);
		});
		const stagingResult = envExamples.validateEnvExamples(stagingOptIn, {
			checkTrackable: false
		});
		expect(stagingResult.ok).toBe(false);
		expect(hasError(stagingResult, 'unsafe-default', 'STAGING_ENABLE_LIVE_AI')).toBe(true);

		const polluted = createFixture((dir) => {
			const target = join(dir, '.env.example');
			writeFileSync(
				target,
				`${readFileSync(target, 'utf8')}STAGING_BASE_URL=https://staging.example.invalid\n`
			);
		});
		const pollutedResult = envExamples.validateEnvExamples(polluted, { checkTrackable: false });
		expect(pollutedResult.ok).toBe(false);
		expect(hasError(pollutedResult, 'platform-key-in-base', 'STAGING_BASE_URL')).toBe(true);
	});

	test('base web examples must stay consistent', () => {
		const root = createFixture((dir) => {
			replaceInFile(
				dir,
				'.env.vercel.example',
				'\nAUTH_PROVIDER=google\n',
				'\nAUTH_PROVIDER=workos\n'
			);
		});
		const result = envExamples.validateEnvExamples(root, { checkTrackable: false });
		expect(result.ok).toBe(false);
		expect(hasError(result, 'base-inconsistent', 'AUTH_PROVIDER')).toBe(true);
	});

	test('example files must be Git-trackable', () => {
		const root = createFixture();
		const init = spawnSync('git', ['init', '-q', root], { encoding: 'utf8' });
		expect(init.status, init.stderr).toBe(0);
		const gitignore = join(root, '.gitignore');
		writeFileSync(gitignore, '.env.*\n.dev.vars*\n');
		const ignored = envExamples.validateEnvExamples(root, { checkTrackable: true });
		expect(ignored.ok).toBe(false);
		expect(
			ignored.errors.some(
				(error) => error.code === 'ignored-example-file' && error.file === '.env.example'
			)
		).toBe(true);
		expect(
			ignored.errors.some(
				(error) => error.code === 'ignored-example-file' && error.file === '.dev.vars.example'
			)
		).toBe(true);

		writeFileSync(
			gitignore,
			'.env.*\n!.env.example\n!.env.*.example\n.dev.vars*\n!.dev.vars.example\n'
		);
		const allowed = envExamples.validateEnvExamples(root, { checkTrackable: true });
		expect(allowed.errors).toEqual([]);
		expect(allowed.ok).toBe(true);
	});

	test('CLI returns 0 for positive fixture and 1 for gaps', () => {
		// A checkout may also contain TMPDIR. Do not inherit its rules for nested .env files.
		const root = createFixture();
		const init = spawnSync('git', ['init', '-q', root], { encoding: 'utf8' });
		expect(init.status, init.stderr).toBe(0);
		writeFileSync(join(root, '.gitignore'), '!.env.example\n!.env.*.example\n!.dev.vars.example\n');
		const run = () =>
			spawnSync(process.execPath, [SCRIPT_PATH, '--root', root], { encoding: 'utf8' });
		const pass = run();
		expect(pass.status, pass.stderr).toBe(0);
		expect(pass.stdout).toContain('Env example check: PASS');

		replaceInFile(root, '.env.example', '\nRESEND_API_KEY=\n', '');
		const fail = run();
		expect(fail.status).toBe(1);
		expect(fail.stdout).toContain('Env example check: FAIL');
		expect(fail.stdout).toContain('missing-declared-key');
	});
});
