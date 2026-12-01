import { createFileRoute } from "@tanstack/react-router";
import { T3ImportSettingsPage } from "../components/settings/T3SettingsImport";

export const Route = createFileRoute("/_chat/settings/import-t3-code")({
  component: T3ImportSettingsPage,
});
