// Only reviewed, root-level templates can leave the source tree.
export const exampleEnvs = new Set([
	'.env.example',
	'.env.vercel.example',
	'.env.convex.example',
	'.env.node.example',
	'.env.rust.example',
	'.env.cloudflare.example',
	'.dev.vars.example',
	'.env.ci.example',
	'.env.preview.example',
	'.env.staging.example',
	'.env.production.example',
	'.env.live-qa.example',
	'.env.device.example',
	'.env.shared-store.example'
]);
