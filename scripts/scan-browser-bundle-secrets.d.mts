export type BrowserBundleSecretScanOptions={
	projectRoot?:string;
	distDir?:string;
	envValues?:Record<string,string|undefined>;
};

export type BrowserBundleSecretViolation={
	name:string;
	file:string;
};

export type BrowserBundleSecretScanResult={
	filesScanned:number;
	violations:BrowserBundleSecretViolation[];
};

export function scanBrowserBundleSecrets(options?:BrowserBundleSecretScanOptions):BrowserBundleSecretScanResult;
