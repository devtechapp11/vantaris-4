/** Build flag: the /dev/* pages exist (false in a Vercel production build). */
declare const __DEV_PAGES__: boolean;

/** /dev/tower?capture=1 sets this once the shaders are compiled and three frames have rendered. */
interface Window {
  __towerReady?: boolean;
}

interface ImportMetaEnv {
  /** '1' in the QA build: /dev/tower and the landing's ?t= jump. */
  readonly VITE_DEV_ROUTES?: string;
}
