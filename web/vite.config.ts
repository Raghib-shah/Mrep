import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// SECURITY-AUDIT fix (web F9): the dev/preview server bound all interfaces
// with no security headers. Bind localhost only, and send basic headers.
// A full Content-Security-Policy belongs on the production host (it must
// allow the Maps + Fonts origins); the frame / MIME headers here already
// stop clickjacking and MIME sniffing in dev/preview.
const securityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, host: 'localhost', headers: securityHeaders },
  preview: { port: 5173, host: 'localhost', headers: securityHeaders },
});
