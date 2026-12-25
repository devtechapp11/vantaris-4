/** Build flag: the /dev/* pages exist (false in a Vercel production build). */
declare const __DEV_PAGES__: boolean;
/** Build-time list of public/models/override-*.glb (file names): optional replacement sculpts for the Vales. */
declare const __VALE_OVERRIDES__: string[];
/** Published deals per career level, from scripts/content.json (vite.config.js). */
declare const __DEALS_PER_LEVEL__: Record<string, number>;

/** /dev/tower?capture=1 sets this once the shaders are compiled and three frames have rendered. */
interface Window {
  __towerReady?: boolean;
  /** QA builds: frames the landing's canvas has rendered. */
  __towerFrames?: number;
}

interface ImportMetaEnv {
  /** '1' in the QA build: /dev/tower and the landing's ?t= jump. */
  readonly VITE_DEV_ROUTES?: string;
}
