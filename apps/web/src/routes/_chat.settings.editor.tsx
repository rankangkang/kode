import { createFileRoute } from "@tanstack/react-router";
import { EditorSettingsPanel } from "../components/settings/EditorSettings";

export const Route = createFileRoute("/_chat/settings/editor")({
  component: EditorSettingsPanel,
});
