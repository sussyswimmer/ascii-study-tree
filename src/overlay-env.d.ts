// Vite's raw text imports, for the overlay's banner (src/overlay.ts). The project keeps `types: []`, so vite/client's declarations are not loaded.
declare module "*.txt?raw" {
  const text: string;
  export default text;
}
