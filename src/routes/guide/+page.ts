import { guideContent } from '#lib/content/guide.ts';
import type { PageLoad } from './$types';

export const load: PageLoad = () => {
	return {
		meta: {
			title: guideContent.meta.title,
			description: guideContent.meta.description,
			indexable: true
		}
	};
};
