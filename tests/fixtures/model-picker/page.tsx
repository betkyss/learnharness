import { createRoot } from "react-dom/client";
import { InteractionLayersProvider } from "../../../components/interaction-layers.tsx";
import { MobileSessionControl } from "../../../components/mobile-session-sheet.tsx";

createRoot(document.getElementById("composer")!).render(
	<InteractionLayersProvider>
		<MobileSessionControl chatId="picker-fixture" />
	</InteractionLayersProvider>,
);
