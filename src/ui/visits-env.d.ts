// A stylesheet imported for its rules alone (visits.tsx imports visits.css, so Vite bundles it and the built page links it: no inline style). The
// project keeps `types: []`, so vite/client's declarations are not loaded.
declare module "*.css";
