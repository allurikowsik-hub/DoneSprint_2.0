import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

interface LocalFirebaseConfig {
  apiKey?: string;
  authDomain?: string;
  projectId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId?: string;
  firestoreDatabaseId?: string;
}

function readLocalFirebaseConfig(): LocalFirebaseConfig {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(configPath, 'utf-8')) as LocalFirebaseConfig;
  } catch {
    return {};
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const localFb = readLocalFirebaseConfig();
  const resolveFb = (envKey: string, fallback?: string) =>
    JSON.stringify(env[envKey]?.trim() || fallback || '');

  return {
    plugins: [react()],
    define: {
      'import.meta.env.VITE_FIREBASE_API_KEY': resolveFb('VITE_FIREBASE_API_KEY', localFb.apiKey),
      'import.meta.env.VITE_FIREBASE_AUTH_DOMAIN': resolveFb('VITE_FIREBASE_AUTH_DOMAIN', localFb.authDomain),
      'import.meta.env.VITE_FIREBASE_PROJECT_ID': resolveFb('VITE_FIREBASE_PROJECT_ID', localFb.projectId),
      'import.meta.env.VITE_FIREBASE_STORAGE_BUCKET': resolveFb('VITE_FIREBASE_STORAGE_BUCKET', localFb.storageBucket),
      'import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID': resolveFb('VITE_FIREBASE_MESSAGING_SENDER_ID', localFb.messagingSenderId),
      'import.meta.env.VITE_FIREBASE_APP_ID': resolveFb('VITE_FIREBASE_APP_ID', localFb.appId),
      'import.meta.env.VITE_FIREBASE_DATABASE_ID': resolveFb('VITE_FIREBASE_DATABASE_ID', localFb.firestoreDatabaseId),
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true,
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
    },
  };
});
