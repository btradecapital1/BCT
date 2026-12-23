'use client';

import {useCallback, useEffect, useRef, useState, type CSSProperties} from 'react';
import {
	Check,
	Globe,
	LoaderCircle,
	Moon,
	Sun,
	Type,
	Palette,
	Sparkles,
} from 'lucide-react';
import {useLocale} from '@/lib/i18n-context';
import {localeMeta, locales, type Locale} from '@/lib/i18n';
import {useTheme} from '@/lib/theme-context';
import {isTheme, type Theme} from '@/lib/theme-shared';
import {useSession} from 'next-auth/react';
import {loadAccountPreferences, saveAccountPreferences, type AccountAppearancePreferences} from '@/lib/account-preferences-client';
// AppearanceSettings uses the existing ThemeProvider / useTheme API.

type AccentColor = 'violet' | 'rose' | 'blue' | 'green' | 'amber' | 'forest';
type TextSize = 'sm' | 'default' | 'lg' | 'xl';
type UiStyle = 'rounded' | 'soft' | 'crisp';

type AppearanceState = {
	theme: Theme;
	accent: AccentColor;
	textSize: TextSize;
	uiStyle: UiStyle;
	locale: Locale;
};

const ACCENTS: {id: AccentColor; label: string; swatch: string}[] = [
	{id: 'forest', label: 'Forest', swatch: '#1a6b4a'},
	{id: 'violet', label: 'Violet', swatch: '#7c5cfc'},
	{id: 'rose', label: 'Rose', swatch: '#e85d8a'},
	{id: 'blue', label: 'Blue', swatch: '#3b82f6'},
	{id: 'green', label: 'Green', swatch: '#22c55e'},
	{id: 'amber', label: 'Amber', swatch: '#f59e0b'},
];

const TEXT_SIZES: {id: TextSize; label: string}[] = [
	{id: 'sm', label: 'Small'},
	{id: 'default', label: 'Default'},
	{id: 'lg', label: 'Large'},
	{id: 'xl', label: 'X-Large'},
];

const UI_STYLES: {id: UiStyle; label: string}[] = [
	{id: 'rounded', label: 'Rounded'},
	{id: 'soft', label: 'Soft'},
	{id: 'crisp', label: 'Crisp'},
];

const STORAGE_KEY = 'aurevia-appearance-prefs';

function normalizeAppearancePreferences(value:unknown):AccountAppearancePreferences|undefined{
	if(!value||typeof value!=='object'||Array.isArray(value))return undefined;
	const preferences=value as Partial<AccountAppearancePreferences>;
	if(!['violet','rose','blue','green','amber','forest'].includes(preferences.accent||'')||
		!['sm','default','lg','xl'].includes(preferences.textSize||'')||
		!['rounded','soft','crisp'].includes(preferences.uiStyle||''))return undefined;
	return {accent:preferences.accent as AccountAppearancePreferences['accent'],textSize:preferences.textSize as AccountAppearancePreferences['textSize'],uiStyle:preferences.uiStyle as AccountAppearancePreferences['uiStyle']};
}

function loadLocalAppearance(): AccountAppearancePreferences|undefined {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return undefined;
		return normalizeAppearancePreferences(JSON.parse(raw));
	} catch {
		return undefined;
	}
}

function applyAccent(accent: AccentColor) {
	document.documentElement.dataset.accent = accent;
}

function applyTextSize(size: TextSize) {
	document.documentElement.dataset.textSize = size;
}

function applyUiStyle(style: UiStyle) {
	document.documentElement.dataset.uiStyle = style;
}

export default function AppearanceSettings() {
	const {locale, setLocale} = useLocale();
	const {status,data:session}=useSession();
	const userId=status==='authenticated'&&session?.user?.role==='USER'?session.user.id:'';
	const themeApi = useTheme();
	const currentTheme: Theme =
		themeApi && isTheme(themeApi.theme) ? themeApi.theme : 'forest-green';

	const [saved, setSaved] = useState<AppearanceState | null>(null);
	const [draft, setDraft] = useState<AppearanceState | null>(null);
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const [savedToast, setSavedToast] = useState(false);
	const [error, setError] = useState('');
	const attemptedDraft=JSON.stringify(draft)??'null';
	const lastAttemptedDraft=useRef<string|null>(null);

	// Account values take precedence; local values are migrated for existing accounts.
	useEffect(() => {
		let active = true;
		(async () => {
			try {
				const local = loadLocalAppearance();
				const langRes = await fetch('/api/language-preference', {cache: 'no-store'}).then(r => r.json()).catch(() => ({}));
				if (!active) return;
				let accountAppearance:AccountAppearancePreferences|undefined;
				if(userId){
					try{
						const snapshot=await loadAccountPreferences(userId);
						accountAppearance=normalizeAppearancePreferences(snapshot.state?.synced?.appearancePreferences);
					}catch(accountError){
						if(active)setError(accountError instanceof Error?accountError.message:'Unable to synchronize appearance preferences.');
					}
				}
				if(!active)return;
				const extras=accountAppearance??local;
				const base: AppearanceState = {
					theme: currentTheme,
					accent: extras?.accent || 'forest',
					textSize: extras?.textSize || 'default',
					uiStyle: extras?.uiStyle || 'rounded',
					locale: (locales.includes(langRes.locale) ? langRes.locale : locale) as Locale,
				};
				setSaved(base);
				setDraft({...base});
				applyAccent(base.accent);
				applyTextSize(base.textSize);
				applyUiStyle(base.uiStyle);
				if(accountAppearance){
					localStorage.setItem(STORAGE_KEY,JSON.stringify(accountAppearance));
				}else if(userId&&local){
					void saveAccountPreferences(userId,{appearancePreferences:local}).catch(accountError=>{
						if(active)setError(accountError instanceof Error?accountError.message:'Unable to synchronize appearance preferences.');
					});
				}
			} catch (e) {
				if (active) setError(e instanceof Error ? e.message : 'Unable to load preferences.');
			} finally {
				if (active) setLoading(false);
			}
		})();
		return () => {
			active = false;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [userId]);

	const changeCount = saved&&draft&&Object.keys(saved).some(key=>saved[key as keyof AppearanceState]!==draft[key as keyof AppearanceState])?1:0;

	const updateDraft = useCallback(<K extends keyof AppearanceState>(key: K, value: AppearanceState[K]) => {
		setDraft(prev => (prev ? {...prev, [key]: value} : prev));
		// Live preview for visual prefs
		if (key === 'accent') applyAccent(value as AccentColor);
		if (key === 'textSize') applyTextSize(value as TextSize);
		if (key === 'uiStyle') applyUiStyle(value as UiStyle);
		if (key === 'theme') {
			void themeApi.selectTheme(value as Theme);
		}
		if (key === 'locale') setLocale(value as Locale);
	}, [setLocale, themeApi]);

	async function saveAll() {
		if (!draft || !saved || saving || changeCount === 0) return;
		setSaving(true);
		setError('');
		try {
			// Persist language
			if (draft.locale !== saved.locale) {
				const res = await fetch('/api/language-preference', {
					method: 'PATCH',
					headers: {'content-type': 'application/json'},
					body: JSON.stringify({locale: draft.locale}),
				});
				const body = await res.json().catch(() => ({}));
				if (!res.ok) throw new Error(body.error || 'Unable to save language.');
				setLocale(draft.locale);
			}

			// Persist theme via existing context
			if (draft.theme !== saved.theme) {
				await themeApi.selectTheme(draft.theme);
			}

			// Local appearance extras
			localStorage.setItem(
				STORAGE_KEY,
				JSON.stringify({
					accent: draft.accent,
					textSize: draft.textSize,
					uiStyle: draft.uiStyle,
				}),
			);
			if(userId){
				await saveAccountPreferences(userId,{appearancePreferences:{
					accent:draft.accent,
					textSize:draft.textSize,
					uiStyle:draft.uiStyle,
				}});
			}
			applyAccent(draft.accent);
			applyTextSize(draft.textSize);
			applyUiStyle(draft.uiStyle);

			setSaved({...draft});
			setSavedToast(true);
			window.setTimeout(() => setSavedToast(false), 2200);
		} catch (e) {
			setError(e instanceof Error ? e.message : 'Unable to save preferences.');
		} finally {
			setSaving(false);
		}
	}

	useEffect(()=>{
		if(!draft||!saved||changeCount===0||saving||attemptedDraft==='null'||lastAttemptedDraft.current===attemptedDraft)return;
		const timer=window.setTimeout(()=>{
			lastAttemptedDraft.current=attemptedDraft;
			void saveAll();
		},450);
		return()=>window.clearTimeout(timer);
		// saveAll reads the current draft and saved values after the debounce interval.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	},[attemptedDraft,changeCount,saving]);

	if (loading || !draft) {
		return (
			<section className="appearance-settings card account-panel">
				<div className="appearance-loading">
					<LoaderCircle className="spin" size={22} />
					<span>Loading preferences…</span>
				</div>
			</section>
		);
	}

	const isDark = draft.theme === 'forest-green';

	return (
		<section className="appearance-settings card account-panel" aria-labelledby="appearance-title">
			<header className="appearance-header">
				<div>
					<span className="settings-app-preferences-eyebrow">PERSONALIZATION</span>
					<h2 id="appearance-title">Make the app feel like yours</h2>
					<p className="account-panel-subtitle">Changes save automatically and sync with your account.</p>
				</div>
				<Sparkles size={18} className="gold" aria-hidden />
			</header>

			{error ? <p className="appearance-error" role="alert">{error}</p> : null}

			{/* Dark mode */}
			<div className="appearance-row">
				<div className="appearance-row-label">
					<span className="appearance-icon">{isDark ? <Moon size={18} /> : <Sun size={18} />}</span>
					<div>
						<strong>Dark mode</strong>
						<small>Tap to switch the mood</small>
					</div>
				</div>
				<button
					type="button"
					className={`appearance-switch ${isDark ? 'on' : ''}`}
					role="switch"
					aria-checked={isDark}
					onClick={() =>
						updateDraft('theme', isDark ? 'premium-dashboard' : 'forest-green')
					}
				>
					<span className="appearance-switch-knob" />
				</button>
			</div>

			{/* Theme color */}
			<div className="appearance-block">
				<div className="appearance-block-title">
					<span className="appearance-icon"><Palette size={16} /></span>
					<span>Theme color</span>
					<em>{ACCENTS.find(a => a.id === draft.accent)?.label}</em>
				</div>
				<div className="appearance-swatches" role="radiogroup" aria-label="Theme color">
					{ACCENTS.map(a => (
						<button
							key={a.id}
							type="button"
							role="radio"
							aria-checked={draft.accent === a.id}
							className={`appearance-swatch ${draft.accent === a.id ? 'selected' : ''}`}
							style={{'--swatch': a.swatch} as CSSProperties}
							onClick={() => updateDraft('accent', a.id)}
							title={a.label}
						>
							{draft.accent === a.id ? <Check size={14} /> : null}
						</button>
					))}
				</div>
			</div>

			{/* Text size */}
			<div className="appearance-block">
				<div className="appearance-block-title">
					<span className="appearance-icon"><Type size={16} /></span>
					<span>Text size</span>
					<em>{TEXT_SIZES.find(s => s.id === draft.textSize)?.label}</em>
				</div>
				<div className="appearance-chip-row" role="radiogroup" aria-label="Text size">
					{TEXT_SIZES.map(s => (
						<button
							key={s.id}
							type="button"
							role="radio"
							aria-checked={draft.textSize === s.id}
							className={`appearance-chip ${draft.textSize === s.id ? 'selected' : ''}`}
							onClick={() => updateDraft('textSize', s.id)}
						>
							{s.label === 'Small' ? 'Aa' : s.label === 'Default' ? 'Aa' : s.label === 'Large' ? 'Aa' : 'Aa'}
							<span className={`appearance-chip-size size-${s.id}`}>{s.label}</span>
						</button>
					))}
				</div>
			</div>

			{/* UI style */}
			<div className="appearance-block">
				<div className="appearance-block-title">
					<span>UI style</span>
					<em>{UI_STYLES.find(s => s.id === draft.uiStyle)?.label}</em>
				</div>
				<div className="appearance-style-row" role="radiogroup" aria-label="UI style">
					{UI_STYLES.map(s => (
						<button
							key={s.id}
							type="button"
							role="radio"
							aria-checked={draft.uiStyle === s.id}
							className={`appearance-style-card style-${s.id} ${draft.uiStyle === s.id ? 'selected' : ''}`}
							onClick={() => updateDraft('uiStyle', s.id)}
						>
							<span className="appearance-style-preview" />
							<span>{s.label}</span>
						</button>
					))}
				</div>
			</div>

			{/* Language */}
			<div className="appearance-block">
				<div className="appearance-block-title">
					<span className="appearance-icon"><Globe size={16} /></span>
					<span>Language</span>
					<em>{localeMeta[draft.locale]?.nativeName}</em>
				</div>
				<div className="appearance-lang-list" role="listbox" aria-label="Language">
					{locales.slice(0, 8).map(code => (
						<button
							key={code}
							type="button"
							role="option"
							aria-selected={draft.locale === code}
							className={`appearance-lang-item ${draft.locale === code ? 'selected' : ''}`}
							onClick={() => updateDraft('locale', code)}
						>
							<span className="appearance-lang-code">{code.toUpperCase().slice(0, 2)}</span>
							<span className="appearance-lang-names">
								<strong>{localeMeta[code].nativeName}</strong>
								<small>{localeMeta[code].name}</small>
							</span>
							{draft.locale === code ? <Check size={16} className="appearance-check" /> : null}
						</button>
					))}
				</div>
			</div>

			{/* Floating change bar */}
			{changeCount > 0 || saving ? (
				<div className="appearance-change-bar" role="status">
					<span className="appearance-change-count">
						{saving ? 'Saving preferences…' : error ? 'Preferences could not be saved.' : 'Changes save automatically.'}
					</span>
					{error ? <button type="button" className="appearance-btn ghost" disabled={saving} onClick={()=>{
						lastAttemptedDraft.current=null;
						void saveAll();
					}}>Retry</button> : null}
				</div>
			) : null}

			{/* Saved toast */}
			{savedToast ? (
				<div className="appearance-saved-toast" role="status">
					<span className="appearance-saved-icon"><Check size={16} /></span>
					Saved
				</div>
			) : null}
		</section>
	);
}
