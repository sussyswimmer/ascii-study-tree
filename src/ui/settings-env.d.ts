// The stylesheet of P7's Settings, onboarding's last step and the composer's hotkey (settings.css) is brought in by the components that use it, so
// index.html stays as it is. Vite links it from the built page (a file, never an inline style: CSP).
declare module "*.css";
