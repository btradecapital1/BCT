import {renderToStaticMarkup} from 'react-dom/server';
import {describe,expect,it} from 'vitest';
import ClientStoryRating from '../components/ClientStoryRating';

describe('client story ratings',()=>{
	it('shows all five star positions while filling only the actual rating',()=>{
		const markup=renderToStaticMarkup(<ClientStoryRating rating={4} className="rating"/>);

		expect(markup).toContain('aria-label="Rated 4 out of 5"');
		expect(markup).toContain('>4/5</span>');
		expect(markup.match(/<svg/g)).toHaveLength(5);
		expect(markup.match(/fill="currentColor"/g)).toHaveLength(4);
		expect(markup.match(/fill="none"/g)).toHaveLength(1);
	});

	it('does not imply a rating when none was submitted',()=>{
		expect(renderToStaticMarkup(<ClientStoryRating rating={null} className="rating"/>)).toBe('');
	});
});
