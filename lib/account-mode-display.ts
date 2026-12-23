export const ACCOUNT_MODE_DISPLAY_NAMES = {
	DEMO: 'Demo',
	REAL: 'Real',
} as const;

export type AccountModeId = keyof typeof ACCOUNT_MODE_DISPLAY_NAMES;

export function getAccountModeDisplayName(mode: AccountModeId): string {
	return ACCOUNT_MODE_DISPLAY_NAMES[mode];
}
