/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_LETTERBENCH_API?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare const __APP_VERSION__: string;
declare const __APP_COMMIT__: string;
