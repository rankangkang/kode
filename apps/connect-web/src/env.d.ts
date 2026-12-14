declare module "*.css";
interface ImportMeta {
  readonly hot?: { dispose(callback: () => void): void };
}
