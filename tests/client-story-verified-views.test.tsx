import {renderToStaticMarkup} from 'react-dom/server';
import {describe,expect,it} from 'vitest';
import ClientStoryVerifiedViews from '../components/ClientStoryVerifiedViews';

describe('client story aggregate views',()=>{
	it('shows the server-counted total without an artificial engagement label',()=>{
		const markup=renderToStaticMarkup(<ClientStoryVerifiedViews count={1234} featured/>);

		expect(markup).toContain('client-story-verified-views--featured');
		expect(markup).toContain('1,234');
		expect(markup).toContain('tracked views across all client testimonials');
		expect(markup).toContain('aria-label="1,234 tracked views across all client testimonials"');
	});

	it('does not present a missing database count as zero',()=>{
		const markup=renderToStaticMarkup(<ClientStoryVerifiedViews count={null} featured/>);

		expect(markup).toContain('Unavailable');
		expect(markup).toContain('Tracked view total unavailable');
	});
});
