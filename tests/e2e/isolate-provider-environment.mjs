const blockedPrefixes=[
	'BREVO_',
	'SMTP_',
	'RESEND_',
	'VERIFICATION_EMAIL_',
	'VERIFICATION_SMS_',
	'TWILIO_',
	'TERMII_',
	'NEXOTP_',
	'AKEDLY_',
	'PAYMENT_',
	'ALPACA_',
	'TIINGO_',
	'TWELVE_DATA_',
	'FINNHUB_',
	'ALPHA_VANTAGE_',
	'FMP_',
	'BINANCE_',
	'COINGECKO_',
	'COINMARKETCAP_',
	'MASSIVE_',
	'MARKET_DATA_',
	'PUSH_',
	'VAPID_',
	'OPENAI_',
	'OPENROUTER_',
	'GEMINI_',
	'GROQ_',
	'AI_',
	'DEMO_AI_',
	'GNEWS_',
	'SUPABASE_',
	'KYC_SUPABASE_',
	'KYC_',
];

const blockedVariables=[
	'AUREVIA_GNEWS_ALLOW_PRODUCTION',
	'NEXT_PUBLIC_VAPID_PUBLIC_KEY',
];

export function isolateExternalProviderEnvironment(environment){
	for(const name of Object.keys(environment)){
		if(blockedPrefixes.some(prefix=>name.startsWith(prefix)))environment[name]='';
	}
	for(const name of blockedVariables)environment[name]='';
}
