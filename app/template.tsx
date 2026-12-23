'use client';

import {motion,useReducedMotion} from 'motion/react';
import {usePathname} from 'next/navigation';
import type {ReactNode} from 'react';
import {aureviaMotion} from '@/lib/motion';

export default function Template({children}:{children:ReactNode}){
	const reduceMotion=useReducedMotion();
	const pathname=usePathname();
	return <motion.div
		initial={pathname==='/'?false:aureviaMotion.card.initial}
		animate={aureviaMotion.card.animate}
		transition={{duration:reduceMotion?0:aureviaMotion.duration.base,ease:aureviaMotion.ease}}
		className="aurevia-route-template"
	>
		{children}
	</motion.div>;
}
