import { GadgetsScreen } from "../components/GadgetsScreen";
import { RequireAuth } from "../components/RequireAuth";
import { goBack } from "../lib/navigation";

// The Gadgets screen opened on top of another one (e.g. "Connect" on a skill,
// "Open Gadgets" on Preview): back returns there instead of to a tab.
export default function GadgetsRoute() {
  return (
    <RequireAuth>
      <GadgetsScreen onBack={() => goBack("/pair")} />
    </RequireAuth>
  );
}
